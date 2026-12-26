import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
import type { Area, InboundEvent } from "../src/protocol/messages";
import { startServer, type RunningServer } from "../src/server/serve";
import { PrpClient } from "./socket";

let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ port: 0, hostname: "127.0.0.1", loadDelayMs: 0 });
});

afterAll(async () => {
  await server.stop();
});

const controls: Array<{ type: string; x: number; y: number; w: number; h: number; cursor: string }> = [
  { type: "text", x: 112, y: 8, w: 200, h: 24, cursor: "text" },
  { type: "password", x: 112, y: 40, w: 200, h: 24, cursor: "text" },
  { type: "email", x: 112, y: 72, w: 200, h: 24, cursor: "text" },
  { type: "number", x: 112, y: 104, w: 200, h: 24, cursor: "text" },
  { type: "textarea", x: 112, y: 136, w: 200, h: 48, cursor: "text" },
  { type: "select", x: 112, y: 192, w: 200, h: 24, cursor: "crosshair" },
  { type: "checkbox", x: 112, y: 224, w: 16, h: 16, cursor: "crosshair" },
  { type: "radio", x: 112, y: 252, w: 16, h: 16, cursor: "crosshair" },
  { type: "file", x: 112, y: 280, w: 200, h: 24, cursor: "crosshair" },
  { type: "range", x: 112, y: 312, w: 200, h: 24, cursor: "crosshair" },
  { type: "color", x: 112, y: 344, w: 48, h: 24, cursor: "crosshair" },
  { type: "date", x: 112, y: 376, w: 200, h: 24, cursor: "text" },
  { type: "button", x: 112, y: 408, w: 120, h: 24, cursor: "crosshair" },
  { type: "submit", x: 112, y: 440, w: 120, h: 24, cursor: "crosshair" },
  { type: "a", x: 112, y: 472, w: 120, h: 24, cursor: "pointer" },
];

async function openedClient(): Promise<PrpClient> {
  const client = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  await client.open();
  return client;
}

function messages(events: InboundEvent[]) {
  return events.flatMap((event) => (event.type === "message" ? [event.message] : []));
}

function latestAreas(events: InboundEvent[]): Area[] {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "map") return event.areas;
  }
  return [];
}

function covers(area: Area, x: number, y: number, w: number, h: number): boolean {
  const cx = x + w / 2;
  const cy = y + h / 2;
  return area.x <= cx && cx < area.x + area.w && area.y <= cy && cy < area.y + area.h;
}

test("maps each form control and skips the hidden input", async () => {
  const client = await openedClient();
  client.send("HELLO 1 640 600 1");
  client.send("FEATURES scroll");
  client.send("FORMATS png");
  client.send("PREFER format png");
  client.send("PREFER updates off");
  client.send("READY");
  await client.waitFor(() => messages(client.events).some((message) => message.kind === "page"));
  client.send(`NAV 0 ${server.origin}/tests/forms`);
  await client.waitFor(() => {
    const loaded = messages(client.events).some(
      (message) => message.kind === "status" && message.loading === 0 && message.url.endsWith("/tests/forms"),
    );
    return loaded && latestAreas(client.events).some((area) => area.type === "textarea");
  });
  const areas = latestAreas(client.events);
  expect(areas.map((area) => area.type).sort()).toEqual(controls.map((control) => control.type).sort());
  for (const control of controls) {
    const area = areas.find((item) => item.type === control.type);
    expect(area && covers(area, control.x, control.y, control.w, control.h)).toBe(true);
  }
  const link = areas.find((area) => area.type === "a");
  expect(link?.href?.endsWith("/tests")).toBe(true);
  expect(messages(client.events).some((message) => message.kind === "title" && message.text === "PRP Forms")).toBe(
    true,
  );
  client.close();
}, 20_000);

test("shows form boxes and the cursor for each kind of control", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(go && !go.disabled && document.querySelector("#status")?.textContent === "ready");
    });
    await page.click("#settings-open");
    await page.check("#show-map");
    await page.click("#settings-apply");
    await page.fill("#url", "/tests/forms");
    await page.click("#go");
    await page.waitForFunction(
      (types: string[]) => {
        const canvas = document.querySelector("#screen") as HTMLElement | null;
        if (!canvas) return false;
        const frame = canvas.getBoundingClientRect();
        return types.every((type) => {
          const box = document.querySelector(`#map-overlay [data-type="${type}"]`) as HTMLElement | null;
          return box?.textContent === type && box.getBoundingClientRect().top >= frame.top;
        });
      },
      controls.map((control) => control.type),
    );
    const canvasBox = await page.locator("#screen").boundingBox();
    if (!canvasBox) throw new Error("missing canvas");
    for (const control of controls) {
      await page.mouse.move(canvasBox.x + control.x + control.w / 2, canvasBox.y + control.y + control.h / 2);
      const cursor = await page.evaluate(
        () => getComputedStyle(document.querySelector("#screen") as HTMLElement).cursor,
      );
      expect(cursor).toBe(control.cursor);
    }
  } finally {
    await browser.close();
  }
}, 20_000);
