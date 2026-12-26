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

async function openedClient(): Promise<PrpClient> {
  const client = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  await client.open();
  return client;
}

async function handshake(client: PrpClient, features = "scroll multipage newpage", policy?: string): Promise<void> {
  client.send("HELLO 1 320 240 1");
  client.send(`FEATURES ${features}`);
  client.send("FORMATS png");
  client.send("PREFER format png");
  client.send("PREFER updates off");
  if (policy) client.send(`PREFER newpage ${policy}`);
  client.send("READY");
  await client.waitFor(() => client.events.some((event) => event.type === "message" && event.message.kind === "page"));
}

function messages(events: InboundEvent[]) {
  return events.flatMap((event) => (event.type === "message" ? [event.message] : []));
}

function pageFrames(events: InboundEvent[], pageId: number) {
  return events.filter((event) => event.type === "frame" && event.pageId === pageId);
}

function latestAreas(events: InboundEvent[], pageId: number) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "map" && event.pageId === pageId) return event.areas;
  }
  return [];
}

async function clickArea(client: PrpClient, pageId: number, suffix: string): Promise<void> {
  await client.waitFor(() =>
    latestAreas(client.events, pageId).some((area) => area.href?.endsWith(suffix) || area.type === suffix),
  );
  const area = latestAreas(client.events, pageId).find((item) =>
    suffix.startsWith("/") ? item.href?.endsWith(suffix) : item.type === suffix,
  );
  if (!area) throw new Error(`missing area ${suffix}`);
  const x = area.x + Math.floor(area.w / 2);
  const y = area.y + Math.floor(area.h / 2);
  client.send(`MOUSE ${pageId} ${x} ${y}`);
  client.send(`CLICK ${pageId} ${x} ${y} 1`);
}

test("opens, paints, resizes, and closes a second page", async () => {
  const client = await openedClient();
  try {
    await handshake(client, "scroll multipage newpage", "allow");
    expect(messages(client.events).find((message) => message.kind === "features")).toEqual({
      kind: "features",
      features: ["scroll", "multipage", "newpage"],
    });
    await client.waitFor(() => pageFrames(client.events, 0).length > 0);
    const firstFrames = pageFrames(client.events, 0).length;
    client.send("NEWPAGE");
    await client.waitFor(() =>
      messages(client.events).some((message) => message.kind === "page" && message.pageId === 1),
    );
    await client.waitFor(() => pageFrames(client.events, 1).length > 0);
    client.send("NAV 1 /tests/fixture");
    await client.waitFor(() => {
      const frame = pageFrames(client.events, 1).at(-1);
      return (
        frame?.type === "frame" &&
        rgba(decodePng(frame.bytes), 40, 40)[0] === 255 &&
        rgba(decodePng(frame.bytes), 40, 40)[1] === 0
      );
    });
    const blank = pageFrames(client.events, 0).at(-1);
    if (blank?.type !== "frame") throw new Error("missing first page frame");
    expect(rgba(decodePng(blank.bytes), 40, 40)).not.toEqual([255, 0, 0, 255]);
    expect(pageFrames(client.events, 0).length).toBe(firstFrames);

    client.send("VIEW 1 320 240 2");
    await client.waitFor(() => {
      const frame = pageFrames(client.events, 1).at(-1);
      if (frame?.type !== "frame" || frame.width !== 320 || frame.height !== 240) return false;
      const image = decodePng(frame.bytes);
      const grown = rgba(image, 100, 40);
      const moved = rgba(image, 280, 40);
      return (
        grown[0] === 255 && grown[1] === 0 && grown[2] === 0 && moved[0] === 255 && moved[1] === 255 && moved[2] === 255
      );
    });

    client.send("VIEW 1 200 100");
    await client.waitFor(() => {
      const frame = pageFrames(client.events, 1).at(-1);
      return frame?.type === "frame" && frame.width === 200 && frame.height === 100;
    });

    const listed = client.events.length;
    client.send("LIST");
    await client.waitFor(() => {
      const batch = messages(client.events.slice(listed));
      const header = batch.find((message) => message.kind === "pages");
      return header?.kind === "pages" && batch.filter((message) => message.kind === "page").length >= header.count;
    });
    const batch = messages(client.events.slice(listed));
    expect(batch.find((message) => message.kind === "pages")).toEqual({ kind: "pages", count: 2 });
    expect(
      batch
        .filter((message) => message.kind === "page")
        .map((message) => (message.kind === "page" ? message.pageId : -1)),
    ).toEqual([0, 1]);

    client.send("CLOSE 1");
    await client.waitFor(() =>
      messages(client.events.slice(listed)).some((message) => message.kind === "pages" && message.count === 1),
    );
    client.send("NAV 1 /tests/fixture");
    await client.waitFor(() =>
      messages(client.events).some((message) => message.kind === "error" && message.text === "unknown page"),
    );
    client.send("CLOSE 0");
    await client.waitFor(() =>
      messages(client.events).some(
        (message) => message.kind === "error" && message.text === "cannot close the last page",
      ),
    );

    const scaled = pageFrames(client.events, 0).length;
    client.send("VIEW 0 320 240 2");
    await client.waitFor(() => pageFrames(client.events, 0).length > scaled);
    const zoomed = pageFrames(client.events, 0).at(-1);
    if (zoomed?.type !== "frame") throw new Error("missing scaled frame");
    expect(zoomed.width).toBe(320);
    expect(zoomed.height).toBe(240);
  } finally {
    client.close();
  }
}, 20_000);

test("rejects page commands until multipage is negotiated", async () => {
  const client = await openedClient();
  try {
    await handshake(client, "scroll");
    expect(messages(client.events).find((message) => message.kind === "features")).toEqual({
      kind: "features",
      features: ["scroll"],
    });
    client.send("NEWPAGE");
    client.send("CLOSE 0");
    await client.waitFor(() => messages(client.events).filter((message) => message.kind === "error").length >= 2);
    const errors = messages(client.events).filter((message) => message.kind === "error");
    expect(errors.map((message) => (message.kind === "error" ? message.text : ""))).toEqual([
      "multipage is not negotiated",
      "multipage is not negotiated",
    ]);
    const listed = client.events.length;
    client.send("LIST");
    await client.waitFor(() => messages(client.events.slice(listed)).some((message) => message.kind === "pages"));
    expect(messages(client.events.slice(listed)).find((message) => message.kind === "pages")).toEqual({
      kind: "pages",
      count: 1,
    });
  } finally {
    client.close();
  }
}, 20_000);

test("blocks new pages and browser popups when asked", async () => {
  const client = await openedClient();
  try {
    await handshake(client, "scroll multipage newpage", "block");
    client.send("NAV 0 /tests/popup");
    await clickArea(client, 0, "/tests/popup-child");
    const frames = pageFrames(client.events, 0).length;
    await client.waitFor(() => pageFrames(client.events, 0).length > frames);
    const listed = client.events.length;
    client.send("LIST");
    await client.waitFor(() => messages(client.events.slice(listed)).some((message) => message.kind === "pages"));
    expect(messages(client.events.slice(listed)).find((message) => message.kind === "pages")).toEqual({
      kind: "pages",
      count: 1,
    });
    client.send("NEWPAGE");
    const again = client.events.length;
    client.send("LIST");
    await client.waitFor(() => messages(client.events.slice(again)).some((message) => message.kind === "pages"));
    expect(messages(client.events.slice(again)).find((message) => message.kind === "pages")).toEqual({
      kind: "pages",
      count: 1,
    });
  } finally {
    client.close();
  }
}, 20_000);

test("follows a popup in the opener when newpage is samepage", async () => {
  const client = await openedClient();
  try {
    await handshake(client, "scroll multipage newpage", "samepage");
    client.send("NEWPAGE");
    const afterNew = client.events.length;
    client.send("LIST");
    await client.waitFor(() => messages(client.events.slice(afterNew)).some((message) => message.kind === "pages"));
    expect(messages(client.events.slice(afterNew)).find((message) => message.kind === "pages")).toEqual({
      kind: "pages",
      count: 1,
    });
    client.send("NAV 0 /tests/popup");
    await clickArea(client, 0, "/tests/popup-child");
    await client.waitFor(() =>
      messages(client.events).some(
        (message) =>
          message.kind === "status" &&
          message.pageId === 0 &&
          message.loading === 0 &&
          message.url.endsWith("/tests/popup-child"),
      ),
    );
    const listed = client.events.length;
    client.send("LIST");
    await client.waitFor(() => messages(client.events.slice(listed)).some((message) => message.kind === "pages"));
    expect(messages(client.events.slice(listed)).find((message) => message.kind === "pages")).toEqual({
      kind: "pages",
      count: 1,
    });
  } finally {
    client.close();
  }
}, 20_000);

test("opens an explicit page without newpage and drops browser popups", async () => {
  const client = await openedClient();
  try {
    await handshake(client, "scroll multipage");
    expect(messages(client.events).find((message) => message.kind === "features")).toEqual({
      kind: "features",
      features: ["scroll", "multipage"],
    });
    client.send("NAV 0 /tests/popup");
    await clickArea(client, 0, "/tests/popup-child");
    const frames = pageFrames(client.events, 0).length;
    await client.waitFor(() => pageFrames(client.events, 0).length > frames);
    const listed = client.events.length;
    client.send("LIST");
    await client.waitFor(() => messages(client.events.slice(listed)).some((message) => message.kind === "pages"));
    expect(messages(client.events.slice(listed)).find((message) => message.kind === "pages")).toEqual({
      kind: "pages",
      count: 1,
    });
    client.send("NEWPAGE");
    await client.waitFor(() =>
      messages(client.events).some((message) => message.kind === "page" && message.pageId === 1),
    );
  } finally {
    client.close();
  }
}, 20_000);

test("adopts a browser popup and reports its close", async () => {
  const client = await openedClient();
  try {
    await handshake(client, "scroll multipage newpage", "allow");
    client.send("NAV 0 /tests/popup");
    await clickArea(client, 0, "/tests/popup-child");
    await client.waitFor(() =>
      messages(client.events).some(
        (message) => message.kind === "page" && message.pageId === 1 && message.url.endsWith("/tests/popup-child"),
      ),
    );
    await clickArea(client, 1, "button");
    await client.waitFor(() =>
      messages(client.events).some((message) => message.kind === "pages" && message.count === 1),
    );
    const pages = messages(client.events)
      .filter((message) => message.kind === "pages")
      .at(-1);
    expect(pages).toEqual({ kind: "pages", count: 1 });
  } finally {
    client.close();
  }
}, 20_000);

test("switches and closes tabs in the web client", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const button = document.querySelector("#new-page") as HTMLButtonElement | null;
      return Boolean(button && !button.disabled && document.querySelector("[data-page='0']"));
    });
    await page.click("#new-page");
    await page.waitForFunction(() => document.querySelector("[data-page='1'][aria-selected='true']") !== null);
    await page.fill("#url", "/tests/fixture");
    await page.click("#go");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      return pixel?.[0] === 255 && pixel?.[1] === 0 && pixel?.[2] === 0;
    });
    await page.click("[data-page='0']");
    await page.waitForFunction(() => {
      const selected = document.querySelector("[data-page='0'][aria-selected='true']");
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      return Boolean(selected) && pixel?.[0] === 255 && pixel?.[1] === 255 && pixel?.[2] === 255;
    });
    await page.click("[data-close='1']");
    await page.waitForFunction(() => document.querySelectorAll("[data-page]").length === 1);
  } finally {
    await browser.close();
  }
}, 20_000);

test("blocks a popup from the settings dialog", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const apply = document.querySelector("#settings-apply") as HTMLButtonElement | null;
      return Boolean(apply && !apply.disabled);
    });
    await page.click("#settings-open");
    await page.selectOption("#newpage", "block");
    await page.click("#settings-apply");
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(go && !go.disabled && document.querySelector("#status")?.textContent === "ready");
    });
    await page.fill("#url", "/tests/popup");
    await page.click("#go");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(40, 30, 1, 1).data;
      return Boolean(pixel && pixel[0] > 180 && pixel[0] < 240 && pixel[1] > 180 && pixel[1] < 240);
    });
    const box = await page.locator("#screen").boundingBox();
    if (!box) throw new Error("canvas has no box");
    await page.mouse.click(box.x + (80 / 1024) * box.width, box.y + (34 / 768) * box.height);
    const started = Date.now();
    while (Date.now() - started < 1000) {
      const count = await page.locator("[data-page]").count();
      if (count !== 1) throw new Error(`popup opened a page, count ${count}`);
      await page.waitForTimeout(100);
    }
  } finally {
    await browser.close();
  }
}, 20_000);

test("validates pipelined page commands in wire order", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    client.send("NEWPAGE");
    client.send("NAV 1 /tests/search");
    client.send("CLOSE 0");
    client.send("CLOSE 1");
    client.send("REFRESH 0");
    client.send("LIST");
    await client.waitFor(() => messages(client.events).filter((m) => m.kind === "pages").length === 2);
    const replies = messages(client.events);
    expect(
      replies.some((m) => m.kind === "status" && m.pageId === 1 && !m.loading && m.url.endsWith("/tests/search")),
    ).toBe(true);
    expect(replies.flatMap((m) => (m.kind === "error" ? [m.text] : []))).toEqual([
      "cannot close the last page",
      "unknown page",
    ]);
  } finally {
    client.close();
  }
}, 20_000);

test("samepage follows browser links without requiring multipage", async () => {
  const client = await openedClient();
  try {
    await handshake(client, "scroll newpage", "samepage");
    client.send("NAV 0 /tests/popup");
    await clickArea(client, 0, "/tests/popup-child");
    await client.waitFor(() =>
      messages(client.events).some((m) => m.kind === "status" && !m.loading && m.url.endsWith("/tests/popup-child")),
    );
    expect(messages(client.events).filter((m) => m.kind === "page")).toHaveLength(1);
  } finally {
    client.close();
  }
}, 20_000);

test("samepage uses the actual opener even at the eight-page limit", async () => {
  const first = await openedClient();
  try {
    await handshake(first, "scroll multipage newpage resume");
    for (let i = 1; i < 8; i++) first.send("NEWPAGE");
    await first.waitFor(() => messages(first.events).some((m) => m.kind === "status" && m.pageId === 7));
    const session = messages(first.events).find((m) => m.kind === "session");
    if (session?.kind !== "session") throw new Error("missing session");
    first.close();
    await first.waitFor(() => first.closed !== null);
    const client = await openedClient();
    try {
      client.send(`HELLO 1 320 240 1 ${session.sessionId}`);
      client.send("FEATURES scroll multipage newpage resume");
      client.send("PREFER newpage samepage");
      client.send("READY");
      client.send("NAV 7 /tests/popup");
      await clickArea(client, 7, "/tests/popup-child");
      await client.waitFor(() =>
        messages(client.events).some((m) => m.kind === "status" && !m.loading && m.url.endsWith("/tests/popup-child")),
      );
      expect(messages(client.events).filter((m) => m.kind === "page")).toHaveLength(8);
      expect(
        messages(client.events).find((m) => m.kind === "status" && m.url.endsWith("/tests/popup-child")),
      ).toMatchObject({ pageId: 7 });
    } finally {
      client.close();
    }
  } finally {
    first.close();
  }
}, 20_000);

for (const policy of ["allow", "block"]) {
  test(`newpage ${policy} without multipage cannot create pages`, async () => {
    const client = await openedClient();
    try {
      await handshake(client, "scroll newpage", policy);
      client.send("NAV 0 /tests/popup");
      await clickArea(client, 0, "/tests/popup-child");
      client.send("NEWPAGE");
      client.send("LIST");
      await client.waitFor(() => messages(client.events).some((m) => m.kind === "pages"));
      const replies = messages(client.events);
      expect(replies.filter((m) => m.kind === "error")).toMatchObject([{ text: "multipage is not negotiated" }]);
      expect(replies.find((m) => m.kind === "pages")).toEqual({ kind: "pages", count: 1 });
      expect(replies.some((m) => m.kind === "page" && m.pageId !== 0)).toBe(false);
    } finally {
      client.close();
    }
  }, 20_000);
}

test("live popup policy controls subsequent NEWPAGE commands", async () => {
  const client = await openedClient();
  await handshake(client);
  client.send("PREFER newpage block");
  client.send("PREFER newpage invalid");
  client.send("NEWPAGE");
  client.send("LIST");
  client.send("PREFER newpage allow");
  client.send("NEWPAGE");
  client.send("LIST");
  const lists = () => messages(client.events).filter((message) => message.kind === "pages");
  await client.waitFor(() => lists().length === 2);
  expect(lists().map((list) => list.count)).toEqual([1, 2]);
  client.close();
}, 20_000);
