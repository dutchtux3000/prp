import { afterAll, beforeAll, expect, test } from "bun:test";
import type { InboundEvent } from "../src/protocol/messages";
import { startServer, type RunningServer } from "../src/server/serve";
import {
  mapLength,
  mapSpan,
  mapToRender,
  renderViewport,
  renderZoomFromEnv,
  scaleRgba,
} from "../src/server/zoom-render";
import { decodePng, rgba } from "./png";
import { PrpClient } from "./socket";

let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ port: 0, hostname: "127.0.0.1", loadDelayMs: 0, renderZoom: true });
});

afterAll(async () => {
  await server.stop();
});

test("render zoom is opt-in and sizes the browser viewport by 1/scale", () => {
  expect(renderZoomFromEnv({})).toBe(false);
  expect(renderZoomFromEnv({ PRP_RENDER_ZOOM: "0" })).toBe(false);
  expect(renderZoomFromEnv({ PRP_RENDER_ZOOM: "1" })).toBe(true);
  expect(renderViewport(1024, 768, 1)).toEqual({ width: 1024, height: 768 });
  expect(renderViewport(1024, 768, 0.5)).toEqual({ width: 2048, height: 1536 });
  expect(renderViewport(1024, 768, 2)).toEqual({ width: 512, height: 384 });
  expect(renderViewport(100, 100, 0.01)).toEqual({ width: 8192, height: 8192 });
  expect(mapToRender(80, 320, 640)).toBe(160);
  expect(mapToRender(51, 240, 480)).toBe(102);
  expect(mapLength(520, 240, 120)).toBe(260);
  expect(mapSpan(90, 140, 640, 320)).toEqual({ start: 45, length: 70 });
  const red = new Uint8Array([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]);
  expect(Array.from(scaleRgba(red, 2, 2, 1, 1))).toEqual([255, 0, 0, 255]);
  const pixel = new Uint8Array([0, 255, 0, 255]);
  expect(Array.from(scaleRgba(pixel, 1, 1, 2, 2))).toEqual([
    0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255, 0, 255,
  ]);
});

function messages(events: InboundEvent[]) {
  return events.flatMap((event) => (event.type === "message" ? [event.message] : []));
}

async function openSession(scale: number): Promise<PrpClient> {
  const client = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  await client.open();
  client.send(`HELLO 1 320 240 ${scale}`);
  client.send("FEATURES scroll");
  client.send("FORMATS png");
  client.send("PREFER format png");
  client.send("PREFER updates off");
  client.send("READY");
  await client.waitFor(() => messages(client.events).some((message) => message.kind === "page"));
  client.send(`NAV 0 ${server.origin}/tests/fixture`);
  await client.waitFor(() => fixtureFrame(client.events) !== undefined);
  return client;
}

function fixtureFrame(events: InboundEvent[]): Extract<InboundEvent, { type: "frame" }> | undefined {
  let statusAt = -1;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (
      event?.type === "message" &&
      event.message.kind === "status" &&
      event.message.loading === 0 &&
      event.message.url.includes("/tests/fixture")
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

function latestMap(events: InboundEvent[]) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "map") return event.areas;
  }
  return undefined;
}

test("scale 1 renders and returns the requested viewport", async () => {
  const client = await openSession(1);
  try {
    const frame = fixtureFrame(client.events);
    if (!frame) throw new Error("missing fixture frame");
    expect(frame.width).toBe(320);
    expect(frame.height).toBe(240);
    const image = decodePng(frame.bytes);
    expect(rgba(image, 40, 40)).toEqual([255, 0, 0, 255]);
    expect(rgba(image, 280, 40)).toEqual([0, 255, 0, 255]);
    expect(rgba(image, 20, 180)).toEqual([0, 0, 255, 255]);
  } finally {
    client.close();
  }
}, 20_000);

test("scale 2 returns the same frame and maps scroll into the smaller render", async () => {
  const client = await openSession(2);
  try {
    const frame = fixtureFrame(client.events);
    if (!frame) throw new Error("missing fixture frame");
    expect(frame.width).toBe(320);
    expect(frame.height).toBe(240);
    const image = decodePng(frame.bytes);
    expect(rgba(image, 100, 40)).toEqual([255, 0, 0, 255]);
    expect(rgba(image, 280, 40)).toEqual([255, 255, 255, 255]);
    expect(rgba(image, 50, 12)).toEqual([255, 0, 0, 255]);
    const size = [...messages(client.events)].reverse().find((message) => message.kind === "size");
    expect(size?.kind).toBe("size");
    if (size?.kind !== "size") throw new Error("missing size");
    expect(size.contentHeight).toBeGreaterThan(700);

    const framesBeforeScroll = client.events.filter((event) => event.type === "frame").length;
    client.send("SCROLL 0 0 520 -1 -1");
    await client.waitFor(() => client.events.filter((event) => event.type === "frame").length > framesBeforeScroll);
    const scrolled = [...client.events].reverse().find((event) => event.type === "frame");
    if (scrolled?.type !== "frame") throw new Error("missing scrolled frame");
    expect(rgba(decodePng(scrolled.bytes), 50, 12)).toEqual([255, 0, 255, 255]);
  } finally {
    client.close();
  }
}, 20_000);

test("scale 0.5 returns the viewport image and maps the pointer back", async () => {
  const client = await openSession(0.5);
  try {
    const frame = fixtureFrame(client.events);
    if (!frame) throw new Error("missing fixture frame");
    expect(frame.width).toBe(320);
    expect(frame.height).toBe(240);
    const image = decodePng(frame.bytes);
    expect(rgba(image, 20, 20)).toEqual([255, 0, 0, 255]);
    expect(rgba(image, 130, 10)).toEqual([0, 255, 0, 255]);
    expect(rgba(image, 16, 132)).toEqual([255, 0, 255, 255]);
    expect(rgba(image, 140, 100)).toEqual([255, 255, 0, 255]);
    const areas = latestMap(client.events);
    const button = areas?.find((area) => area.type === "button");
    expect(button && button.x <= 80 && 80 < button.x + button.w && button.y <= 51 && 51 < button.y + button.h).toBe(
      true,
    );
    expect(button && button.x).toBeLessThan(80);

    const framesBeforeClick = client.events.filter((event) => event.type === "frame").length;
    client.send("CLICK 0 80 51 1");
    await client.waitFor(() => client.events.filter((event) => event.type === "frame").length > framesBeforeClick);
    const painted = [...client.events].reverse().find((event) => event.type === "frame");
    if (painted?.type !== "frame") throw new Error("missing painted frame");
    expect(painted.width).toBe(320);
    expect(painted.height).toBe(240);
    expect(rgba(decodePng(painted.bytes), 140, 100)).toEqual([255, 136, 0, 255]);
  } finally {
    client.close();
  }
}, 20_000);

test("render zoom maps signed wheel distances and rejects off-screen points", async () => {
  const client = await openSession(2);
  try {
    let start = client.events.length;
    client.send("SCROLL 0 0 80 320 100");
    await client.waitFor(() => messages(client.events.slice(start)).some((message) => message.kind === "error"));
    for (const [dy, expected] of [
      [120, 120],
      [-80, 40],
    ] as const) {
      start = client.events.length;
      client.send(`SCROLL 0 0 ${dy} 200 100`);
      await client.waitFor(() => client.events.slice(start).some((event) => event.type === "frame"));
      expect(messages(client.events.slice(start)).find((message) => message.kind === "size")).toMatchObject({
        scrollY: expected,
      });
    }
  } finally {
    client.close();
  }
}, 20_000);
