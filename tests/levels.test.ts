import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
import type { InboundEvent } from "../src/protocol/messages";
import { prefsForSession, sessionLevel } from "../src/server/levels";
import { startServer, type RunningServer } from "../src/server/serve";
import { PrpClient } from "./socket";

let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ port: 0, hostname: "127.0.0.1", loadDelayMs: 0 });
});

afterAll(async () => {
  await server.stop();
});

test("a level is the features the client offers", () => {
  expect(sessionLevel(["scroll"])).toBe(1);
  expect(sessionLevel([])).toBe(1);
  expect(sessionLevel(["scroll", "search"])).toBe(2);
  expect(sessionLevel(["resume"])).toBe(2);
  expect(sessionLevel(["darkmode"])).toBe(2);
});

test("level 1 keeps picture preferences and drops update and popup preferences", () => {
  const prefers = new Map([
    ["format", "png"],
    ["colors", "2"],
    ["quality", "60"],
    ["dither", "n"],
    ["scale", "1"],
    ["updates", "on"],
    ["newpage", "block"],
    ["darkmode", "on"],
  ]);
  expect(prefsForSession(["scroll"], prefers)).toEqual(
    new Map([
      ["format", "png"],
      ["colors", "2"],
      ["quality", "60"],
      ["dither", "n"],
      ["scale", "1"],
    ]),
  );
  expect(prefsForSession(["scroll", "updates"], prefers).get("updates")).toBe("on");
  expect(prefsForSession(["scroll", "updates"], prefers).has("newpage")).toBe(false);
  expect(prefsForSession(["scroll", "newpage"], prefers).get("newpage")).toBe("block");
  expect(prefsForSession(["scroll", "search"], prefers).has("updates")).toBe(false);
});

function messages(events: InboundEvent[]) {
  return events.flatMap((event) => (event.type === "message" ? [event.message] : []));
}

test("a scroll-only session ignores update and popup preferences", async () => {
  const client = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  await client.open();
  client.send("HELLO 1 320 240 1");
  client.send("FEATURES scroll");
  client.send("FORMATS png");
  client.send("PREFER format png");
  client.send("PREFER colors 2");
  client.send("PREFER updates on");
  client.send("PREFER newpage block");
  client.send("READY");
  await client.waitFor(() => messages(client.events).some((message) => message.kind === "page"));
  expect(messages(client.events).find((message) => message.kind === "features")).toEqual({
    kind: "features",
    features: ["scroll"],
  });
  client.send(`NAV 0 ${server.origin}/tests/updates?tick=1`);
  await client.waitFor(() =>
    messages(client.events).some(
      (message) => message.kind === "status" && message.loading === 0 && message.url.includes("/tests/updates"),
    ),
  );
  const mark = client.events.length;
  await new Promise((resolve) => setTimeout(resolve, 500));
  const during = messages(client.events.slice(mark));
  expect(during.some((message) => message.kind === "changed")).toBe(false);
  client.send("NEWPAGE");
  await client.waitFor(() =>
    messages(client.events).some(
      (message) => message.kind === "error" && message.text === "multipage is not negotiated",
    ),
  );
  client.send("SEARCH 0 alpha");
  await client.waitFor(() =>
    messages(client.events).some((message) => message.kind === "error" && message.text === "search is not negotiated"),
  );
  const frames = client.events.filter((event) => event.type === "frame").length;
  client.send("CLICK 0 10 10");
  await client.waitFor(() => client.events.filter((event) => event.type === "frame").length > frames);
  const frame = [...client.events].reverse().find((event) => event.type === "frame");
  if (!frame || frame.type !== "frame") throw new Error("missing frame");
  expect(frame.format).toBe("png");
  expect(frame.width).toBe(320);
  expect(frame.height).toBe(240);
  client.close();
}, 20_000);

test("the web client switches level and the server follows that level", async () => {
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(go && !go.disabled && document.querySelector("#status")?.textContent === "ready");
    });
    expect(await page.locator("#find").isHidden()).toBe(false);
    expect(await page.locator("#pages").isHidden()).toBe(false);
    expect(await page.locator("#refresh").isHidden()).toBe(false);
    await page.click("#settings-open");
    expect(await page.inputValue("#level")).toBe("2");
    expect(await page.locator("#settings-updates").isHidden()).toBe(false);
    expect(await page.locator("#settings-popups").isHidden()).toBe(false);
    expect(await page.locator("#settings-map").isHidden()).toBe(false);
    await page.selectOption("#level", "1");
    await page.waitForFunction(() => document.querySelector("#settings-updates")?.hasAttribute("hidden") === true);
    expect(await page.locator("#settings-popups").isHidden()).toBe(true);
    expect(await page.locator("#settings-map").isHidden()).toBe(true);
    expect(await page.locator("#darkmode").isHidden()).toBe(true);
    expect(await page.locator("#settings-note").innerText()).toBe(
      "Picture applies when the session reconnects. Viewport applies immediately.",
    );
    await page.selectOption("#colors", "2");
    await page.fill("#view-width", "320");
    await page.fill("#view-height", "240");
    await page.evaluate(() => {
      (document.querySelector("#network-clear") as HTMLButtonElement).click();
    });
    await page.click("#settings-apply");
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      const lines = [...document.querySelectorAll('#network-log li[data-dir="out"] .body')].map(
        (node) => node.textContent,
      );
      return Boolean(
        go &&
        !go.disabled &&
        document.querySelector("#status")?.textContent === "ready" &&
        lines.includes("FEATURES scroll"),
      );
    });
    const level1Lines = await page.locator('#network-log li[data-dir="out"] .body').allTextContents();
    expect(level1Lines).toContain("FEATURES scroll");
    expect(level1Lines).toContain("HELLO 1 320 240 1");
    expect(level1Lines).toContain("PREFER colors 2");
    expect(level1Lines).toContain("PREFER scale 1");
    expect(
      level1Lines.some(
        (line) => line.includes("multipage") || line.startsWith("PREFER updates") || line.startsWith("PREFER newpage"),
      ),
    ).toBe(false);
    expect(await page.locator("#find").isHidden()).toBe(true);
    expect(await page.locator("#pages").isHidden()).toBe(true);
    expect(await page.locator("#refresh").isHidden()).toBe(false);
    expect(await page.locator("#refresh").isEnabled()).toBe(true);
    expect(await page.locator("#reconnect").isHidden()).toBe(true);
    await page.click("#refresh");
    await page.waitForFunction(() =>
      [...document.querySelectorAll('#network-log li[data-dir="out"] .body')].some(
        (node) => node.textContent === "REFRESH 0",
      ),
    );
    await page.fill("#url", "/tests/fixture");
    await page.click("#go");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      if (!canvas || canvas.width !== 320 || canvas.height !== 240) return false;
      if (document.querySelector("#title")?.textContent !== "PRP Fixture") return false;
      const pixel = canvas.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      const green = canvas.getContext("2d")?.getImageData(280, 40, 1, 1).data;
      return Boolean(
        pixel &&
        green &&
        pixel[0] === 0 &&
        pixel[1] === 0 &&
        pixel[2] === 0 &&
        green[0] === 255 &&
        green[1] === 255 &&
        green[2] === 255,
      );
    });
    await page.evaluate(() => {
      (document.querySelector("#network-clear") as HTMLButtonElement).click();
    });
    expect(await page.isHidden("#map")).toBe(true);
    expect(await page.textContent("#map")).toBe("map 0");
    expect(await page.isEnabled("#quit")).toBe(true);
    const canvasBox = await page.locator("#screen").boundingBox();
    if (!canvasBox) throw new Error("missing canvas");
    await page.mouse.click(canvasBox.x + 20, canvasBox.y + 20);
    await page.waitForFunction(() =>
      [...document.querySelectorAll('#network-log li[data-dir="out"] .body')].some((node) =>
        node.textContent?.startsWith("CLICK 0 "),
      ),
    );
    const clickLines = await page.locator('#network-log li[data-dir="out"] .body').allTextContents();
    expect(
      clickLines.some((line) => line.startsWith("DOWN ") || line.startsWith("MOUSE ") || line.startsWith("UP ")),
    ).toBe(false);
    await page.waitForFunction(() => {
      const bar = document.querySelector("#scroll-y") as HTMLElement | null;
      return Boolean(bar && !bar.hidden);
    });
    await page.click("#status");
    await page.keyboard.press("PageDown");
    await page.waitForFunction(() =>
      [...document.querySelectorAll('#network-log li[data-dir="out"] .body')].some(
        (node) => node.textContent === "SCROLL 0 0 160 -1 -1",
      ),
    );
    await page.click("#settings-open");
    await page.selectOption("#level", "2");
    await page.waitForFunction(() => document.querySelector("#settings-updates")?.hasAttribute("hidden") === false);
    expect(await page.locator("#settings-popups").isHidden()).toBe(false);
    expect(await page.locator("#settings-map").isHidden()).toBe(false);
    await page.evaluate(() => {
      (document.querySelector("#network-clear") as HTMLButtonElement).click();
    });
    await page.click("#settings-apply");
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      const lines = [...document.querySelectorAll('#network-log li[data-dir="out"] .body')].map(
        (node) => node.textContent,
      );
      return Boolean(
        go &&
        !go.disabled &&
        document.querySelector("#status")?.textContent === "ready" &&
        lines.includes("FEATURES scroll multipage newpage search updates partial upload auth resume darkmode selection"),
      );
    });
    const level2Lines = await page.locator('#network-log li[data-dir="out"] .body').allTextContents();
    expect(level2Lines).toContain("PREFER darkmode off");
    expect(level2Lines).toContain("PREFER updates off");
    expect(level2Lines).toContain("PREFER newpage allow");
    expect(await page.locator("#find").isHidden()).toBe(false);
    expect(await page.locator("#pages").isHidden()).toBe(false);
    expect(await page.locator("#refresh").isHidden()).toBe(false);
    expect(await page.locator("#reconnect").isHidden()).toBe(false);
  } finally {
    await browser.close();
  }
}, 40_000);

test("the web client sends words and bare addresses for the server to resolve", async () => {
  const local = await startServer({
    pool: server.pool,
    loadDelayMs: 0,
    searchEngine: server.origin + "/tests/search?term=",
  });
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  try {
    const page = await browser.newPage();
    await page.goto(local.origin);
    await page.waitForSelector("#go:enabled");
    for (const [input, path] of [
      ["red  & blue", "/tests/search?term=red%20%20%26%20blue"],
      [server.origin.slice("http://".length) + "/tests/fixture", "/tests/fixture"],
    ]) {
      await page.fill("#url", input);
      await page.press("#url", "Enter");
      await page.waitForFunction((url) => {
        const lines = document.querySelectorAll('#network-log li[data-dir="in"] .body');
        return [...lines].some((line) => line.textContent === "STATUS 0 0 " + url);
      }, server.origin + path);
      expect(await page.inputValue("#url")).toBe(server.origin + path);
      const sent = await page.locator('#network-log li[data-dir="out"] .body').allTextContents();
      expect(sent).toContain("NAV 0 " + input);
    }
  } finally {
    await browser.close();
    await local.stop();
  }
}, 20_000);
