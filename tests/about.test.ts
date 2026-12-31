import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
import { PROTOCOL_VERSION } from "../src/protocol/version";
import type { InboundEvent } from "../src/protocol/messages";
import { SESSION_COOKIE } from "../src/server/about-page";
import { PROTOCOL_FEATURES } from "../src/server/levels";
import { PINNED_BUN, PINNED_CHROMIUM, PINNED_FLASHWRIGHT } from "../src/server/runtime";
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

function featureRow(id: string, features: readonly string[]): string {
  const value = features.length === 0 ? "none" : features.join(" ");
  return `<dd id="${id}">${value}</dd>`;
}

test("about reports the runtime and an empty session when no browser is attached", async () => {
  const rejected = await fetch(`${server.origin}/about`, { method: "POST" });
  expect(rejected.status).toBe(405);

  const response = await fetch(`${server.origin}/about`, { headers: { "user-agent": "curl/8.0" } });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/html");
  expect(response.headers.get("cache-control")).toBe("no-store");
  const html = await response.text();
  expect(html).toContain("<title>PRP About</title>");
  expect(html).toContain(`<dd id="bun">${PINNED_BUN}</dd>`);
  expect(html).toContain(`<dd id="flashwright">${PINNED_FLASHWRIGHT}</dd>`);
  expect(html).toContain(`<dd id="protocol">${PROTOCOL_VERSION}</dd>`);
  expect(html).toContain(`Chrome/${PINNED_CHROMIUM}`);
  expect(html).not.toContain("HeadlessChrome");
  expect(html).not.toContain("curl/8.0");
  expect(html).toContain('<dd id="session">none</dd>');
  expect(html).toContain(featureRow("features-used", []));
  expect(html).toContain(featureRow("features-unused", PROTOCOL_FEATURES));
  expect(html).not.toContain("<table");

  const forged = "ab".repeat(16);
  const missing = await fetch(`${server.origin}/about`, { headers: { cookie: `${SESSION_COOKIE}=${forged}` } });
  const missingHtml = await missing.text();
  expect(missingHtml).toContain('<dd id="session">none</dd>');
  expect(missingHtml).not.toContain(forged);
  const hostile = await fetch(`${server.origin}/about`, {
    headers: { cookie: `${SESSION_COOKIE}="<script>"` },
  });
  expect(await hostile.text()).not.toContain("<script>");
});

test("about shows the session that loaded it and leaves another session alone", async () => {
  const client = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  const other = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  await client.open();
  await other.open();
  try {
    client.send("HELLO 1 320 240 1");
    client.send("FEATURES scroll search");
    client.send("FORMATS png");
    client.send("READY");
    other.send("HELLO 1 320 240 1");
    other.send("FEATURES scroll upload");
    other.send("FORMATS png");
    other.send("READY");
    await client.waitFor(() =>
      messages(client.events).some((message) => message.kind === "page" && message.pageId === 0),
    );
    await other.waitFor(() => messages(other.events).some((message) => message.kind === "page" && message.pageId === 0));
    const session = messages(client.events).find((message) => message.kind === "session");
    const otherSession = messages(other.events).find((message) => message.kind === "session");
    if (session?.kind !== "session" || otherSession?.kind !== "session") throw new Error("missing session");

    client.send(`NAV 0 ${server.origin}/about`);
    await client.waitFor(() =>
      messages(client.events).some(
        (message) =>
          message.kind === "status" && message.loading === 0 && message.url.endsWith("/about") && message.pageId === 0,
      ),
    );
    await client.waitFor(() =>
      messages(client.events).some((message) => message.kind === "title" && message.text === "PRP About"),
    );
    client.send(`SEARCH 0 ${session.sessionId}`);
    await client.waitFor(() =>
      messages(client.events).some((message) => message.kind === "match" && message.total === 1),
    );

    const html = await (
      await fetch(`${server.origin}/about`, { headers: { cookie: `${SESSION_COOKIE}=${session.sessionId}` } })
    ).text();
    expect(html).toContain(`<dd id="session">${session.sessionId}</dd>`);
    expect(html).toContain(featureRow("features-used", ["scroll", "search"]));
    expect(html).toContain(
      featureRow(
        "features-unused",
        PROTOCOL_FEATURES.filter((feature) => feature !== "scroll" && feature !== "search"),
      ),
    );
    expect(html).toContain(`Chrome/${PINNED_CHROMIUM}`);
    expect(html).not.toContain(otherSession.sessionId);

    const otherHtml = await (
      await fetch(`${server.origin}/about`, { headers: { cookie: `${SESSION_COOKIE}=${otherSession.sessionId}` } })
    ).text();
    expect(otherHtml).toContain(`<dd id="session">${otherSession.sessionId}</dd>`);
    expect(otherHtml).toContain(featureRow("features-used", ["scroll", "upload"]));
    expect(otherHtml).toContain(
      featureRow(
        "features-unused",
        PROTOCOL_FEATURES.filter((feature) => feature !== "scroll" && feature !== "upload"),
      ),
    );
    expect(otherHtml).not.toContain(session.sessionId);
  } finally {
    client.close();
    other.close();
  }
}, 20_000);

test("the about button opens the session page", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const about = document.querySelector("#about") as HTMLButtonElement | null;
      const session = document.querySelector("#session")?.textContent ?? "";
      return Boolean(about && !about.disabled && /^[0-9a-f]{8}$/.test(session));
    });
    const shortId = await page.locator("#session").innerText();
    await page.click("#more");
    await page.click("#about");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(4, 4, 1, 1).data;
      const url = document.querySelector("#url") as HTMLInputElement | null;
      const title = document.querySelector("#title")?.textContent;
      return Boolean(
        title === "PRP About" &&
          url?.value.endsWith("/about") &&
          pixel &&
          pixel[0] === 0x1a &&
          pixel[1] === 0x4a &&
          pixel[2] === 0x8a &&
          pixel[3] === 255,
      );
    });
    await page.fill("#query", shortId);
    await page.click("#find-next");
    await page.waitForFunction(() => document.querySelector("#find-count")?.textContent === "1/1");
    await page.fill("#query", PINNED_FLASHWRIGHT);
    await page.click("#find-next");
    await page.waitForFunction(() => document.querySelector("#find-count")?.textContent === "1/1");
    await page.fill("#query", "Not used");
    await page.click("#find-next");
    await page.waitForFunction(() => document.querySelector("#find-count")?.textContent === "1/1");

    const direct = await context.newPage();
    await direct.goto(`${server.origin}/about`);
    const layout = await direct.evaluate(() => {
      const bar = document.querySelector("#bar")?.getBoundingClientRect();
      const list = document.querySelector("#about")?.getBoundingClientRect();
      const protocol = document.querySelector("#protocol")?.getBoundingClientRect();
      const used = document.querySelector("#features-used")?.getBoundingClientRect();
      const unused = document.querySelector("#features-unused")?.getBoundingClientRect();
      const labels = [...document.querySelectorAll("#about dt")];
      const bunLabel = labels[0]?.getBoundingClientRect();
      const usedLabel = labels.find((label) => label.textContent === "Used")?.getBoundingClientRect();
      const style = getComputedStyle(document.querySelector("#about")!);
      return {
        tag: document.querySelector("#about")?.tagName,
        tables: document.querySelectorAll("table").length,
        rows: labels.length,
        listBelowBar: Boolean(bar && list && list.top >= bar.bottom - 1),
        usedInside: Boolean(list && used && unused && used.top >= (protocol?.bottom ?? 0) - 1 && unused.bottom <= list.bottom + 1),
        labelAligned: Boolean(bunLabel && usedLabel && Math.abs(usedLabel.left - bunLabel.left) < 1),
        valueAligned: Boolean(protocol && used && Math.abs(used.left - protocol.left) < 1),
        border: style.borderTopWidth,
        bun: document.querySelector("#bun")?.textContent,
        flashwright: document.querySelector("#flashwright")?.textContent,
        protocol: document.querySelector("#protocol")?.textContent,
        session: document.querySelector("#session")?.textContent,
        used: document.querySelector("#features-used")?.textContent,
        unused: document.querySelector("#features-unused")?.textContent,
        userAgent: document.querySelector("#user-agent")?.textContent ?? "",
      };
    });
    expect(layout.tag).toBe("DL");
    expect(layout.tables).toBe(0);
    expect(layout.rows).toBe(7);
    expect(layout.listBelowBar).toBe(true);
    expect(layout.usedInside).toBe(true);
    expect(layout.labelAligned).toBe(true);
    expect(layout.valueAligned).toBe(true);
    expect(layout.border).toBe("1px");
    expect(layout.bun).toBe(PINNED_BUN);
    expect(layout.flashwright).toBe(PINNED_FLASHWRIGHT);
    expect(layout.protocol).toBe(String(PROTOCOL_VERSION));
    expect(layout.session).toBe("none");
    expect(layout.used).toBe("none");
    expect(layout.unused).toBe(PROTOCOL_FEATURES.join(" "));
    expect(layout.userAgent).toContain(`Chrome/${PINNED_CHROMIUM}`);
    expect(layout.userAgent).not.toContain("HeadlessChrome");
  } finally {
    await browser.close();
  }
}, 40_000);
