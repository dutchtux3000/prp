import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright";
import type { InboundEvent } from "../src/protocol/messages";
import { startServer, type RunningServer } from "../src/server/serve";
import { decodePng, rgba } from "./png";
import { PrpClient } from "./socket";

let server: RunningServer;
let browser: Browser;

beforeAll(async () => {
  server = await startServer({ port: 0, hostname: "127.0.0.1", loadDelayMs: 0 });
  browser = await chromium.launch({ headless: true });
});

afterAll(async () => {
  await browser.close();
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

function latestSize(events: InboundEvent[]) {
  const lines = messages(events);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const message = lines[index];
    if (message?.kind === "size") return message;
  }
  return undefined;
}

async function openAnchor(client: PrpClient, url: string): Promise<void> {
  const before = client.events.length;
  client.send(`NAV 0 ${url}`);
  await client.waitFor(() =>
    messages(client.events.slice(before)).some(
      (message) => message.kind === "status" && message.loading === 0 && message.url.includes("/tests/anchor"),
    ),
  );
}

test("reports the scroll position after an in-page link", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    await openAnchor(client, `${server.origin}/tests/anchor`);
    const landed = latestSize(client.events);
    expect(landed).toMatchObject({ kind: "size", scrollX: 0, scrollY: 0, scrollable: 1 });
    const map = [...client.events].reverse().find((event) => event.type === "map");
    if (map?.type !== "map") throw new Error("missing map");
    const link = map.areas.find((area) => area.href?.endsWith("#mark"));
    if (!link) throw new Error("missing anchor link");
    const before = client.events.length;
    client.send(`CLICK 0 ${link.x + Math.floor(link.w / 2)} ${link.y + Math.floor(link.h / 2)} 1`);
    await client.waitFor(() =>
      messages(client.events.slice(before)).some((message) => message.kind === "status" && message.loading === 0),
    );
    const size = latestSize(client.events.slice(before));
    expect(size).toMatchObject({ kind: "size", scrollX: 0, scrollY: 400 });
    const frame = newestFrame(client.events.slice(before));
    if (!frame) throw new Error("missing anchor frame");
    expect(rgba(decodePng(frame.bytes), 10, 10)).toEqual([255, 0, 255, 255]);
  } finally {
    client.close();
  }
}, 20_000);

test("reports the scroll position when navigation opens a fragment", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    const before = client.events.length;
    await openAnchor(client, `${server.origin}/tests/anchor#mark`);
    const size = latestSize(client.events.slice(before));
    expect(size).toMatchObject({ kind: "size", scrollX: 0, scrollY: 400 });
    const frame = newestFrame(client.events.slice(before));
    if (!frame) throw new Error("missing fragment frame");
    expect(rgba(decodePng(frame.bytes), 10, 10)).toEqual([255, 0, 255, 255]);
  } finally {
    client.close();
  }
}, 20_000);

function outbound(page: Page) {
  return page.locator('#network-log li[data-dir="out"] .body').allTextContents();
}

async function useSmallViewport(page: Page): Promise<void> {
  await page.goto(server.origin);
  await page.waitForFunction(() => {
    const go = document.querySelector("#go") as HTMLButtonElement | null;
    return Boolean(go && !go.disabled);
  });
  await page.click("#settings-open");
  await page.fill("#view-width", "320");
  await page.fill("#view-height", "240");
  await page.click("#settings-apply");
  await page.waitForFunction(() => {
    const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
    return canvas?.width === 320 && canvas.height === 240;
  });
}

test("moves the scrollbar to an in-page link without sending SCROLL", async () => {
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await useSmallViewport(page);
    await page.fill("#url", "/tests/anchor");
    await page.click("#go");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(10, 10, 1, 1).data;
      return (
        pixel?.[2] === 255 &&
        pixel?.[0] === 0 &&
        document.querySelector("#scroll-y")?.getAttribute("aria-valuenow") === "0"
      );
    });
    const before = (await outbound(page)).filter((line) => line.startsWith("SCROLL ")).length;
    const box = await page.locator("#screen").boundingBox();
    if (!box) throw new Error("canvas has no box");
    await page.mouse.click(box.x + 40, box.y + 20);
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(10, 10, 1, 1).data;
      return (
        pixel?.[0] === 255 &&
        pixel?.[1] === 0 &&
        pixel?.[2] === 255 &&
        document.querySelector("#scroll-y")?.getAttribute("aria-valuenow") === "400"
      );
    });
    const scrolls = (await outbound(page)).filter((line) => line.startsWith("SCROLL ")).length;
    expect(scrolls).toBe(before);
  } finally {
    await context.close();
  }
}, 20_000);

test("moves the scrollbar when the address opens on a fragment", async () => {
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await useSmallViewport(page);
    await page.fill("#url", "/tests/anchor#mark");
    await page.click("#go");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(10, 10, 1, 1).data;
      return (
        pixel?.[0] === 255 &&
        pixel?.[1] === 0 &&
        pixel?.[2] === 255 &&
        document.querySelector("#scroll-y")?.getAttribute("aria-valuenow") === "400"
      );
    });
    expect((await outbound(page)).some((line) => line.startsWith("SCROLL "))).toBe(false);
  } finally {
    await context.close();
  }
}, 20_000);
