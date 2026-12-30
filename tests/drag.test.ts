import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
import type { InboundEvent } from "../src/protocol/messages";
import { startServer, type RunningServer } from "../src/server/serve";
import { decodePng, rgba } from "./png";
import { PrpClient } from "./socket";

let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ port: 0, hostname: "127.0.0.1", loadDelayMs: 0 });
});

afterAll(async () => {
  await server.stop();
});

// The piece starts at (40, 40) and is 48×48. Grabs use its center, so a pointer
// at (px, py) leaves the piece's top-left at (px - 24, py - 24).
const piece = { x: 40, y: 40, w: 48, h: 48 };
const grab = { x: piece.x + piece.w / 2, y: piece.y + piece.h / 2 };
const zone = { x: 160, y: 48, w: 120, h: 120 };
const mid = { x: 140, y: 96 };
const end = { x: 220, y: 128 };
const pieceColor: [number, number, number, number] = [255, 0, 0, 255];
const zoneColor: [number, number, number, number] = [197, 217, 255, 255];
const pageColor: [number, number, number, number] = [255, 255, 255, 255];

function pieceOrigin(pointerX: number, pointerY: number): { x: number; y: number } {
  return { x: pointerX - (grab.x - piece.x), y: pointerY - (grab.y - piece.y) };
}

function messages(events: InboundEvent[]) {
  return events.flatMap((event) => (event.type === "message" ? [event.message] : []));
}

function titleText(events: InboundEvent[]): string {
  let text = "";
  for (const event of events) {
    if (event.type === "message" && event.message.kind === "title") text = event.message.text;
  }
  return text;
}

function newestFrame(events: InboundEvent[]) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "frame") return event;
  }
  return undefined;
}

function pixel(events: InboundEvent[], x: number, y: number): [number, number, number, number] {
  const frame = newestFrame(events);
  if (!frame) throw new Error("missing frame");
  return rgba(decodePng(frame.bytes), x, y);
}

function dragReport(title: string): { trail: Array<{ x: number; y: number }>; x: number; y: number } {
  const match = title.match(/^dragged((?:\s+\d+\s+\d+)+) dropped (\d+) (\d+)$/);
  if (!match?.[1] || !match[2] || !match[3]) throw new Error(`unexpected drag title ${title}`);
  const nums = match[1].trim().split(/\s+/).map(Number);
  const trail: Array<{ x: number; y: number }> = [];
  for (let index = 0; index < nums.length; index += 2) {
    const x = nums[index];
    const y = nums[index + 1];
    if (x === undefined || y === undefined) throw new Error(`unexpected drag title ${title}`);
    trail.push({ x, y });
  }
  return { trail, x: Number(match[2]), y: Number(match[3]) };
}

function insideZone(x: number, y: number, w: number, h: number): boolean {
  return x >= zone.x && y >= zone.y && x + w <= zone.x + zone.w && y + h <= zone.y + zone.h;
}

async function openDrag(): Promise<PrpClient> {
  const client = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  await client.open();
  client.send("HELLO 1 320 240 1");
  client.send("FEATURES scroll");
  client.send("FORMATS png");
  client.send("PREFER format png");
  client.send("PREFER updates off");
  client.send("READY");
  await client.waitFor(() => messages(client.events).some((message) => message.kind === "page"));
  client.send(`NAV 0 ${server.origin}/tests/drag`);
  await client.waitFor(() => {
    if (titleText(client.events) !== `ready ${piece.x} ${piece.y}`) return false;
    const frame = newestFrame(client.events);
    if (!frame || frame.width !== 320 || frame.height !== 240) return false;
    const start = rgba(decodePng(frame.bytes), grab.x, grab.y);
    return start[0] === pieceColor[0] && start[1] === pieceColor[1] && start[2] === pieceColor[2];
  });
  return client;
}

test("drags an element onto the drop target and leaves it there", async () => {
  const client = await openDrag();
  try {
    expect(pixel(client.events, grab.x, grab.y)).toEqual(pieceColor);
    expect(pixel(client.events, end.x, end.y)).toEqual(zoneColor);
    const before = client.events.length;
    client.send(`DOWN 0 ${grab.x} ${grab.y} 1 1`);
    client.send(`MOUSE 0 ${mid.x} ${mid.y}`);
    client.send(`MOUSE 0 ${end.x} ${end.y}`);
    client.send(`UP 0 ${end.x} ${end.y} 1 1`);
    await client.waitFor(() => {
      const later = client.events.slice(before);
      return titleText(later).includes("dropped") && later.some((event) => event.type === "frame");
    });
    const title = titleText(client.events);
    const report = dragReport(title);
    const draggedMid = pieceOrigin(mid.x, mid.y);
    const dropped = pieceOrigin(end.x, end.y);
    expect(report.trail).toContainEqual(draggedMid);
    expect(report.trail[report.trail.length - 1]).toEqual(dropped);
    expect(report).toMatchObject({ x: dropped.x, y: dropped.y });
    expect(insideZone(report.x, report.y, piece.w, piece.h)).toBe(true);
    expect(insideZone(draggedMid.x, draggedMid.y, piece.w, piece.h)).toBe(false);
    const landed = client.events.slice(before);
    expect(pixel(landed, grab.x, grab.y)).toEqual(pageColor);
    expect(pixel(landed, end.x, end.y)).toEqual(pieceColor);
    expect(pixel(landed, dropped.x + piece.w - 1, dropped.y + piece.h - 1)).toEqual(pieceColor);
    expect(pixel(landed, zone.x + 8, zone.y + 8)).toEqual(zoneColor);
  } finally {
    client.close();
  }
}, 20_000);

test("the web client drags an element onto the drop target", async () => {
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(go && !go.disabled && document.querySelector("#status")?.textContent === "ready");
    });
    await page.fill("#url", "/tests/drag");
    await page.click("#go");
    await page.waitForFunction(
      ({ title, x, y }) => {
        if (document.querySelector("#title")?.textContent !== title) return false;
        const canvas = document.querySelector("#screen");
        if (!(canvas instanceof HTMLCanvasElement)) return false;
        const sample = canvas.getContext("2d")?.getImageData(x, y, 1, 1).data;
        return sample?.[0] === 255 && sample?.[1] === 0 && sample?.[2] === 0;
      },
      { title: `ready ${piece.x} ${piece.y}`, x: grab.x, y: grab.y },
    );
    const canvasBox = await page.locator("#screen").boundingBox();
    if (!canvasBox) throw new Error("missing canvas");
    await page.mouse.move(canvasBox.x + grab.x, canvasBox.y + grab.y);
    await page.waitForTimeout(60);
    await page.mouse.down();
    await page.waitForTimeout(60);
    await page.mouse.move(canvasBox.x + mid.x, canvasBox.y + mid.y);
    await page.waitForTimeout(60);
    await page.mouse.move(canvasBox.x + end.x, canvasBox.y + end.y);
    await page.waitForTimeout(60);
    await page.mouse.up();
    await page.waitForFunction(() => (document.querySelector("#title")?.textContent ?? "").includes("dropped"));
    const title = await page.locator("#title").textContent();
    if (!title) throw new Error("missing drag title");
    const report = dragReport(title);
    const dropped = pieceOrigin(end.x, end.y);
    expect(report.trail.length).toBeGreaterThan(1);
    expect(report.trail[report.trail.length - 1]).toEqual({ x: report.x, y: report.y });
    expect(Math.abs(report.x - dropped.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(report.y - dropped.y)).toBeLessThanOrEqual(2);
    expect(insideZone(report.x, report.y, piece.w, piece.h)).toBe(true);
    const first = report.trail[0];
    if (!first) throw new Error("missing drag point");
    expect(insideZone(first.x, first.y, piece.w, piece.h)).toBe(false);
    const sample = await page.evaluate(
      ({ homeX, homeY, pieceX, pieceY, cornerX, cornerY, zoneX, zoneY }) => {
        const canvas = document.querySelector("#screen");
        if (!(canvas instanceof HTMLCanvasElement)) return null;
        const context = canvas.getContext("2d");
        if (!context) return null;
        const read = (x: number, y: number) => Array.from(context.getImageData(x, y, 1, 1).data);
        return {
          home: read(homeX, homeY),
          piece: read(pieceX, pieceY),
          corner: read(cornerX, cornerY),
          zone: read(zoneX, zoneY),
        };
      },
      {
        homeX: grab.x,
        homeY: grab.y,
        pieceX: report.x + piece.w / 2,
        pieceY: report.y + piece.h / 2,
        cornerX: report.x + piece.w - 1,
        cornerY: report.y + piece.h - 1,
        zoneX: zone.x + 8,
        zoneY: zone.y + 8,
      },
    );
    expect(sample?.home).toEqual(pageColor);
    expect(sample?.piece).toEqual(pieceColor);
    expect(sample?.corner).toEqual(pieceColor);
    expect(sample?.zone).toEqual(zoneColor);
  } finally {
    await browser.close();
  }
}, 40_000);
