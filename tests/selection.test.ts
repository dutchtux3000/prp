import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
import { InboundAssembler } from "../src/protocol/assemble";
import { startServer, type RunningServer } from "../src/server/serve";
import { PrpClient } from "./socket";

let server: RunningServer;
beforeAll(async () => {
  server = await startServer({ port: 0, loadDelayMs: 0, selectionLimit: 256 });
});
afterAll(async () => {
  await server.stop();
});

async function connect(features = "selection") {
  const client = new PrpClient(server.origin.replace("http", "ws") + "/prp");
  await client.open();
  for (const line of ["HELLO 1 320 240 1", "FEATURES " + features, "FORMATS png", "READY"]) client.send(line);
  return client;
}

test("TEXT validates lengths and UTF-8 and preserves line breaks", () => {
  const a = new InboundAssembler();
  const text = "\ufeffhé\r\n\tQUIT\n";
  const bytes = new TextEncoder().encode(text);
  a.pushText("TEXT 2 " + bytes.length);
  expect(a.pushBinary(bytes)).toEqual([{ type: "text", pageId: 2, text }]);
  a.pushText("TEXT 2 1");
  expect(a.pushBinary(bytes)[0]?.type).toBe("protocol-error");
  a.pushText("TEXT 2 1");
  expect(a.pushBinary(new Uint8Array([255]))[0]?.type).toBe("protocol-error");
  expect(a.pushText("TEXT 2 0")).toEqual([{ type: "text", pageId: 2, text: "" }]);
});

test("selection requires negotiation and stays out of old snapshots", async () => {
  const c = await connect("scroll");
  try {
    c.send("SELECTALL 0");
    await c.waitFor(() =>
      c.events.some(
        (e) => e.type === "message" && e.message.kind === "error" && e.message.text === "selection is not negotiated",
      ),
    );
    expect(c.events.some((e) => e.type === "message" && e.message.kind === "selection")).toBe(false);
  } finally {
    c.close();
  }
}, 20_000);

test("search, clear and page selection stay independent across pages", async () => {
  const c = await connect("selection search multipage partial");
  try {
    for (const line of [
      "NAV 0 /tests/search",
      "SEARCH 0 alpha",
      "GETSELECTION 0",
      "CLEARSELECTION 0",
      "GETSELECTION 0",
      "NEXT 0",
      "GETSELECTION 0",
      "NEWPAGE",
      "GETSELECTION 1",
      "SELECTALL 0 document",
      "GETSELECTION 0",
    ])
      c.send(line);
    await c.waitFor(() => c.events.filter((e) => e.type === "text").length === 5);
    const texts = c.events.filter((e) => e.type === "text");
    expect(texts.map((e) => e.text).slice(0, 4)).toEqual(["alpha", "", "alpha", ""]);
    expect(texts[4]?.text).toContain("wrapped phrase");
    const messages = c.events.flatMap((e) => (e.type === "message" ? [e.message] : []));
    expect(messages.filter((m) => m.kind === "selection").map((m) => m.length)).toEqual([
      0,
      0,
      5,
      0,
      5,
      0,
      Buffer.byteLength(texts[4]!.text),
    ]);
    expect(messages).toContainEqual({ kind: "match", pageId: 0, index: 2, total: 3 });
  } finally {
    c.close();
  }
}, 20_000);

test("field selections use UTF-8 bytes, preserve focus, exclude passwords and reject oversized reads", async () => {
  const c = await connect();
  try {
    for (const line of [
      "NAV 0 /tests/forms",
      "CLICK 0 170 150",
      "SELECTALL 0",
      "TYPE 0 café",
      "KEY 0 enter",
      "TYPE 0 世界",
      "SELECTALL 0",
      "GETSELECTION 0",
      "CLEARSELECTION 0",
      "GETSELECTION 0",
      "CLICK 0 170 80",
      "SELECTALL 0",
      "GETSELECTION 0",
      "CLEARSELECTION 0",
      "GETSELECTION 0",
      "CLICK 0 170 50",
      "SELECTALL 0",
      "GETSELECTION 0",
      "SELECTALL 0 document",
      "GETSELECTION 0",
      "CLICK 0 160 20",
      "SELECTALL 0",
      "TYPE 0 " + "é".repeat(130),
      "SELECTALL 0",
      "GETSELECTION 0",
    ])
      c.send(line);
    await c.waitFor(() => c.events.some((e) => e.type === "message" && e.message.kind === "error"));
    const messages = c.events.flatMap((e) => (e.type === "message" ? [e.message] : []));
    expect(messages).toContainEqual({ kind: "error", pageId: 0, text: "selection too large" });
    expect(messages).toContainEqual({ kind: "selection", pageId: 0, length: 12 });
    const texts = c.events.filter((e) => e.type === "text").map((e) => e.text);
    expect(texts.slice(0, 5)).toEqual(["café\n世界", "", "ada@example.com", "", ""]);
    expect(texts[5]).toContain("Password");
    expect(texts[5]).not.toContain("secret");
  } finally {
    c.close();
  }
}, 20_000);

test("More actions copies a remote selection and keeps local shortcuts local", async () => {
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  try {
    const page = await browser.newPage({ permissions: ["clipboard-read", "clipboard-write"] });
    page.setDefaultTimeout(5000);
    await page.goto(server.origin);
    await page.waitForSelector("#go:enabled");
    expect(await page.isVisible("#tests")).toBe(false);
    await page.fill("#url", "/tests/search");
    await page.press("#url", "Enter");
    await page.waitForFunction(() => document.title === "PRP Search");
    await page.click("#more");
    expect(await page.isDisabled("#copy")).toBe(true);
    await page.click("#select-all");
    await page.waitForSelector("#copy:enabled", { state: "attached" });
    await page.click("#more");
    await page.click("#copy");
    await page.waitForFunction(() => document.querySelector("#status")?.textContent === "Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("wrapped phrase");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#copy:disabled", { state: "attached" });
    await page.press("#url", "Control+a");
    const box = await page.locator("#screen").boundingBox();
    if (!box) throw new Error("Missing screen");
    await page.mouse.dblclick(box.x + (box.width * 16) / 1024, box.y + (box.height * 10) / 768);
    await page.waitForSelector("#copy:enabled", { state: "attached" });
    await page.keyboard.press("Control+c");
    await page.waitForFunction(async () => (await navigator.clipboard.readText()) === "alpha");
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Control+c");
    await page.waitForSelector("#manual-copy[open]");
    expect(await page.inputValue("#copy-text")).toContain("wrapped phrase");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => (document.querySelector("#copy-text") as HTMLTextAreaElement).value === "");
    const log = await page.textContent("#network-log");
    expect(log?.split("SELECTALL 0").length).toBe(3);
    expect(log).not.toContain("wrapped phrase");
  } finally {
    await browser.close();
  }
}, 20_000);
