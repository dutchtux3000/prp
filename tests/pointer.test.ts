import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
import type { InboundEvent } from "../src/protocol/messages";
import { startServer, type RunningServer } from "../src/server/serve";
import { PrpClient } from "./socket";

let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ port: 0, hostname: "127.0.0.1", loadDelayMs: 0 });
});

afterAll(async () => {
  await server.stop();
});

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

async function openPointer(): Promise<PrpClient> {
  const client = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  await client.open();
  client.send("HELLO 1 320 240 1");
  client.send("FEATURES scroll");
  client.send("FORMATS png");
  client.send("PREFER format png");
  client.send("PREFER updates off");
  client.send("READY");
  await client.waitFor(() => messages(client.events).some((message) => message.kind === "page"));
  client.send(`NAV 0 ${server.origin}/tests/pointer`);
  await client.waitFor(
    () =>
      messages(client.events).some(
        (message) => message.kind === "status" && message.loading === 0 && message.url.endsWith("/tests/pointer"),
      ) && titleText(client.events) === "pointer",
  );
  return client;
}

test("drags with shift and releases the right button", async () => {
  const client = await openPointer();
  client.send("DOWN 0 100 80 1 1 shift");
  client.send("MOUSE 0 150 80 shift");
  client.send("UP 0 150 80 1 1 shift");
  await client.waitFor(() => titleText(client.events).includes("click:0:1:shift"));
  const dragged = titleText(client.events);
  expect(dragged).toContain("mousedown:0:1:shift");
  expect(dragged).toContain("mousemove:0:0:shift");
  expect(dragged).toContain("mouseup:0:1:shift");
  client.send("DOWN 0 100 80 3 1");
  client.send("UP 0 100 80 3 1");
  await client.waitFor(() => titleText(client.events).includes("auxclick:2:1:none"));
  expect(titleText(client.events)).toContain("mousedown:2:1:none");
  client.close();
}, 20_000);

test("double-clicks with CLICK count and keeps a modified click", async () => {
  const client = await openPointer();
  client.send("CLICK 0 100 80 1 2");
  await client.waitFor(() => titleText(client.events).includes("dblclick:0:2:none"));
  client.send("CLICK 0 100 80 ctrl");
  await client.waitFor(() => titleText(client.events).includes("click:0:1:ctrl"));
  expect(titleText(client.events)).toContain("dblclick:0:2:none");
  client.close();
}, 20_000);

test("sends modified keys into a focused field", async () => {
  const client = await openPointer();
  client.send("CLICK 0 130 152");
  await client.waitFor(() =>
    messages(client.events).some((message) => message.kind === "focus" && message.areaId !== "none"),
  );
  client.send("KEY 0 a ctrl");
  await client.waitFor(() => titleText(client.events) === "key:a:ctrl");
  client.send("KEY 0 enter shift");
  await client.waitFor(() => titleText(client.events) === "key:Enter:shift");
  client.send("KEY 0 space");
  await client.waitFor(() => titleText(client.events) === "key:Space:none");
  client.close();
}, 20_000);

test("the web client drags, double-clicks, and sends a modified key", async () => {
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(go && !go.disabled && document.querySelector("#status")?.textContent === "ready");
    });
    await page.fill("#url", "/tests/pointer");
    await page.click("#go");
    await page.waitForFunction(() => document.querySelector("#title")?.textContent === "pointer");
    const canvasBox = await page.locator("#screen").boundingBox();
    if (!canvasBox) throw new Error("missing canvas");
    const startX = canvasBox.x + 100;
    const startY = canvasBox.y + 80;
    const endX = canvasBox.x + 150;
    await page.keyboard.down("Shift");
    await page.mouse.move(startX, startY);
    await page.waitForTimeout(60);
    await page.mouse.down();
    await page.waitForTimeout(60);
    await page.mouse.move(endX, startY);
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await page.waitForFunction(() => {
      const title = document.querySelector("#title")?.textContent ?? "";
      return (
        title.includes("mousedown:0:1:shift") &&
        title.includes("mouseup:0:1:shift") &&
        title.includes("mousemove:0:0:shift")
      );
    });
    // The status title grows and pushes the canvas down, so the box is read again.
    const nextBox = await page.locator("#screen").boundingBox();
    if (!nextBox) throw new Error("missing canvas");
    await page.mouse.dblclick(nextBox.x + 100, nextBox.y + 80);
    await page.waitForFunction(() => (document.querySelector("#title")?.textContent ?? "").includes("dblclick:0:2"));
    const fieldBox = await page.locator("#screen").boundingBox();
    if (!fieldBox) throw new Error("missing canvas");
    await page.mouse.click(fieldBox.x + 130, fieldBox.y + 152);
    await page.waitForFunction(() => {
      const focus = document.querySelector("#focus")?.textContent ?? "";
      return focus !== "focus none" && document.activeElement?.id === "key-capture";
    });
    await page.keyboard.press("Control+b");
    await page.waitForFunction(() => document.querySelector("#title")?.textContent === "key:b:ctrl");
    await page.keyboard.press("Shift+Enter");
    await page.waitForFunction(() => document.querySelector("#title")?.textContent === "key:Enter:shift");
    await page.keyboard.press("Space");
    await page.waitForFunction(() => document.querySelector("#title")?.textContent === "key:Space:none");
  } finally {
    await browser.close();
  }
}, 40_000);
