import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Page } from "playwright";
import type { InboundEvent } from "../src/protocol/messages";
import {
  colorPanelSize,
  dateCellPoint,
  dateIconPoint,
  datePanelSize,
  eventHitsDateIcon,
  hexToHsv,
  isoDate,
  menuBox,
  optionPoint,
  panelOrigin,
  pickerMetrics,
  pickerScript,
  squareColor,
  squarePoint,
  type Box,
  type Size,
} from "../src/server/pickers";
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

const view: Size = { w: 640, h: 700 };
const pageColor: [number, number, number, number] = [239, 231, 210, 255];
const selectedColor: [number, number, number, number] = [26, 115, 232, 255];
const choice: Box = { x: 16, y: 16, w: 180, h: 24 };
const colorBox: Box = { x: 240, y: 16, w: 48, h: 24 };
const dateBox: Box = { x: 16, y: 300, w: 200, h: 24 };
const initial = "choice one color #336699 date 2026-01-15 native none";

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

function round(point: { x: number; y: number }): { x: number; y: number } {
  return { x: Math.round(point.x), y: Math.round(point.y) };
}

async function openPickers(): Promise<PrpClient> {
  const client = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  await client.open();
  client.send(`HELLO 1 ${view.w} ${view.h} 1`);
  client.send("FEATURES scroll");
  client.send("FORMATS png");
  client.send("PREFER format png");
  client.send("PREFER updates off");
  client.send("READY");
  await client.waitFor(() => messages(client.events).some((message) => message.kind === "page"));
  client.send(`NAV 0 ${server.origin}/tests/pickers`);
  // The title is sent before the picture. The blank page is already this size,
  // so wait until the frame itself is the pickers page.
  await client.waitFor(() => {
    if (titleText(client.events) !== initial) return false;
    const frame = newestFrame(client.events);
    if (!frame || frame.width !== view.w || frame.height !== view.h) return false;
    const sample = rgba(decodePng(frame.bytes), 4, 4);
    return sample[0] === pageColor[0] && sample[1] === pageColor[1] && sample[2] === pageColor[2];
  });
  return client;
}

async function gesture(client: PrpClient, points: Array<{ x: number; y: number }>): Promise<void> {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) throw new Error("empty gesture");
  const before = client.events.length;
  const start = round(first);
  const end = round(last);
  client.send(`DOWN 0 ${start.x} ${start.y} 1 1`);
  for (const point of points.slice(1, -1)) {
    const next = round(point);
    client.send(`MOUSE 0 ${next.x} ${next.y}`);
  }
  client.send(`UP 0 ${end.x} ${end.y} 1 1`);
  await client.waitFor(() => {
    const later = client.events.slice(before);
    return titleText(later).length > 0 && later.some((event) => event.type === "frame");
  });
}

test("places picker rows on the same grid the page draws", () => {
  expect(pickerScript()).toContain("function installPickers");
  expect(pickerScript()).not.toContain(": string");
  expect(new Date(2026, 0, 1).getDay()).toBe(4);
  expect(isoDate(2026, 0, 20)).toBe("2026-01-20");
  expect(hexToHsv("#336699").h).toBeCloseTo(210, 5);
  const picked = squareColor("#336699", pickerMetrics.sv / 2, pickerMetrics.sv / 2);
  expect(picked).toMatch(/^#[0-9a-f]{6}$/);
  expect(picked).not.toBe("#336699");
  const anchor = { x: 16, y: 300, w: 200, h: 24 };
  expect(eventHitsDateIcon(anchor, anchor.x + anchor.w - 11, false)).toBe(true);
  expect(eventHitsDateIcon(anchor, anchor.x + 40, false)).toBe(false);
  expect(pickerMetrics.selected).toBe("#1a73e8");
});

test("selects an option from the open list with the pointer", async () => {
  const client = await openPickers();
  try {
    const menu = menuBox(choice, 3, view);
    const opening = round({ x: choice.x + choice.w / 2, y: choice.y + choice.h / 2 });
    await gesture(client, [opening]);
    expect(titleText(client.events)).toBe(initial);
    const first = round(optionPoint(menu, 0));
    expect(pixel(client.events, first.x, first.y)).toEqual(selectedColor);
    expect(messages(client.events).some((message) => message.kind === "size" && message.scrollable === 1)).toBe(false);
    const second = round(optionPoint(menu, 1));
    await gesture(client, [second]);
    expect(titleText(client.events)).toBe("choice two color #336699 date 2026-01-15 native none");
    expect(pixel(client.events, first.x, first.y)).toEqual(pageColor);
  } finally {
    client.close();
  }
}, 20_000);

test("leaves the select unchanged when the pointer releases outside the list", async () => {
  const client = await openPickers();
  try {
    const opening = round({ x: choice.x + choice.w / 2, y: choice.y + choice.h / 2 });
    await gesture(client, [opening]);
    const first = round(optionPoint(menuBox(choice, 3, view), 0));
    expect(pixel(client.events, first.x, first.y)).toEqual(selectedColor);
    await gesture(client, [round({ x: 500, y: 500 })]);
    expect(titleText(client.events)).toBe(initial);
    expect(pixel(client.events, first.x, first.y)).toEqual(pageColor);
  } finally {
    client.close();
  }
}, 20_000);

test("picks a color by dragging across the overlay", async () => {
  const client = await openPickers();
  try {
    const opening = round({ x: colorBox.x + colorBox.w / 2, y: colorBox.y + colorBox.h / 2 });
    await gesture(client, [opening]);
    expect(titleText(client.events)).toBe(initial);
    const panel = { ...panelOrigin(colorBox, colorPanelSize(), view), ...colorPanelSize() };
    const chrome = round({ x: panel.x + 4, y: panel.y + 4 });
    expect(pixel(client.events, chrome.x, chrome.y)).toEqual([255, 255, 255, 255]);
    const center = round(squarePoint(panel, pickerMetrics.sv / 2, pickerMetrics.sv / 2));
    const start = round(squarePoint(panel, 8, 8));
    await gesture(client, [start, center]);
    const expected = squareColor("#336699", pickerMetrics.sv / 2, pickerMetrics.sv / 2);
    expect(titleText(client.events)).toBe(`choice one color ${expected} date 2026-01-15 native none`);
  } finally {
    client.close();
  }
}, 20_000);

test("picks a date from the calendar and ignores the text field", async () => {
  const client = await openPickers();
  try {
    const field = round({ x: dateBox.x + 40, y: dateBox.y + dateBox.h / 2 });
    await gesture(client, [field]);
    expect(titleText(client.events)).toBe(initial);
    const below = round({ x: dateBox.x + 24, y: dateBox.y + dateBox.h + 20 });
    expect(pixel(client.events, below.x, below.y)).toEqual(pageColor);

    await gesture(client, [round(dateIconPoint(dateBox))]);
    expect(titleText(client.events)).toBe(initial);
    const panel = { ...panelOrigin(dateBox, datePanelSize(), view), ...datePanelSize() };
    const chrome = round({ x: panel.x + 4, y: panel.y + 4 });
    expect(pixel(client.events, chrome.x, chrome.y)).toEqual([255, 255, 255, 255]);
    const day = round(dateCellPoint(panel, 2026, 0, 20));
    await gesture(client, [day]);
    expect(titleText(client.events)).toBe("choice one color #336699 date 2026-01-20 native none");
    expect(pixel(client.events, chrome.x, chrome.y)).toEqual(pageColor);
  } finally {
    client.close();
  }
}, 20_000);

async function clickRemote(page: Page, x: number, y: number, viewWidth: number, viewHeight: number): Promise<void> {
  const box = await page.locator("#screen").boundingBox();
  if (!box) throw new Error("missing canvas");
  await page.mouse.click(
    box.x + ((x + 0.25) / viewWidth) * box.width,
    box.y + ((y + 0.25) / viewHeight) * box.height,
  );
}

test("the web client chooses an option, a color, and a date", async () => {
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  const context = await browser.newContext({ viewport: { width: 1400, height: 1200 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(go && !go.disabled && document.querySelector("#status")?.textContent === "ready");
    });
    await page.fill("#url", "/tests/pickers");
    await page.click("#go");
    await page.waitForFunction(
      (title) => document.querySelector("#title")?.textContent === title,
      initial,
    );
    const viewWidth = Number(await page.locator("#view-width").inputValue());
    const viewHeight = Number(await page.locator("#view-height").inputValue());
    const remote = { w: viewWidth, h: viewHeight };

    await clickRemote(page, choice.x + choice.w / 2, choice.y + choice.h / 2, viewWidth, viewHeight);
    const menu = menuBox(choice, 3, remote);
    const option = optionPoint(menu, 1);
    await clickRemote(page, option.x, option.y, viewWidth, viewHeight);
    await page.waitForFunction(
      (title) => document.querySelector("#title")?.textContent === title,
      "choice two color #336699 date 2026-01-15 native none",
    );

    await clickRemote(page, colorBox.x + colorBox.w / 2, colorBox.y + colorBox.h / 2, viewWidth, viewHeight);
    const colorPanel = { ...panelOrigin(colorBox, colorPanelSize(), remote), ...colorPanelSize() };
    const center = squarePoint(colorPanel, pickerMetrics.sv / 2, pickerMetrics.sv / 2);
    const expected = squareColor("#336699", pickerMetrics.sv / 2, pickerMetrics.sv / 2);
    await clickRemote(page, center.x, center.y, viewWidth, viewHeight);
    await page.waitForFunction(
      (title) => document.querySelector("#title")?.textContent === title,
      `choice two color ${expected} date 2026-01-15 native none`,
    );

    const icon = dateIconPoint(dateBox);
    await clickRemote(page, icon.x, icon.y, viewWidth, viewHeight);
    const datePanel = { ...panelOrigin(dateBox, datePanelSize(), remote), ...datePanelSize() };
    const day = dateCellPoint(datePanel, 2026, 0, 20);
    await clickRemote(page, day.x, day.y, viewWidth, viewHeight);
    await page.waitForFunction(
      (title) => document.querySelector("#title")?.textContent === title,
      `choice two color ${expected} date 2026-01-20 native none`,
    );
  } finally {
    await browser.close();
  }
}, 40_000);
