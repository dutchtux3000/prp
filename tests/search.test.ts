import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
import { findRendered } from "../src/server/search";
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

async function openedClient(): Promise<PrpClient> {
  const client = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  await client.open();
  return client;
}

async function handshake(client: PrpClient, features = "scroll search"): Promise<void> {
  client.send("HELLO 1 320 240 1");
  client.send(`FEATURES ${features}`);
  client.send("FORMATS png");
  client.send("PREFER format png");
  client.send("PREFER updates off");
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

async function openSearch(client: PrpClient): Promise<void> {
  client.send(`NAV 0 ${server.origin}/tests/search`);
  await client.waitFor(() =>
    messages(client.events).some(
      (message) => message.kind === "status" && message.loading === 0 && message.url.includes("/tests/search"),
    ),
  );
}

async function paintedMatch(client: PrpClient, line: string) {
  const before = client.events.length;
  client.send(line);
  await client.waitFor(() => {
    const later = client.events.slice(before);
    return messages(later).some((message) => message.kind === "match") && later.some((event) => event.type === "frame");
  });
  const match = messages(client.events.slice(before)).find((message) => message.kind === "match");
  const frame = newestFrame(client.events.slice(before));
  if (!match || match.kind !== "match" || !frame) throw new Error(`missing search result for ${line}`);
  return { match, frame, image: decodePng(frame.bytes) };
}

async function noMatch(client: PrpClient, line: string): Promise<void> {
  const before = client.events.length;
  client.send(line);
  await client.waitFor(() => messages(client.events.slice(before)).some((message) => message.kind === "nomatch"));
}

test("rejects search until it is negotiated", async () => {
  const client = await openedClient();
  await handshake(client, "scroll");
  expect(messages(client.events).find((message) => message.kind === "features")).toEqual({
    kind: "features",
    features: ["scroll"],
  });
  client.send("SEARCH 0 alpha");
  await client.waitFor(() =>
    messages(client.events).some((message) => message.kind === "error" && message.text === "search is not negotiated"),
  );
  client.close();
}, 20_000);

test("finds text, wraps, and scrolls the match into view", async () => {
  const client = await openedClient();
  await handshake(client);
  expect(messages(client.events).find((message) => message.kind === "features")).toEqual({
    kind: "features",
    features: ["scroll", "search"],
  });
  await openSearch(client);

  await noMatch(client, "SEARCH 0");
  const first = await paintedMatch(client, "SEARCH 0 alpha");
  expect(first.match).toEqual({ kind: "match", pageId: 0, index: 1, total: 3 });
  expect(rgba(first.image, 100, 20)).toEqual([255, 0, 0, 255]);
  expect(rgba(first.image, 100, 230)).toEqual([255, 255, 255, 255]);

  const second = await paintedMatch(client, "NEXT 0");
  expect(second.match).toEqual({ kind: "match", pageId: 0, index: 2, total: 3 });

  const third = await paintedMatch(client, "NEXT 0");
  expect(third.match).toEqual({ kind: "match", pageId: 0, index: 3, total: 3 });
  expect(rgba(third.image, 100, 230)).toEqual([255, 0, 255, 255]);
  expect(rgba(third.image, 100, 20)).toEqual([255, 255, 255, 255]);

  const wrapped = await paintedMatch(client, "NEXT 0");
  expect(wrapped.match).toEqual({ kind: "match", pageId: 0, index: 1, total: 3 });
  expect(rgba(wrapped.image, 100, 20)).toEqual([255, 0, 0, 255]);

  const backward = await paintedMatch(client, "PREV 0");
  expect(backward.match).toEqual({ kind: "match", pageId: 0, index: 3, total: 3 });
  expect(rgba(backward.image, 100, 230)).toEqual([255, 0, 255, 255]);

  const insensitive = await paintedMatch(client, "SEARCH 0 ALPHA");
  expect(insensitive.match).toEqual({ kind: "match", pageId: 0, index: 1, total: 3 });
  const spaced = await paintedMatch(client, "SEARCH 0 beta gamma");
  expect(spaced.match).toEqual({ kind: "match", pageId: 0, index: 1, total: 1 });
  await noMatch(client, "SEARCH 0 beta  gamma");
  const field = await paintedMatch(client, "SEARCH 0 token");
  expect(field.match).toEqual({ kind: "match", pageId: 0, index: 1, total: 1 });

  const framesBeforeClear = client.events.filter((event) => event.type === "frame").length;
  client.send("CLEAR 0");
  await client.waitFor(() => client.events.filter((event) => event.type === "frame").length > framesBeforeClear);
  await noMatch(client, "NEXT 0");

  await paintedMatch(client, "SEARCH 0 alpha");
  client.send(`NAV 0 ${server.origin}/tests/fixture`);
  await client.waitFor(() =>
    messages(client.events).some(
      (message) => message.kind === "status" && message.loading === 0 && message.url.includes("/tests/fixture"),
    ),
  );
  await noMatch(client, "NEXT 0");

  const before = client.events.length;
  client.send("SEARCH 4 missing");
  await client.waitFor(() =>
    messages(client.events.slice(before)).some(
      (message) => message.kind === "error" && message.text === "unknown page",
    ),
  );
  client.close();
}, 20_000);

test("searches from the web client and shows the match count", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const query = document.querySelector("#query") as HTMLInputElement | null;
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(
        query && !query.disabled && go && !go.disabled && document.querySelector("#status")?.textContent === "ready",
      );
    });
    await page.fill("#url", "/tests/search");
    await page.click("#go");
    await page.waitForFunction(() => document.querySelector("#title")?.textContent === "PRP Search");
    await page.fill("#query", "alpha");
    await page.click("#find-next");
    await page.waitForFunction(() => document.querySelector("#find-count")?.textContent === "1/3");
    await page.click("#find-next");
    await page.waitForFunction(() => document.querySelector("#find-count")?.textContent === "2/3");
    await page.click("#find-next");
    await page.waitForFunction(() => {
      const count = document.querySelector("#find-count")?.textContent;
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(60, 520, 1, 1).data;
      return count === "3/3" && pixel?.[0] === 255 && pixel?.[1] === 0 && pixel?.[2] === 255;
    });
    await page.click("#find-prev");
    await page.waitForFunction(() => document.querySelector("#find-count")?.textContent === "2/3");
    await page.click("#find-clear");
    await page.waitForFunction(() => {
      const query = document.querySelector("#query") as HTMLInputElement | null;
      return query?.value === "" && document.querySelector("#find-count")?.textContent === "";
    });
    await page.click("#find-next");
    await page.waitForFunction(() => document.querySelector("#find-count")?.textContent === "no match");
  } finally {
    await browser.close();
  }
}, 20_000);

test("selects rendered phrases across inline nodes and reveals all wrapped lines", async () => {
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 240 } });
    await page.goto(server.origin + "/tests/search");
    const find = (query: string) => page.evaluate(findRendered, { query, index: 1 });
    const selection = () => page.evaluate(() => getSelection()?.toString());
    expect(await find("BETA gamma")).toEqual({ index: 1, total: 1 });
    expect(await selection()).toBe("beta gamma");
    expect(await find("gamma ")).toEqual({ index: 0, total: 0 });
    expect(await find("wrapped phrase")).toEqual({ index: 1, total: 1 });
    const bounds = await page.evaluate(() => getSelection()!.getRangeAt(0).getBoundingClientRect().toJSON());
    expect(bounds.height).toBeGreaterThan(24);
    expect(bounds.bottom).toBeLessThanOrEqual(240);
    expect(bounds.bottom).toBeGreaterThan(239);
    await page.goto(server.origin + "/tests/forms");
    await page.fill("#note", "good book");
    for (const query of ["example.com", "4", "ook"]) {
      expect(await find(query)).toEqual({ index: 1, total: 1 });
      expect(await selection()).toBe(query);
      await find("");
      expect(await selection()).toBe("");
    }
  } finally {
    await browser.close();
  }
}, 20_000);
