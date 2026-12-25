import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
import type { InboundEvent } from "../src/protocol/messages";
import { startServer, type RunningServer } from "../src/server/serve";
import { cropRgba, decodePng, dirtyRect, encodePng } from "../src/server/png";
import { rgba } from "./png";
import { PrpClient } from "./socket";

let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ port: 0, hostname: "127.0.0.1", loadDelayMs: 0 });
});

afterAll(async () => {
  await server.stop();
});

test("dirty rectangle is the bounding box of changed pixels", () => {
  const width = 4;
  const height = 3;
  const previous = new Uint8Array(width * height * 4).fill(255);
  const next = previous.slice();
  const index = (1 * width + 2) * 4;
  next[index] = 0;
  next[index + 1] = 0;
  next[index + 2] = 255;
  expect(dirtyRect(previous, next, width, height)).toEqual({ x: 2, y: 1, w: 1, h: 1 });
  expect(dirtyRect(previous, previous, width, height)).toBeNull();
  const cropped = cropRgba(next, width, 2, 1, 1, 1);
  expect(rgba(decodePng(encodePng(1, 1, cropped)), 0, 0)).toEqual([0, 0, 255, 255]);
  next.fill(0);
  expect(dirtyRect(previous, next, width, height)).toEqual({ x: 0, y: 0, w: width, h: height });
});

async function openedClient(): Promise<PrpClient> {
  const client = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  await client.open();
  return client;
}

async function handshake(client: PrpClient, features: string, updates = "off"): Promise<void> {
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

function frames(events: InboundEvent[]) {
  return events.flatMap((event) => (event.type === "frame" ? [event] : []));
}

function newestFrame(events: InboundEvent[]) {
  const found = frames(events);
  return found[found.length - 1];
}

async function openUpdates(client: PrpClient): Promise<void> {
  client.send(`NAV 0 ${server.origin}/tests/updates`);
  await client.waitFor(() =>
    messages(client.events).some(
      (message) => message.kind === "status" && message.loading === 0 && message.url.includes("/tests/updates"),
    ),
  );
}

test("keeps full frames when partial is not negotiated", async () => {
  const client = await openedClient();
  await handshake(client, "scroll updates", "on");
  expect(messages(client.events).find((message) => message.kind === "features")).toEqual({
    kind: "features",
    features: ["scroll", "updates"],
  });
  await openUpdates(client);
  const beforeClick = client.events.length;
  client.send("CLICK 0 140 34 1");
  await client.waitFor(() => {
    const frame = newestFrame(client.events.slice(beforeClick));
    if (!frame) return false;
    const pixel = rgba(decodePng(frame.bytes), 40, 40);
    return pixel[0] === 0 && pixel[2] === 255;
  });
  const frame = newestFrame(client.events.slice(beforeClick));
  if (!frame) throw new Error("missing frame");
  expect(frame.partial).toBe(false);
  expect(frame.width).toBe(320);
  expect(frame.height).toBe(240);
  client.close();
}, 20_000);

test("sends a dirty rectangle and a full frame after a viewport change", async () => {
  const client = await openedClient();
  await handshake(client, "scroll partial updates", "on");
  expect(messages(client.events).find((message) => message.kind === "features")).toEqual({
    kind: "features",
    features: ["scroll", "updates", "partial"],
  });
  await client.waitFor(() => frames(client.events).length > 0);
  const opening = frames(client.events)[0];
  if (!opening) throw new Error("missing opening frame");
  expect(opening.partial).toBe(false);
  expect(opening.width).toBe(320);
  expect(opening.height).toBe(240);
  await openUpdates(client);
  const beforeClick = client.events.length;
  client.send("CLICK 0 140 34 1");
  await client.waitFor(() => {
    const frame = newestFrame(client.events.slice(beforeClick));
    if (!frame?.partial || frame.x !== 0 || frame.y !== 0 || frame.width !== 80 || frame.height !== 80) return false;
    const pixel = rgba(decodePng(frame.bytes), 40, 40);
    return pixel[0] === 0 && pixel[1] === 0 && pixel[2] === 255 && pixel[3] === 255;
  });
  const beforeRefresh = client.events.length;
  client.send("REFRESH 0");
  await client.waitFor(() =>
    messages(client.events.slice(beforeRefresh)).some((message) => message.kind === "status" && message.loading === 0),
  );
  expect(frames(client.events.slice(beforeRefresh))).toHaveLength(0);
  const beforeView = client.events.length;
  client.send("VIEW 0 200 150");
  await client.waitFor(() => {
    const frame = newestFrame(client.events.slice(beforeView));
    return frame !== undefined && !frame.partial && frame.width === 200 && frame.height === 150;
  });
  const resized = newestFrame(client.events.slice(beforeView));
  if (!resized) throw new Error("missing resized frame");
  expect(rgba(decodePng(resized.bytes), 40, 40)).toEqual([0, 0, 255, 255]);
  client.close();
}, 20_000);

test("composites a partial frame on the displayed canvas", async () => {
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
      if (!canvas || canvas.width !== 1024 || canvas.height !== 768) return false;
      const pixel = canvas.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      return pixel?.[0] === 255 && pixel?.[1] === 0 && pixel?.[2] === 0;
    });
    const box = await page.locator("#screen").boundingBox();
    if (!box) throw new Error("canvas has no box");
    await page.mouse.click(box.x + (140 / 1024) * box.width, box.y + (34 / 768) * box.height);
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      if (!canvas || canvas.width !== 1024 || canvas.height !== 768) return false;
      const context = canvas.getContext("2d");
      const swatch = context?.getImageData(40, 40, 1, 1).data;
      const outside = context?.getImageData(200, 200, 1, 1).data;
      return (
        swatch?.[0] === 0 &&
        swatch?.[2] === 255 &&
        outside?.[0] === 255 &&
        outside?.[1] === 255 &&
        outside?.[2] === 255 &&
        document.querySelector("#changed")?.textContent === "changed"
      );
    });
  } finally {
    await browser.close();
  }
}, 20_000);
