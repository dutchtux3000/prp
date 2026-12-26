import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type FileChooser } from "playwright";
import type { InboundEvent } from "../src/protocol/messages";
import { HELLO_TEXT } from "../src/server/files";
import { startServer, type RunningServer } from "../src/server/serve";
import { filenameFromDisposition, MAX_UPLOAD_BYTES, UploadRegistry, uploadResponse } from "../src/server/uploads";
import { decodePng, rgba } from "./png";
import { PrpClient } from "./socket";

let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ port: 0, hostname: "127.0.0.1", loadDelayMs: 0 });
});

afterAll(async () => {
  await server.stop();
});

test("reads an upload filename from content disposition", () => {
  expect(filenameFromDisposition(null)).toBe("upload");
  expect(filenameFromDisposition('attachment; filename="hello.txt"')).toBe("hello.txt");
  expect(filenameFromDisposition("attachment; filename=hello.txt")).toBe("hello.txt");
  expect(filenameFromDisposition('attachment; filename="a b.txt"')).toBe("a_b.txt");
});

async function openedClient(): Promise<PrpClient> {
  const client = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  await client.open();
  return client;
}

async function handshake(client: PrpClient, features = "scroll upload"): Promise<void> {
  client.send("HELLO 1 320 240 1");
  client.send(`FEATURES ${features}`);
  client.send("FORMATS png");
  client.send("PREFER format png");
  client.send("PREFER updates off");
  client.send("READY");
  await client.waitFor(() => messages(client.events).some((message) => message.kind === "page"));
}

function messages(events: InboundEvent[]) {
  return events.flatMap((event) => (event.type === "message" ? [event.message] : []));
}

function frames(events: InboundEvent[]) {
  return events.flatMap((event) => (event.type === "frame" ? [event] : []));
}

function newestFrame(events: InboundEvent[]) {
  const found = frames(events);
  return found[found.length - 1];
}

async function openUpload(client: PrpClient): Promise<void> {
  client.send(`NAV 0 ${server.origin}/tests/upload`);
  await client.waitFor(() =>
    messages(client.events).some(
      (message) => message.kind === "status" && message.loading === 0 && message.url.includes("/tests/upload"),
    ),
  );
}

function latestAreas(events: InboundEvent[]) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "map") return event.areas;
  }
  return [];
}

async function clickFile(client: PrpClient): Promise<void> {
  await client.waitFor(() => latestAreas(client.events).some((area) => area.type === "file"));
  const area = latestAreas(client.events).find((item) => item.type === "file");
  if (!area) throw new Error("missing file input");
  const x = area.x + Math.floor(area.w / 2);
  const y = area.y + Math.floor(area.h / 2);
  client.send(`CLICK 0 ${x} ${y} 1`);
}

async function waitUpload(client: PrpClient, before: number) {
  await client.waitFor(() => messages(client.events.slice(before)).some((message) => message.kind === "upload"));
  const message = messages(client.events.slice(before)).find((item) => item.kind === "upload");
  if (message?.kind !== "upload") throw new Error("missing upload");
  return message;
}

function postFile(url: string, body: BodyInit, filename = "hello.txt"): Promise<Response> {
  return fetch(url, {
    method: "POST",
    body,
    headers: {
      "content-type": "text/plain",
      "content-disposition": `attachment; filename="${filename}"`,
    },
  });
}

async function swatch(client: PrpClient, since: number): Promise<number[]> {
  await client.waitFor(() => frames(client.events.slice(since)).length > 0);
  const frame = newestFrame(client.events.slice(since));
  if (!frame) throw new Error("missing frame");
  return rgba(decodePng(frame.bytes), 40, 40);
}

test("dismisses a file chooser when upload is not negotiated", async () => {
  const client = await openedClient();
  try {
    await handshake(client, "scroll");
    expect(messages(client.events).find((message) => message.kind === "features")).toEqual({
      kind: "features",
      features: ["scroll"],
    });
    await openUpload(client);
    const before = client.events.length;
    await clickFile(client);
    expect(await swatch(client, before)).toEqual([255, 0, 0, 255]);
    expect(messages(client.events).some((message) => message.kind === "upload")).toBe(false);
  } finally {
    client.close();
  }
}, 20_000);

test("posts a file onto the input that opened the chooser", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    expect(messages(client.events).find((message) => message.kind === "features")).toEqual({
      kind: "features",
      features: ["scroll", "upload"],
    });
    await openUpload(client);
    const before = client.events.length;
    await clickFile(client);
    const message = await waitUpload(client, before);
    expect(message.pageId).toBe(0);
    expect(message.url.startsWith("/transfers/upload/")).toBe(true);
    expect(message.url.includes("://")).toBe(false);
    const url = new URL(message.url, server.origin);
    expect((await fetch(url)).status).toBe(405);
    const posted = await postFile(url, HELLO_TEXT);
    expect(posted.status).toBe(204);
    await client.waitFor(() => {
      const frame = newestFrame(client.events.slice(before));
      if (!frame) return false;
      const pixel = rgba(decodePng(frame.bytes), 40, 40);
      return pixel[0] === 0 && pixel[1] === 0 && pixel[2] === 255 && pixel[3] === 255;
    });
    expect((await postFile(url, HELLO_TEXT)).status).toBe(404);
  } finally {
    client.close();
  }
}, 20_000);

test("delete cancels the chooser", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    await openUpload(client);
    const before = client.events.length;
    await clickFile(client);
    const message = await waitUpload(client, before);
    const url = new URL(message.url, server.origin);
    expect((await fetch(url, { method: "DELETE" })).status).toBe(204);
    expect(await swatch(client, before)).toEqual([255, 0, 0, 255]);
    expect((await fetch(url, { method: "DELETE" })).status).toBe(404);
  } finally {
    client.close();
  }
}, 20_000);

test("cancelling a pending read discards bytes already read and revokes the grant", async () => {
  const assignments: unknown[] = [];
  const chooser = {
    async setFiles(files: unknown) {
      assignments.push(files);
    },
  } as FileChooser;
  const registry = new UploadRegistry();
  const grant = registry.claim({}, 0, chooser, () => {});
  const controller = new AbortController();
  const body = new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(new Uint8Array([1, 2]));
    },
    pull() {
      // The first chunk has been consumed and the handler is waiting for more.
      queueMicrotask(() => controller.abort());
    },
  });
  const request = new Request(new URL(grant.url, server.origin), { method: "POST", body, signal: controller.signal });
  const response = await uploadResponse(grant, request);
  expect(response.status).toBe(499);
  expect(assignments).toEqual([[]]);
  expect(registry.take(grant.id)).toBeNull();
}, 20_000);

test("aborting the post after a partial body cancels the chooser", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    await openUpload(client);
    const before = client.events.length;
    await clickFile(client);
    const message = await waitUpload(client, before);
    const url = new URL(message.url, server.origin);
    const controller = new AbortController();
    let release = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(new Uint8Array([1, 2]));
      },
      pull() {
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
      cancel() {
        release();
      },
    });
    const pending = fetch(url, { method: "POST", body, signal: controller.signal, duplex: "half" });
    await Bun.sleep(200);
    controller.abort();
    const outcome = await Promise.race([
      pending.then((response) => response.status).catch(() => "failed"),
      Bun.sleep(5_000).then(() => "hung"),
    ]);
    expect(outcome).not.toBe(204);
    expect(outcome).not.toBe("hung");
    expect(await swatch(client, before)).toEqual([255, 0, 0, 255]);
    expect((await postFile(url, HELLO_TEXT)).status).toBe(404);
  } finally {
    client.close();
  }
}, 20_000);

test("closing the session revokes the upload", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    await openUpload(client);
    const before = client.events.length;
    await clickFile(client);
    const message = await waitUpload(client, before);
    const url = new URL(message.url, server.origin);
    let release = () => {};
    const body = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
      cancel() {
        release();
      },
    });
    const pending = fetch(url, { method: "POST", body, duplex: "half" });
    await Bun.sleep(200);
    client.send("QUIT");
    await client.waitFor(() => client.closed !== null);
    const outcome = await Promise.race([
      pending.then((response) => response.status).catch(() => "failed"),
      Bun.sleep(5_000).then(() => "hung"),
    ]);
    expect(outcome).not.toBe(204);
    expect(outcome).not.toBe("hung");
    expect((await postFile(url, "x")).status).toBe(404);
  } finally {
    client.close();
  }
}, 20_000);

test("rejects an upload larger than 32 MiB", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    await openUpload(client);
    const before = client.events.length;
    await clickFile(client);
    const message = await waitUpload(client, before);
    const url = new URL(message.url, server.origin);
    let sent = 0;
    const total = MAX_UPLOAD_BYTES + 1;
    const body = new ReadableStream<Uint8Array>({
      pull(stream) {
        if (sent >= total) {
          stream.close();
          return;
        }
        const size = Math.min(1024 * 1024, total - sent);
        stream.enqueue(new Uint8Array(size));
        sent += size;
      },
    });
    const response = await fetch(url, { method: "POST", body, duplex: "half" });
    expect(response.status).toBe(413);
    expect(await swatch(client, before)).toEqual([255, 0, 0, 255]);
    expect((await postFile(url, HELLO_TEXT)).status).toBe(404);
  } finally {
    client.close();
  }
}, 20_000);

test("uploads a file from the web client", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(go && !go.disabled && document.querySelector("#status")?.textContent === "ready");
    });
    await page.fill("#url", "/tests/upload");
    await page.click("#go");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      if (!canvas || canvas.width !== 1024 || canvas.height !== 768) return false;
      const pixel = canvas.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      return pixel?.[0] === 255 && pixel?.[1] === 0 && pixel?.[2] === 0;
    });
    const box = await page.locator("#screen").boundingBox();
    if (!box) throw new Error("canvas has no box");
    await page.mouse.click(box.x + (190 / 1024) * box.width, box.y + (36 / 768) * box.height);
    await page.locator("#uploads input[type=file]").setInputFiles({
      name: "hello.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(HELLO_TEXT),
    });
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      return pixel?.[0] === 0 && pixel?.[2] === 255 && canvas?.width === 1024;
    });
  } finally {
    await browser.close();
  }
}, 20_000);

test("a detached upload input cannot report successful assignment", async () => {
  const registry = new UploadRegistry();
  const chooser = {
    async setFiles() { throw new Error("detached input"); },
  } as unknown as FileChooser;
  const grant = registry.claim({}, 0, chooser, () => {});
  const request = new Request(new URL(grant.url, server.origin), { method: "POST", body: "payload" });
  expect((await uploadResponse(grant, request)).status).toBe(500);
  expect(registry.take(grant.id)).toBeNull();
  expect(filenameFromDisposition('attachment; filename=""')).toBe("upload");
}, 20_000);
