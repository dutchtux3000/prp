import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
import type { InboundEvent } from "../src/protocol/messages";
import { startServer, type RunningServer } from "../src/server/serve";
import { updateIntervalMs } from "../src/server/session";
import { decodePng, rgba } from "./png";
import { PrpClient } from "./socket";

let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ port: 0, hostname: "127.0.0.1", loadDelayMs: 0 });
});

afterAll(async () => {
  await server.stop();
});

test("update interval accepts on and 1 through 30 per second", () => {
  expect(updateIntervalMs("on")).toBe(250);
  expect(updateIntervalMs("1")).toBe(1000);
  expect(updateIntervalMs("2")).toBe(500);
  expect(updateIntervalMs("30")).toBe(34);
  expect(updateIntervalMs(undefined)).toBeNull();
  expect(updateIntervalMs("off")).toBeNull();
  expect(updateIntervalMs("0")).toBeNull();
  expect(updateIntervalMs("31")).toBeNull();
  expect(updateIntervalMs("1.5")).toBeNull();
  expect(updateIntervalMs("nope")).toBeNull();
});

async function openedClient(): Promise<PrpClient> {
  const client = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  await client.open();
  return client;
}

async function handshake(client: PrpClient, features = "scroll updates", updates = "off"): Promise<void> {
  client.send("HELLO 1 320 240 1");
  client.send(`FEATURES ${features}`);
  client.send("FORMATS png");
  client.send("PREFER format png");
  client.send(`PREFER updates ${updates}`);
  client.send("READY");
  await client.waitFor(() => messages(client.events).some((message) => message.kind === "page"));
}

function messages(events: InboundEvent[]) {
  return events.flatMap((event) => (event.type === "message" ? [event.message] : []));
}

function newestFrame(events: InboundEvent[]): Extract<InboundEvent, { type: "frame" }> | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "frame") return event;
  }
  return undefined;
}

async function openUpdates(client: PrpClient, path = "/tests/updates"): Promise<void> {
  client.send(`NAV 0 ${server.origin}${path}`);
  await client.waitFor(() =>
    messages(client.events).some(
      (message) => message.kind === "status" && message.loading === 0 && message.url.includes(path),
    ),
  );
}

test("refreshes the current page without the updates feature", async () => {
  const client = await openedClient();
  await handshake(client, "scroll");
  expect(messages(client.events).find((message) => message.kind === "features")).toEqual({
    kind: "features",
    features: ["scroll"],
  });
  await openUpdates(client);
  const beforeClick = client.events.length;
  client.send("CLICK 0 140 34 1");
  await client.waitFor(() => client.events.slice(beforeClick).some((event) => event.type === "frame"));
  const clicked = newestFrame(client.events.slice(beforeClick));
  if (!clicked) throw new Error("missing click frame");
  expect(rgba(decodePng(clicked.bytes), 40, 40)).toEqual([255, 0, 0, 255]);
  await Bun.sleep(600);
  expect(messages(client.events).some((message) => message.kind === "changed")).toBe(false);
  const beforeRefresh = client.events.length;
  client.send("REFRESH 0");
  await client.waitFor(() => client.events.slice(beforeRefresh).some((event) => event.type === "frame"));
  const refreshed = newestFrame(client.events.slice(beforeRefresh));
  if (!refreshed) throw new Error("missing refresh frame");
  expect(messages(client.events.slice(beforeRefresh)).some((message) => message.kind === "changed")).toBe(false);
  expect(messages(client.events.slice(beforeRefresh)).some((message) => message.kind === "error")).toBe(false);
  expect(rgba(decodePng(refreshed.bytes), 40, 40)).toEqual([0, 0, 255, 255]);
  client.close();
}, 20_000);

test("rejects refresh for an unknown page", async () => {
  const client = await openedClient();
  await handshake(client);
  const before = client.events.length;
  client.send("REFRESH 4");
  await client.waitFor(() =>
    messages(client.events.slice(before)).some(
      (message) => message.kind === "error" && message.text === "unknown page",
    ),
  );
  client.close();
}, 20_000);

test("rejects a refresh mode other than full", async () => {
  const client = await openedClient();
  await handshake(client);
  const before = client.events.length;
  client.send("REFRESH 0 patch");
  await client.waitFor(() =>
    messages(client.events.slice(before)).some(
      (message) => message.kind === "error" && message.text === "invalid REFRESH",
    ),
  );
  expect(client.events.slice(before).some((event) => event.type === "frame")).toBe(false);
  client.close();
}, 20_000);

test("stays quiet when updates are off and paints the new color on refresh", async () => {
  const client = await openedClient();
  await handshake(client, "scroll updates", "off");
  expect(messages(client.events).find((message) => message.kind === "features")).toEqual({
    kind: "features",
    features: ["scroll", "updates"],
  });
  await openUpdates(client);
  const beforeClick = client.events.length;
  client.send("CLICK 0 140 34 1");
  await client.waitFor(() => client.events.slice(beforeClick).some((event) => event.type === "frame"));
  const clicked = newestFrame(client.events.slice(beforeClick));
  if (!clicked) throw new Error("missing click frame");
  expect(rgba(decodePng(clicked.bytes), 40, 40)).toEqual([255, 0, 0, 255]);
  expect(messages(client.events).some((message) => message.kind === "changed")).toBe(false);
  await Bun.sleep(600);
  expect(messages(client.events).some((message) => message.kind === "changed")).toBe(false);
  const beforeRefresh = client.events.length;
  client.send("REFRESH 0");
  await client.waitFor(() => client.events.slice(beforeRefresh).some((event) => event.type === "frame"));
  const refreshed = newestFrame(client.events.slice(beforeRefresh));
  if (!refreshed) throw new Error("missing refresh frame");
  expect(messages(client.events.slice(beforeRefresh)).some((message) => message.kind === "changed")).toBe(false);
  expect(rgba(decodePng(refreshed.bytes), 40, 40)).toEqual([0, 0, 255, 255]);
  client.close();
}, 20_000);

test("pushes a changed frame after a delayed page edit", async () => {
  const client = await openedClient();
  await handshake(client, "scroll updates", "on");
  await openUpdates(client);
  const beforeClick = client.events.length;
  client.send("CLICK 0 140 34 1");
  await client.waitFor(() => client.events.slice(beforeClick).some((event) => event.type === "frame"));
  const clicked = newestFrame(client.events.slice(beforeClick));
  if (!clicked) throw new Error("missing click frame");
  expect(rgba(decodePng(clicked.bytes), 40, 40)).toEqual([255, 0, 0, 255]);
  expect(messages(client.events.slice(beforeClick)).some((message) => message.kind === "changed")).toBe(false);
  await client.waitFor(() => {
    const later = client.events.slice(beforeClick);
    const frame = newestFrame(later);
    if (!frame || !messages(later).some((message) => message.kind === "changed")) return false;
    return rgba(decodePng(frame.bytes), 40, 40)[2] === 255 && rgba(decodePng(frame.bytes), 40, 40)[0] === 0;
  });
  client.close();
}, 20_000);

test("caps spontaneous updates at the requested rate", async () => {
  const client = await openedClient();
  await handshake(client, "scroll updates", "1");
  await openUpdates(client, "/tests/updates?tick=1");
  const before = client.events.length;
  await Bun.sleep(2200);
  const changed = messages(client.events.slice(before)).filter((message) => message.kind === "changed");
  expect(changed.length).toBeGreaterThanOrEqual(1);
  expect(changed.length).toBeLessThanOrEqual(4);
  client.close();
}, 20_000);

test("shows a changed page from the web client", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const refresh = document.querySelector("#refresh") as HTMLButtonElement | null;
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(
        refresh &&
        !refresh.disabled &&
        go &&
        !go.disabled &&
        document.querySelector("#status")?.textContent === "ready",
      );
    });
    await page.evaluate(() => {
      const status = document.querySelector("#status");
      const record = { seen: [] as string[] };
      (window as unknown as { __reconnect: { seen: string[] } }).__reconnect = record;
      if (!status) return;
      new MutationObserver(() => {
        record.seen.push(status.textContent ?? "");
      }).observe(status, { childList: true, characterData: true, subtree: true });
    });
    await page.click("#settings-open");
    await page.selectOption("#updates", "on");
    await page.click("#settings-apply");
    await page.waitForFunction(() => {
      const seen = (window as unknown as { __reconnect?: { seen: string[] } }).__reconnect?.seen ?? [];
      const refresh = document.querySelector("#refresh") as HTMLButtonElement | null;
      return Boolean(
        seen.includes("handshake") &&
        refresh &&
        !refresh.disabled &&
        document.querySelector("#status")?.textContent === "ready",
      );
    });
    await page.fill("#url", "/tests/updates");
    await page.click("#go");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      return pixel?.[0] === 255 && pixel?.[1] === 0 && pixel?.[2] === 0;
    });
    const box = await page.locator("#screen").boundingBox();
    if (!box) throw new Error("canvas has no box");
    await page.mouse.click(box.x + (140 / 1024) * box.width, box.y + (34 / 768) * box.height);
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      return pixel?.[2] === 255 && pixel?.[0] === 0 && document.querySelector("#changed")?.textContent === "changed";
    });
  } finally {
    await browser.close();
  }
}, 20_000);

test("keeps a delayed edit on page 0 while page 1 waits for authentication", async () => {
  const client = await openedClient();
  try {
    await handshake(client, "scroll updates auth multipage", "on");
    await openUpdates(client);
    client.send("NEWPAGE");
    await client.waitFor(() => messages(client.events).some((m) => m.kind === "status" && m.pageId === 1));
    client.send("CLICK 0 140 34");
    client.send("NAV 1 /tests/auth");
    await client.waitFor(() => messages(client.events).some((m) => m.kind === "authreq"));
    await Bun.sleep(650);
    client.send("AUTH 1 basic");
    await client.waitFor(() => messages(client.events).some((m) => m.kind === "changed" && m.pageId === 0));
    const at = client.events.findIndex((e) => e.type === "message" && e.message.kind === "changed");
    await client.waitFor(() => client.events.slice(at).some((e) => e.type === "frame" && e.pageId === 0));
    const frame = client.events.slice(at).find((e) => e.type === "frame" && e.pageId === 0);
    if (frame?.type !== "frame") throw new Error("missing page 0 update");
    expect(rgba(decodePng(frame.bytes), 40, 40)).toEqual([0, 0, 255, 255]);
  } finally {
    client.close();
  }
}, 20_000);

test("stays quiet on an idle page that contains an input", async () => {
  const client = await openedClient();
  await handshake(client, "scroll updates partial", "on");
  await openUpdates(client, "/tests/fixture");
  const mark = client.events.length;
  await Bun.sleep(1500);
  const later = client.events.slice(mark);
  expect(messages(later).some((message) => message.kind === "changed")).toBe(false);
  expect(later.some((event) => event.type === "frame")).toBe(false);
  client.close();
}, 20_000);

test("drops a spontaneous update when the picture and map are unchanged", async () => {
  const client = await openedClient();
  await handshake(client, "scroll updates", "on");
  await openUpdates(client, "/tests/updates?attr=1");
  const mark = client.events.length;
  await Bun.sleep(1500);
  const later = messages(client.events.slice(mark));
  expect(later.some((message) => message.kind === "changed")).toBe(false);
  expect(later.some((message) => message.kind === "focus")).toBe(false);
  expect(later.some((message) => message.kind === "status")).toBe(false);
  client.close();
}, 20_000);

test("sends a spontaneous update when only the map changes", async () => {
  const client = await openedClient();
  await handshake(client, "scroll updates partial", "on");
  await openUpdates(client, "/tests/updates?href=1");
  const mark = client.events.length;
  await Bun.sleep(1500);
  const later = client.events.slice(mark);
  expect(messages(later).some((message) => message.kind === "changed")).toBe(true);
  expect(later.some((event) => event.type === "map")).toBe(true);
  client.close();
}, 20_000);

test("refresh resends the snapshot when the page is unchanged", async () => {
  const client = await openedClient();
  await handshake(client, "scroll updates", "on");
  await openUpdates(client, "/tests/fixture");
  await Bun.sleep(400);
  const mark = client.events.length;
  client.send("REFRESH 0");
  await client.waitFor(() =>
    messages(client.events.slice(mark)).some((message) => message.kind === "status" && message.loading === 0),
  );
  const later = client.events.slice(mark);
  const lines = messages(later);
  expect(lines.some((message) => message.kind === "changed")).toBe(false);
  expect(lines.some((message) => message.kind === "title")).toBe(true);
  expect(lines.some((message) => message.kind === "history")).toBe(true);
  expect(lines.some((message) => message.kind === "size")).toBe(true);
  expect(lines.some((message) => message.kind === "focus")).toBe(true);
  expect(lines.some((message) => message.kind === "status" && message.loading === 0)).toBe(true);
  expect(later.some((event) => event.type === "map")).toBe(true);
  expect(later.some((event) => event.type === "frame")).toBe(true);
  client.close();
}, 20_000);

test("enables and disables updates on an already loaded document", async () => {
  const client = await openedClient();
  await handshake(client);
  await openUpdates(client, "/tests/updates?tick=1");
  client.send("PREFER updates on");
  client.send("PREFER updates 31");
  await client.waitFor(() => messages(client.events).some((message) => message.kind === "changed"));
  client.send("PREFER updates off");
  client.send("LIST");
  await client.waitFor(() => messages(client.events).some((message) => message.kind === "pages"));
  const start = client.events.length;
  await Bun.sleep(600);
  expect(messages(client.events.slice(start)).some((message) => message.kind === "changed")).toBe(false);
  client.close();
}, 20_000);
