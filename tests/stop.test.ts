import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
import type { InboundEvent } from "../src/protocol/messages";
import { stallHoldState } from "../src/server/stall";
import { startServer, type RunningServer } from "../src/server/serve";
import { decodePng, rgba } from "./png";
import { PrpClient } from "./socket";

const delayMs = 1_800;

let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ port: 0, hostname: "127.0.0.1", loadDelayMs: delayMs });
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
  client.send("READY");
  await client.waitFor(() => messages(client.events).some((message) => message.kind === "page"));
}

function messages(events: InboundEvent[]) {
  return events.flatMap((event) => (event.type === "message" ? [event.message] : []));
}

function frameFor(events: InboundEvent[], urlPart: string): Extract<InboundEvent, { type: "frame" }> | undefined {
  let statusAt = -1;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (
      event?.type === "message" &&
      event.message.kind === "status" &&
      event.message.loading === 0 &&
      event.message.url.includes(urlPart)
    ) {
      statusAt = index;
      break;
    }
  }
  if (statusAt < 0) return undefined;
  for (let index = statusAt; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "frame") return event;
  }
  return undefined;
}

test("STOP ends a stalled document load without navigation failed", async () => {
  const client = await openedClient();
  await handshake(client);
  const token = "stall-stop";
  const before = client.events.length;
  const started = Date.now();
  client.send(`NAV 0 ${server.origin}/tests/stall?token=${token}`);
  await client.waitFor(() => stallHoldState(token)?.started === true);
  client.send("STOP 0");
  await client.waitFor(() =>
    messages(client.events.slice(before)).some(
      (message) => message.kind === "status" && message.loading === 0 && message.url.includes("/tests/stall"),
    ),
  );
  const frame = frameFor(client.events.slice(before), "/tests/stall");
  if (!frame) throw new Error("missing stall frame");
  expect(Date.now() - started).toBeLessThan(5_000);
  expect(rgba(decodePng(frame.bytes), 40, 40)).toEqual([255, 0, 0, 255]);
  expect(messages(client.events.slice(before)).some((message) => message.kind === "error")).toBe(false);
  await client.waitFor(() => stallHoldState(token)?.aborted === true);
  client.close();
}, 20_000);

test("STOP during the settling delay snapshots the page that already loaded", async () => {
  const client = await openedClient();
  await handshake(client);
  const before = client.events.length;
  const started = Date.now();
  client.send(`NAV 0 ${server.origin}/tests/settle`);
  await client.waitFor(() =>
    messages(client.events.slice(before)).some((message) => message.kind === "status" && message.loading === 1),
  );
  await new Promise((resolve) => setTimeout(resolve, 400));
  client.send("STOP 0");
  await client.waitFor(() =>
    messages(client.events.slice(before)).some(
      (message) => message.kind === "status" && message.loading === 0 && message.url.endsWith("/tests/settle"),
    ),
  );
  const frame = frameFor(client.events.slice(before), "/tests/settle");
  if (!frame) throw new Error("missing settle frame");
  expect(Date.now() - started).toBeLessThan(delayMs);
  expect(rgba(decodePng(frame.bytes), 40, 40)).toEqual([255, 0, 0, 255]);
  expect(messages(client.events.slice(before)).some((message) => message.kind === "error")).toBe(false);
  client.close();
}, 20_000);

test("STOP while idle is quiet and an unknown page is an error", async () => {
  const client = await openedClient();
  await handshake(client);
  await client.waitFor(() =>
    messages(client.events).some((message) => message.kind === "status" && message.loading === 0),
  );
  const before = client.events.length;
  client.send("STOP 0");
  client.send("PING");
  await client.waitFor(() => messages(client.events.slice(before)).some((message) => message.kind === "pong"));
  const afterIdle = messages(client.events.slice(before));
  expect(afterIdle.some((message) => message.kind === "status" || message.kind === "error")).toBe(false);
  client.send("STOP 9");
  await client.waitFor(() =>
    messages(client.events).some((message) => message.kind === "error" && message.text === "unknown page"),
  );
  client.close();
}, 20_000);

test("the web client stops a stalled load from either usage level", async () => {
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(go && !go.disabled && document.querySelector("#status")?.textContent === "ready");
    });
    expect(await page.locator("#stop").isDisabled()).toBe(true);
    await page.click("#settings-open");
    await page.selectOption("#level", "1");
    expect(await page.locator("#stop").isVisible()).toBe(true);
    await page.click("#settings-cancel");
    const started = Date.now();
    await page.fill("#url", "/tests/stall?token=webstop");
    await page.click("#go");
    await page.waitForFunction(() => {
      const stop = document.querySelector("#stop") as HTMLButtonElement | null;
      return document.querySelector("#status")?.textContent === "loading" && Boolean(stop && !stop.disabled);
    });
    const holdDeadline = Date.now() + 5_000;
    while (stallHoldState("webstop")?.started !== true) {
      if (Date.now() > holdDeadline) throw new Error("stall script was not requested");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await page.click("#stop");
    await page.waitForFunction(() => {
      const status = document.querySelector("#status")?.textContent;
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      return status === "ready" && pixel?.[0] === 255 && pixel?.[1] === 0 && pixel?.[2] === 0 && pixel?.[3] === 255;
    });
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(stallHoldState("webstop")?.aborted).toBe(true);
  } finally {
    await browser.close();
  }
}, 40_000);
