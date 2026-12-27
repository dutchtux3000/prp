import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
import type { InboundEvent } from "../src/protocol/messages";
import { HELLO_TEXT, slowDownloadState } from "../src/server/files";
import { startServer, type RunningServer } from "../src/server/serve";
import { PrpClient } from "./socket";

let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ port: 0, hostname: "127.0.0.1", loadDelayMs: 0 });
});

afterAll(async () => {
  await server.stop();
});

async function openedClient(): Promise<PrpClient> {
  const client = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  await client.open();
  return client;
}

async function handshake(client: PrpClient): Promise<void> {
  client.send("HELLO 1 320 240 1");
  client.send("FEATURES scroll");
  client.send("FORMATS png");
  client.send("PREFER format png");
  client.send("PREFER updates off");
  client.send("READY");
  await client.waitFor(() => client.events.some((event) => event.type === "message" && event.message.kind === "page"));
}

function messages(events: InboundEvent[]) {
  return events.flatMap((event) => (event.type === "message" ? [event.message] : []));
}

function latestAreas(events: InboundEvent[]) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "map") return event.areas;
  }
  return [];
}

async function waitUntil(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for download state");
    await Bun.sleep(20);
  }
}

async function clickLink(client: PrpClient, suffix: string) {
  await client.waitFor(() => latestAreas(client.events).some((area) => area.href?.endsWith(suffix)));
  const before = messages(client.events).filter((message) => message.kind === "download").length;
  const area = latestAreas(client.events).find((item) => item.href?.endsWith(suffix));
  if (!area) throw new Error(`missing link ${suffix}`);
  const x = area.x + Math.floor(area.w / 2);
  const y = area.y + Math.floor(area.h / 2);
  client.send(`MOUSE 0 ${x} ${y}`);
  client.send(`CLICK 0 ${x} ${y} 1`);
  await client.waitFor(() => messages(client.events).filter((message) => message.kind === "download").length > before);
  const message = messages(client.events)
    .filter((item) => item.kind === "download")
    .at(-1);
  if (message?.kind !== "download") throw new Error("missing download");
  return message;
}

test("streams a browser download and expires the grant", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    client.send("NAV 0 /tests/download");
    const message = await clickLink(client, "/files/hello.txt");
    expect(message.filename).toBe("hello.txt");
    expect(message.size).toBe(0);
    expect(message.pageId).toBe(0);
    expect(message.url.startsWith("/transfers/download/")).toBe(true);
    expect(message.url.includes("://")).toBe(false);
    const url = new URL(message.url, server.origin);
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="hello.txt"');
    expect(await response.text()).toBe(HELLO_TEXT);
    expect((await fetch(url)).status).toBe(404);
  } finally {
    client.close();
  }
});

test("aborting the HTTP transfer stops the browser download", async () => {
  const token = crypto.randomUUID();
  const client = await openedClient();
  try {
    await handshake(client);
    client.send(`NAV 0 /tests/download?slow=${token}`);
    const message = await clickLink(client, `/files/slow/${token}`);
    const url = new URL(message.url, server.origin);
    const controller = new AbortController();
    const pending = fetch(url, { signal: controller.signal });
    await Bun.sleep(300);
    controller.abort();
    await pending.catch(() => undefined);
    await waitUntil(() => slowDownloadState(token)?.aborted === true);
    expect((await fetch(url)).status).toBe(404);
  } finally {
    client.close();
  }
});

test("closing the session stops the browser download", async () => {
  const token = crypto.randomUUID();
  const client = await openedClient();
  try {
    await handshake(client);
    client.send(`NAV 0 /tests/download?slow=${token}`);
    const message = await clickLink(client, `/files/slow/${token}`);
    const url = new URL(message.url, server.origin);
    const pending = (async () => {
      const response = await fetch(url);
      if (!response.ok || !response.body) return response.status;
      await response.arrayBuffer();
      return 200;
    })().catch(() => "failed");
    await Bun.sleep(300);
    client.send("QUIT");
    await client.waitFor(() => client.closed !== null);
    const outcome = await Promise.race([pending, Bun.sleep(10_000).then(() => "hung")]);
    expect(outcome).not.toBe(200);
    expect(outcome).not.toBe("hung");
    await waitUntil(() => slowDownloadState(token)?.aborted === true);
    expect((await fetch(url)).status).toBe(404);
  } finally {
    client.close();
  }
});

test("a slow download stays open past Bun's default 10 second request timeout", async () => {
  const directToken = crypto.randomUUID();
  const transferToken = crypto.randomUUID();
  const client = await openedClient();
  const direct = await fetch(`${server.origin}/files/slow/${directToken}`);
  const reader = direct.body?.getReader();
  if (!reader) throw new Error("missing slow body");
  const abortTransfer = new AbortController();

  try {
    expect(direct.status).toBe(200);
    expect((await reader.read()).done).toBe(false);
    await handshake(client);
    client.send(`NAV 0 /tests/download?slow=${transferToken}`);
    const message = await clickLink(client, `/files/slow/${transferToken}`);
    const transfer = await fetch(new URL(message.url, server.origin), { signal: abortTransfer.signal });
    expect(transfer.status).toBe(200);
    const transferReader = transfer.body!.getReader();
    const first = await transferReader.read();
    expect(first.value?.byteLength).toBeGreaterThan(0);
    expect(slowDownloadState(transferToken)!.bytes).toBeLessThan(1024 * 1024);
    await Bun.sleep(11_000);
    expect((await reader.read()).done).toBe(false);
    expect(slowDownloadState(directToken)?.aborted).toBe(false);
    expect((await transferReader.read()).done).toBe(false);
    expect(slowDownloadState(transferToken)?.aborted).toBe(false);
    abortTransfer.abort();
    await waitUntil(() => slowDownloadState(transferToken)?.aborted === true);
  } finally {
    await reader.cancel().catch(() => {});
    abortTransfer.abort();
    client.close();
  }
}, 20_000);

test("saves a download from the page", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: { width: 900, height: 800 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(go && !go.disabled);
    });
    await page.fill("#url", "/tests/download");
    await page.click("#go");
    await page.waitForFunction(() => document.querySelector("#title")?.textContent === "Downloads");
    const box = await page.locator("#screen").boundingBox();
    if (!box) throw new Error("canvas has no box");
    await page.mouse.click(box.x + (80 / 1024) * box.width, box.y + (26 / 768) * box.height);
    await page.waitForFunction(() => document.querySelector("#downloads button") !== null);
    const [download] = await Promise.all([page.waitForEvent("download"), page.click("#downloads button")]);
    expect(download.suggestedFilename()).toBe("hello.txt");
    const stream = await download.createReadStream();
    const parts: Buffer[] = [];
    for await (const chunk of stream) parts.push(Buffer.from(chunk));
    expect(Buffer.concat(parts).toString("utf8")).toBe(HELLO_TEXT);
  } finally {
    await browser.close();
  }
});
