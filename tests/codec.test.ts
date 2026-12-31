import { afterAll, beforeAll, expect, test } from "bun:test";
import { decode } from "jpeg-js";
import { chromium } from "playwright";
import type { InboundEvent } from "../src/protocol/messages";
import { startServer, type RunningServer } from "../src/server/serve";
import { decodeGif } from "../src/server/gif";
import { decodePng, rgba } from "./png";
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

async function handshake(client: PrpClient, offer: string[]): Promise<void> {
  client.send("HELLO 1 320 240 1");
  client.send("FEATURES scroll");
  for (const line of offer) client.send(line);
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

function decodeJpeg(bytes: Uint8Array) {
  const image = decode(bytes, { useTArray: true, formatAsRGBA: true });
  return { width: image.width, height: image.height, data: image.data };
}

function varied(image: { width: number; height: number; data: Uint8Array }): boolean {
  const first = rgba(image, 0, 0).slice(0, 3).join(",");
  for (let y = 0; y < image.height; y += 24) {
    for (let x = 0; x < image.width; x += 24) {
      if (rgba(image, x, y).slice(0, 3).join(",") !== first) return true;
    }
  }
  return false;
}

function expectRed(pixel: [number, number, number, number]): void {
  expect(pixel[0]).toBeGreaterThan(220);
  expect(pixel[1]).toBeLessThan(40);
  expect(pixel[2]).toBeLessThan(40);
  expect(pixel[3]).toBe(255);
}

async function openFixture(client: PrpClient): Promise<Extract<InboundEvent, { type: "frame" }>> {
  client.send(`NAV 0 ${server.origin}/tests/fixture`);
  await client.waitFor(() => fixtureFrame(client.events) !== undefined);
  const frame = fixtureFrame(client.events);
  if (!frame) throw new Error("missing fixture frame");
  return frame;
}

test("negotiates jpeg and keeps the fixture red", async () => {
  const client = await openedClient();
  await handshake(client, ["FORMATS png jpeg", "PREFER format jpeg", "PREFER quality 90"]);
  expect(messages(client.events).find((message) => message.kind === "formats")).toEqual({
    kind: "formats",
    formats: ["png", "jpeg"],
  });
  const frame = await openFixture(client);
  expect(frame.format).toBe("jpeg");
  expect(frame.width).toBe(320);
  expect(frame.height).toBe(240);
  expect(frame.bytes[0]).toBe(0xff);
  expect(frame.bytes[1]).toBe(0xd8);
  const image = decodeJpeg(frame.bytes);
  expect(image.width).toBe(320);
  expect(image.height).toBe(240);
  expectRed(rgba(image, 40, 40));

  client.send("TEST jpeg");
  await client.waitFor(() => client.events.some((event) => event.type === "test"));
  const probe = [...client.events].reverse().find((event) => event.type === "test");
  if (probe?.type !== "test") throw new Error("missing jpeg probe");
  expect(probe.format).toBe("jpeg");
  expect(probe.width).toBe(640);
  expect(probe.height).toBe(480);
  expect(probe.bytes[0]).toBe(0xff);

  const before = client.events.length;
  client.send("TEST gif");
  await client.waitFor(() =>
    messages(client.events.slice(before)).some(
      (message) => message.kind === "error" && message.text === "unsupported format",
    ),
  );
  client.close();
}, 20_000);

test("negotiates gif and keeps the fixture colors", async () => {
  const client = await openedClient();
  await handshake(client, ["FORMATS gif", "PREFER format gif"]);
  expect(messages(client.events).find((message) => message.kind === "formats")).toEqual({
    kind: "formats",
    formats: ["gif"],
  });
  const frame = await openFixture(client);
  expect(frame.format).toBe("gif");
  expect(frame.width).toBe(320);
  expect(frame.height).toBe(240);
  expect(String.fromCharCode(...frame.bytes.subarray(0, 6))).toBe("GIF89a");
  const image = decodeGif(frame.bytes);
  expect(rgba(image, 40, 40)).toEqual([255, 0, 0, 255]);
  expect(rgba(image, 280, 40)).toEqual([0, 255, 0, 255]);
  expect(rgba(image, 40, 200)).toEqual([0, 0, 255, 255]);
  expect(rgba(image, 280, 200)).toEqual([255, 255, 0, 255]);

  client.send("TEST gif");
  await client.waitFor(() => client.events.some((event) => event.type === "test" && event.format === "gif"));
  const probe = [...client.events].reverse().find((event) => event.type === "test");
  if (probe?.type !== "test") throw new Error("missing gif probe");
  expect(probe.width).toBe(640);
  expect(probe.height).toBe(480);
  expect(String.fromCharCode(...probe.bytes.subarray(0, 6))).toBe("GIF89a");
  expect(varied(decodeGif(probe.bytes))).toBe(true);

  const before = client.events.length;
  client.send("TEST png");
  await client.waitFor(() =>
    messages(client.events.slice(before)).some(
      (message) => message.kind === "error" && message.text === "unsupported format",
    ),
  );
  client.close();
}, 20_000);

test("renders the article at the asked size and leaves the open page alone", async () => {
  const client = await openedClient();
  await handshake(client, ["FORMATS png"]);
  client.send(`NAV 0 ${server.origin}/tests/fixture`);
  await client.waitFor(() => fixtureFrame(client.events) !== undefined);
  const frames = client.events.filter((event) => event.type === "frame").length;

  client.send("TEST png 200 120");
  await client.waitFor(() => client.events.some((event) => event.type === "test"));
  const sized = [...client.events].reverse().find((event) => event.type === "test");
  if (sized?.type !== "test") throw new Error("missing sized probe");
  expect(sized.format).toBe("png");
  expect(sized.width).toBe(200);
  expect(sized.height).toBe(120);
  expect(varied(decodePng(sized.bytes))).toBe(true);
  expect(client.events.filter((event) => event.type === "frame").length).toBe(frames);
  expect(
    messages(client.events).some(
      (message) => message.kind === "status" && message.loading === 0 && message.url.includes("/tests/fixture"),
    ),
  ).toBe(true);

  const before = client.events.length;
  client.send("TEST png 0 120");
  await client.waitFor(() =>
    messages(client.events.slice(before)).some(
      (message) => message.kind === "error" && message.text === "viewport is out of range",
    ),
  );
  client.send("TEST png 200");
  await client.waitFor(() =>
    messages(client.events).some((message) => message.kind === "error" && message.text === "invalid TEST"),
  );
  client.close();
}, 40_000);

test("uses jpeg alone when png is not offered", async () => {
  const client = await openedClient();
  await handshake(client, ["FORMATS jpeg"]);
  expect(messages(client.events).find((message) => message.kind === "formats")).toEqual({
    kind: "formats",
    formats: ["jpeg"],
  });
  const frame = await openFixture(client);
  expect(frame.format).toBe("jpeg");
  expectRed(rgba(decodeJpeg(frame.bytes), 40, 40));
  client.send("TEST png");
  await client.waitFor(() =>
    messages(client.events).some((message) => message.kind === "error" && message.text === "unsupported format"),
  );
  client.close();
}, 20_000);

test("quantizes the fixture to 216 colors and the orange paint swatch", async () => {
  const client = await openedClient();
  await handshake(client, ["FORMATS png", "PREFER format png", "PREFER colors 216", "PREFER dither n"]);
  const frame = await openFixture(client);
  expect(frame.format).toBe("png");
  const image = decodePng(frame.bytes);
  expect(rgba(image, 40, 40)).toEqual([255, 0, 0, 255]);
  expect(rgba(image, 280, 40)).toEqual([0, 255, 0, 255]);
  expect(rgba(image, 40, 200)).toEqual([0, 0, 255, 255]);
  expect(rgba(image, 280, 200)).toEqual([255, 255, 0, 255]);

  const framesBeforeClick = client.events.filter((event) => event.type === "frame").length;
  client.send("CLICK 0 160 102 1");
  await client.waitFor(() => client.events.filter((event) => event.type === "frame").length > framesBeforeClick);
  const painted = newestFrame(client.events);
  if (!painted) throw new Error("missing painted frame");
  expect(rgba(decodePng(painted.bytes), 280, 200)).toEqual([255, 153, 0, 255]);
  expect(rgba(decodePng(painted.bytes), 40, 40)).toEqual([255, 0, 0, 255]);
  client.close();
}, 20_000);

test("maps the fixture swatches to black and white", async () => {
  const client = await openedClient();
  await handshake(client, ["FORMATS png", "PREFER colors 2", "PREFER dither n"]);
  const frame = await openFixture(client);
  const image = decodePng(frame.bytes);
  expect(rgba(image, 40, 40)).toEqual([0, 0, 0, 255]);
  expect(rgba(image, 280, 40)).toEqual([255, 255, 255, 255]);
  expect(rgba(image, 40, 200)).toEqual([0, 0, 0, 255]);
  expect(rgba(image, 280, 200)).toEqual([255, 255, 255, 255]);
  client.close();
}, 20_000);

test("ignores an unknown format, palette, and quality", async () => {
  const client = await openedClient();
  await handshake(client, [
    "FORMATS png jpeg",
    "PREFER format gif",
    "PREFER colors 9",
    "PREFER quality 0",
    "PREFER dither q",
  ]);
  expect(messages(client.events).find((message) => message.kind === "formats")).toEqual({
    kind: "formats",
    formats: ["png", "jpeg"],
  });
  const frame = await openFixture(client);
  expect(frame.format).toBe("png");
  const framesBeforeClick = client.events.filter((event) => event.type === "frame").length;
  client.send("CLICK 0 160 102 1");
  await client.waitFor(() => client.events.filter((event) => event.type === "frame").length > framesBeforeClick);
  const painted = newestFrame(client.events);
  if (!painted) throw new Error("missing painted frame");
  expect(painted.format).toBe("png");
  expect(rgba(decodePng(painted.bytes), 280, 200)).toEqual([255, 136, 0, 255]);
  client.close();
}, 20_000);

test("switches the web client to jpeg and decodes it on the canvas", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      const probe = document.querySelector("#probe");
      return Boolean(go && !go.disabled && probe?.textContent === "Test PNG");
    });
    await page.click("#settings-open");
    await page.selectOption("#format", "jpeg");
    await page.click("#settings-apply");
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      const probe = document.querySelector("#probe");
      const format = document.querySelector("#format") as HTMLSelectElement | null;
      return Boolean(go && !go.disabled && probe?.textContent === "Test JPEG" && format?.value === "jpeg");
    });
    await page.fill("#url", "/tests/fixture");
    await page.click("#go");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      if (!canvas || canvas.width !== 1024 || canvas.height !== 768) return false;
      const pixel = canvas.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      return Boolean(pixel && pixel[0] > 220 && pixel[1] < 40 && pixel[2] < 40 && pixel[3] === 255);
    });
    await page.click("#more");
    await page.click("#probe");
    await page.waitForFunction(() => document.querySelector("#test")?.textContent?.startsWith("test jpeg ") === true);
  } finally {
    await browser.close();
  }
}, 20_000);

test("switches the web client to gif and decodes it on the canvas", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(go && !go.disabled && document.querySelector("#probe")?.textContent === "Test PNG");
    });
    await page.click("#settings-open");
    await page.selectOption("#format", "gif");
    await page.click("#settings-apply");
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      const format = document.querySelector("#format") as HTMLSelectElement | null;
      return Boolean(
        go && !go.disabled && document.querySelector("#probe")?.textContent === "Test GIF" && format?.value === "gif",
      );
    });
    await page.fill("#url", "/tests/fixture");
    await page.click("#go");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      if (!canvas || canvas.width !== 1024 || canvas.height !== 768) return false;
      const pixel = canvas.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      const green = canvas.getContext("2d")?.getImageData(280, 40, 1, 1).data;
      return Boolean(
        pixel &&
        green &&
        pixel[0] === 255 &&
        pixel[1] === 0 &&
        pixel[2] === 0 &&
        green[0] === 0 &&
        green[1] === 255 &&
        green[2] === 0,
      );
    });
    await page.click("#more");
    await page.click("#probe");
    await page.waitForFunction(() => document.querySelector("#test")?.textContent?.startsWith("test gif ") === true);
  } finally {
    await browser.close();
  }
}, 20_000);

test("switches from full color to black and white and back in Settings", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const apply = document.querySelector("#settings-apply") as HTMLButtonElement | null;
      return Boolean(apply && !apply.disabled);
    });
    await page.click("#settings-open");
    expect(await page.inputValue("#colors")).toBe("full");
    expect(await page.isDisabled("#dither")).toBe(true);
    await page.selectOption("#colors", "2");
    await page.selectOption("#dither", "n");
    await page.click("#settings-apply");
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(go && !go.disabled && document.querySelector("#status")?.textContent === "ready");
    });
    await page.fill("#url", "/tests/fixture");
    await page.click("#go");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const context = canvas?.getContext("2d");
      const red = context?.getImageData(40, 40, 1, 1).data;
      const green = context?.getImageData(280, 40, 1, 1).data;
      return Boolean(
        red &&
        green &&
        red[0] === 0 &&
        red[1] === 0 &&
        red[2] === 0 &&
        green[0] === 255 &&
        green[1] === 255 &&
        green[2] === 255,
      );
    });
    await page.click("#settings-open");
    await page.selectOption("#dither", "p");
    await page.selectOption("#colors", "full");
    expect(await page.isDisabled("#dither")).toBe(true);
    await page.click("#settings-apply");
    await page.waitForFunction(() => {
      const canvas = document.querySelector<HTMLCanvasElement>("#screen");
      const pixel = canvas?.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      return pixel && pixel[0] === 255 && pixel[1] === 0 && pixel[2] === 0;
    });
    expect(await page.locator('#network-log li[data-dir="out"] .body').allTextContents()).toContain(
      "PREFER colors full",
    );
    await page.click("#settings-open");
    await page.selectOption("#colors", "16");
    expect(await page.inputValue("#dither")).toBe("p");
  } finally {
    await browser.close();
  }
}, 20_000);
