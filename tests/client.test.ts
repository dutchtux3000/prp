import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type Page, type WebSocketRoute } from "playwright";
import { startServer, type RunningServer } from "../src/server/serve";
import { PrpClient } from "./socket";

let server: RunningServer;
let browser: Browser;

beforeAll(async () => {
  server = await startServer({ port: 0, loadDelayMs: 0 });
  browser = await chromium.launch({ headless: true, chromiumSandbox: true });
});

afterAll(async () => {
  await browser.close();
  await server.stop();
});

async function mockSession(page: Page, features: string, formats = "png") {
  let socket!: WebSocketRoute;
  const send = (...lines: string[]) => {
    for (const line of lines) socket.send(line + "\n");
  };
  await page.routeWebSocket("**/prp", (ws) => {
    socket = ws;
    ws.onMessage((line) => {
      if (line === "READY\n") {
        send(
          "SESSION local",
          "FEATURES " + features,
          "FORMATS " + formats,
          "PAGE 0 about:blank",
          "STATUS 0 0 about:blank",
        );
      }
    });
  });
  await page.goto(server.origin);
  await page.waitForSelector("#go:enabled");
  return { send, close: () => socket.close() };
}

function outbound(page: Page) {
  return page.locator('#network-log li[data-dir="out"] .body').allTextContents();
}

test("Quit discards the live session and Connect starts a fresh one", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForSelector("#quit:enabled");
    const line = await page.locator('#network-log li[data-dir="in"] .body').first().textContent();
    const id = line?.split(" ")[1];
    if (!id) throw new Error("missing session id");
    await page.click("#quit");
    expect(await outbound(page)).toContain("QUIT");
    expect(await page.isDisabled("#go")).toBe(true);
    expect(await page.textContent("#session")).toBe("");
    expect(await page.textContent("#reconnect")).toBe("Connect");
    const retry = new PrpClient(server.origin.replace("http", "ws") + "/prp");
    try {
      await retry.open();
      retry.send(`HELLO 1 320 240 1 ${id}`);
      retry.send("FEATURES resume");
      retry.send("READY");
      await retry.waitFor(() => retry.events.length > 0);
      expect(retry.events[0]).toMatchObject({ type: "message", message: { kind: "error", text: "resume failed" } });
    } finally {
      retry.close();
    }
    await page.click("#reconnect");
    await page.waitForSelector("#go:enabled");
    expect((await outbound(page)).filter((l) => l.startsWith("HELLO "))).toEqual([
      "HELLO 1 1024 768 1",
      "HELLO 1 1024 768 1",
    ]);
  } finally {
    await page.close();
  }
}, 20_000);

test("uses negotiated formats and ignores features the server did not accept", async () => {
  const page = await browser.newPage();
  try {
    const { send } = await mockSession(page, "future", "jpeg gif");
    send("SIZE 0 2048 2048 1", "AUTHREQ 0 basic Ignored", "UPLOAD 0 skip /skip", "CHANGED 0", "PING");
    await page.waitForFunction(() => document.querySelector("#network-log")?.textContent?.includes("PONG"));
    expect(await page.isHidden("#auth")).toBe(true);
    expect(await page.locator("#uploads li").count()).toBe(0);
    expect(await page.textContent("#changed")).toBe("");
    expect(await page.isHidden("#scroll-y")).toBe(true);
    for (const selector of ["#query", "#new-page", "#newpage", "#updates", "#format option[value=png]"]) {
      expect(await page.isDisabled(selector)).toBe(true);
    }
    expect(await page.inputValue("#format")).toBe("jpeg");
    expect(await page.textContent("#probe")).toBe("Test JPEG");
    await page.locator("#screen").dispatchEvent("wheel", { deltaY: 100 });
    await page.click("#more");
    await page.click("#probe");
    await page.click("#refresh");
    const lines = await outbound(page);
    expect(lines).toContain("TEST jpeg 1024 768");
    expect(lines).toContain("REFRESH 0");
    expect(lines.some((line) => line.startsWith("SCROLL "))).toBe(false);
  } finally {
    await page.close();
  }
}, 20_000);

test("adopts a reported scroll position without sending SCROLL", async () => {
  const page = await browser.newPage();
  try {
    const { send } = await mockSession(page, "scroll");
    send("SIZE 0 1024 2000 1 0 400");
    await page.waitForFunction(() => document.querySelector("#scroll-y")?.getAttribute("aria-valuenow") === "400");
    expect(await page.locator("#scroll-y").isHidden()).toBe(false);
    expect((await outbound(page)).some((line) => line.startsWith("SCROLL "))).toBe(false);
    send("SIZE 0 1024 768 1");
    await page.waitForFunction(() => document.querySelector("#scroll-y")?.getAttribute("aria-valuenow") === "0");
    expect(await outbound(page)).toContain("SCROLL 0 0 0 -1 -1");
  } finally {
    await page.close();
  }
}, 20_000);

test("queues sign-in requests and removes challenges for closed pages", async () => {
  const page = await browser.newPage();
  try {
    const { send } = await mockSession(page, "auth multipage");
    send("PAGE 1 about:blank", "AUTHREQ 0 basic First realm");
    await page.fill("#auth-user", "ada");
    await page.fill("#auth-pass", "one: two");
    send("AUTHREQ 1 basic Second realm", "STATUS 1 1 about:blank", "AUTHREQ 0 basic Third realm", "PING");
    await page.waitForFunction(() => document.querySelector("#network-log")?.textContent?.includes("PONG"));
    expect(await page.textContent("#auth-realm")).toBe("First realm");
    await page.click("#auth-submit");
    expect(await page.textContent("#auth-realm")).toBe("Second realm");
    expect(await page.inputValue("#auth-user")).toBe("");
    expect(await page.inputValue("#auth-pass")).toBe("");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector("#auth-realm")?.textContent === "Third realm");
    send("PAGES 1", "PAGE 1 about:blank");
    await page.waitForSelector("#auth", { state: "hidden" });
    const log = page.locator("#network-log");
    expect(await log.innerHTML()).not.toContain("First realm");
    expect(await log.innerHTML()).not.toContain("ada:one");
    expect(await outbound(page)).toContain("AUTH 0 basic [redacted]");
    await page.click("#network-open");
    await page.check("#network-auth");
    expect(await log.textContent()).toContain("First realm");
    expect((await outbound(page)).filter((l) => l.startsWith("AUTH "))).toEqual([
      "AUTH 0 basic ada:one: two",
      "AUTH 1 basic",
    ]);
    await page.click("#network-open");
    expect(await log.innerHTML()).not.toContain("ada:one");
    expect(await page.isChecked("#network-auth")).toBe(false);
  } finally {
    await page.close();
  }
}, 20_000);

test("replaces uploads per page and clears expired grants on close", async () => {
  const page = await browser.newPage();
  try {
    const { send, close } = await mockSession(page, "upload multipage");
    send("PAGE 1 about:blank", "UPLOAD 0 old /old", "UPLOAD 1 other /other", "UPLOAD 0 new /new", "PING");
    await page.waitForFunction(() => document.querySelector("#network-log")?.textContent?.includes("PONG"));
    expect(await page.locator("#uploads li").count()).toBe(2);
    const request = page.waitForRequest((req) => req.method() === "DELETE");
    await page.click('[data-upload-page="0"] button');
    expect((await request).url()).toBe(server.origin + "/new");
    send("PAGES 1", "PAGE 0 about:blank");
    await page.waitForSelector("#uploads li", { state: "detached" });
    send("UPLOAD 0 final /final");
    await page.waitForSelector("#uploads input");
    await close();
    await page.waitForSelector("#uploads li", { state: "detached" });
  } finally {
    await page.close();
  }
}, 20_000);

test("reconnect renegotiates formats and features without sending QUIT", async () => {
  const page = await browser.newPage();
  try {
    let count = 0;
    await page.routeWebSocket("**/prp", (ws) => {
      const first = ++count === 1;
      ws.onMessage((line) => {
        if (line !== "READY\n") return;
        ws.send("SESSION retained\n");
        ws.send(first ? "FEATURES resume upload search\n" : "FEATURES resume\n");
        ws.send(first ? "FORMATS png\n" : "FORMATS gif\n");
        if (!first) ws.send("PAGES 1\n");
        ws.send("PAGE 0 about:blank\n");
        ws.send("UPLOAD 0 grant /upload\n");
      });
    });
    await page.goto(server.origin);
    await page.waitForSelector("#uploads input");
    expect(await page.isEnabled("#query")).toBe(true);
    await page.click("#reconnect");
    await page.waitForSelector("#probe:enabled", { state: "attached" });
    expect(await page.textContent("#probe")).toBe("Test GIF");
    expect(await page.isDisabled("#query")).toBe(true);
    expect(await page.locator("#uploads li").count()).toBe(0);
    const sent = await outbound(page);
    expect(sent).toContain("HELLO 1 1024 768 1 retained");
    expect(sent).not.toContain("QUIT");
  } finally {
    await page.close();
  }
}, 20_000);
