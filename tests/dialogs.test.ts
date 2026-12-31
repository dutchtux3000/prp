import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
import { startServer, type RunningServer } from "../src/server/serve";
import { PrpClient } from "./socket";

let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ port: 0, hostname: "127.0.0.1", loadDelayMs: 0 });
});

afterAll(async () => {
  await server.stop();
});

async function connect(resume = false, sessionId = "") {
  const client = new PrpClient(server.origin.replace("http", "ws") + "/prp");
  await client.open();
  client.send("HELLO 1 320 240 1" + (sessionId ? " " + sessionId : ""));
  if (resume) client.send("FEATURES resume");
  client.send("FORMATS png");
  client.send("READY");
  const messages = () => client.events.flatMap((event) => (event.type === "message" ? [event.message] : []));
  await client.waitFor(() => messages().some((m) => m.kind === "status" && !m.loading));
  return { client, messages };
}

test("base dialogs unblock navigation and reject stale replies", async () => {
  const { client, messages } = await connect();
  try {
    client.send("NAV 0 /tests/dialogs?open=confirm&open=prompt");
    await client.waitFor(() => messages().some((m) => m.kind === "dialog"));
    expect(messages().find((m) => m.kind === "dialog")).toEqual({
      kind: "dialog",
      pageId: 0,
      dialogId: 1,
      dialogType: "confirm",
      origin: server.origin,
      message: "Continue?",
    });
    client.send("DIALOGREPLY 0 1 ok");
    await client.waitFor(() => messages().some((m) => m.kind === "dialogdefault" && m.value === "Ada Lovelace"));
    client.send("DIALOGREPLY 0 1 cancel");
    await client.waitFor(() => messages().some((m) => m.kind === "error" && m.text === "unknown dialog"));
    client.send("DIALOGREPLY 0 2 ok");
    await client.waitFor(() => messages().some((m) => m.kind === "title" && m.text === 'prompt ""'));
  } finally {
    client.close();
  }
}, 20_000);

test("STOP withdraws a dialog during load", async () => {
  const { client, messages } = await connect();
  try {
    client.send("NAV 0 /tests/dialogs?open=confirm");
    await client.waitFor(() => messages().some((m) => m.kind === "dialog"));
    const mark = client.events.length;
    client.send("STOP 0");
    await client.waitFor(() =>
      client.events.slice(mark).some((e) => e.type === "message" && e.message.kind === "status" && !e.message.loading),
    );
    expect(messages().some((m) => m.kind === "dialogend" && m.dialogId === 1)).toBe(true);
    expect(messages().some((m) => m.kind === "error")).toBe(false);
  } finally {
    client.close();
  }
}, 20_000);

test("an idle dialog updates the picture with updates off", async () => {
  const { client, messages } = await connect();
  try {
    client.send("NAV 0 /tests/dialogs?later=confirm");
    await client.waitFor(() => messages().some((m) => m.kind === "dialog"));
    client.send("DIALOGREPLY 0 1 ok");
    await client.waitFor(() => messages().some((m) => m.kind === "title" && m.text === "confirm true"));
  } finally {
    client.close();
  }
}, 20_000);

for (const level of [1, 2]) {
  test(
    "web client answers JavaScript dialogs at Level " + level,
    async () => {
      const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
      try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
        page.setDefaultTimeout(5000);
        await page.goto(server.origin);
        const ready = () => page.waitForFunction(() => document.querySelector("#status")?.textContent === "ready");
        await ready();
        if (level === 1) {
          await page.click("#settings-open");
          await page.selectOption("#level", "1");
          await page.click("#settings-apply");
          await ready();
        }
        await page.fill("#url", "/tests/dialogs?open=alert&open=confirm&open=prompt");
        await page.click("#go");
        await page.waitForSelector("#site-dialog[open]");
        expect(await page.textContent("#site-message")).toBe("Hello\nfrom PRP");
        expect(await page.isHidden("#site-cancel")).toBe(true);
        await page.keyboard.press("Enter");
        await page.click("#site-cancel");
        await page.waitForSelector("#site-value");
        expect(await page.inputValue("#site-value")).toBe("Ada Lovelace");
        await page.fill("#site-value", "Jane Doe");
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => document.querySelector("#title")?.textContent === 'prompt "Jane Doe"');
        await ready();
        await page.fill("#url", "/tests/dialogs?open=prompt");
        await page.click("#go");
        await page.waitForSelector("#site-value");
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.querySelector("#title")?.textContent === "prompt null");
      } finally {
        await browser.close();
      }
    },
    20_000,
  );
}

test("disconnect dismisses the prompt before resume", async () => {
  const { client, messages } = await connect(true);
  const session = messages().find((m) => m.kind === "session");
  try {
    client.send("NAV 0 /tests/dialogs?open=prompt");
    await client.waitFor(() => messages().some((m) => m.kind === "dialogdefault"));
  } finally {
    client.close();
  }
  if (!session) throw new Error("missing session");
  await client.waitFor(() => client.closed !== null);
  const resumed = await connect(true, session.sessionId);
  try {
    expect(resumed.messages().some((m) => m.kind === "title" && m.text === "prompt null")).toBe(true);
    resumed.client.send("CLICK 0 20 18");
    await resumed.client.waitFor(() => resumed.messages().some((m) => m.kind === "dialog" && m.dialogType === "alert"));
    resumed.client.send("DIALOGREPLY 0 1 ok");
    await resumed.client.waitFor(() =>
      resumed.messages().some((m) => m.kind === "title" && m.text === 'alert "acknowledged"'),
    );
  } finally {
    resumed.client.close();
  }
}, 20_000);

test("the navigation timer pauses until a confirmation is answered", async () => {
  const { client, messages } = await connect();
  try {
    client.send("NAV 0 /tests/dialogs?open=confirm");
    await client.waitFor(() => messages().some((m) => m.kind === "dialog"));
    await Bun.sleep(16_000);
    client.send("DIALOGREPLY 0 1 cancel");
    await client.waitFor(() => messages().some((m) => m.kind === "title" && m.text === "confirm false"));
    expect(messages().some((m) => m.kind === "error")).toBe(false);
  } finally {
    client.close();
  }
}, 40_000);
