import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
import { BrowserPool, chromeUserAgent } from "../src/server/browser";
import { PINNED_CHROMIUM } from "../src/server/runtime";
import { resolveNavigation } from "../src/server/session";
import { startServer, type RunningServer } from "../src/server/serve";
import type { InboundEvent } from "../src/protocol/messages";
import { decodePng, rgba, type DecodedPng } from "./png";
import { PrpClient } from "./socket";

let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ port: 0, hostname: "127.0.0.1", loadDelayMs: 0 });
});

afterAll(async () => {
  await server.stop();
});

test("builds a Chrome user agent without the headless token", () => {
  const agent = chromeUserAgent("159.0.8154.6");
  expect(agent).toContain("Chrome/159.0.8154.6");
  expect(agent).not.toContain("Headless");
});

test("resolves navigation to any http origin", () => {
  const origin = "http://127.0.0.1:4173";
  expect(resolveNavigation("https://www.google.com", origin)).toBe("https://www.google.com/");
  expect(resolveNavigation("https://example.com/docs", origin)).toBe("https://example.com/docs");
  expect(resolveNavigation("/tests", origin)).toBe(`${origin}/tests`);
  expect(resolveNavigation("about:blank", origin)).toBe("about:blank");
  expect(resolveNavigation("file:///etc/passwd", origin)).toBeNull();
  expect(resolveNavigation("javascript:alert(1)", origin)).toBeNull();
  expect(resolveNavigation("https://user:pass@example.com", origin)).toBeNull();
});

async function openedClient(): Promise<PrpClient> {
  const client = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  await client.open();
  return client;
}

async function handshake(client: PrpClient, hello = "HELLO 1 320 240 1"): Promise<void> {
  client.send(hello);
  client.send("FEATURES scroll multipage");
  client.send("FORMATS png");
  client.send("PREFER format png");
  client.send("PREFER updates off");
  client.send("READY");
  await client.waitFor(() => client.events.some((event) => event.type === "message" && event.message.kind === "page"));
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

function fixtureFrame(events: InboundEvent[]): Extract<InboundEvent, { type: "frame" }> | undefined {
  let statusAt = -1;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (
      event?.type === "message" &&
      event.message.kind === "status" &&
      event.message.loading === 0 &&
      event.message.url.includes("/tests/fixture")
    ) {
      statusAt = index;
      break;
    }
  }
  if (statusAt < 0) return undefined;
  for (let index = statusAt; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "frame") return event;
  }
  return undefined;
}

async function openFixture(client: PrpClient): Promise<DecodedPng> {
  client.send(`NAV 0 ${server.origin}/tests/fixture`);
  await client.waitFor(() => fixtureFrame(client.events) !== undefined);
  const frame = fixtureFrame(client.events);
  if (!frame) throw new Error("missing fixture frame");
  return decodePng(frame.bytes);
}

test("serves the shell, fixture, and health", async () => {
  const health = await fetch(`${server.origin}/healthz`);
  expect(await health.json()).toEqual({ ok: true });
  const page = await fetch(`${server.origin}/`);
  expect(await page.text()).toContain('<canvas id="screen"');
  const script = await fetch(`${server.origin}/assets/client.js`);
  expect(script.headers.get("content-type")).toContain("javascript");
  const source = await script.text();
  expect(source).toContain("scroll multipage newpage search updates partial upload auth resume");
  expect(source).toContain("FEATURES ");
  const fixture = await fetch(`${server.origin}/tests/fixture`);
  expect(await fixture.text()).toContain("PRP Fixture");
  const testsPage = await fetch(`${server.origin}/tests`);
  const testsHtml = await testsPage.text();
  expect(testsHtml).toContain("PRP Tests");
  expect(testsHtml).toContain('href="/tests/fixture"');
  expect(testsHtml).toContain('href="/tests/auth"');
  expect(testsHtml).toContain('href="/tests/forms"');
  expect(testsHtml).toContain('href="/tests/pointer"');
  expect(testsHtml).toContain('href="/tests/drag"');
  expect(testsHtml).toContain('href="/tests/scroll"');
  expect(testsHtml).toContain('href="/tests/pickers"');
  expect(testsHtml).toContain('href="/tests/article"');
  const article = await fetch(`${server.origin}/tests/article`);
  const articleHtml = await article.text();
  expect(articleHtml).toContain("Graywater Canal");
  expect(articleHtml).toContain('src="/tests/article/canal.jpg"');
  const picture = await fetch(`${server.origin}/tests/article/canal.jpg`);
  expect(picture.headers.get("content-type")).toContain("image/jpeg");
  const bytes = new Uint8Array(await picture.arrayBuffer());
  expect(bytes[0]).toBe(0xff);
  expect(bytes[1]).toBe(0xd8);
});

test("rejects an unsupported version and a format offer with nothing in common", async () => {
  const version = await openedClient();
  version.send("HELLO 2 320 240");
  version.send("READY");
  await version.waitFor(
    () =>
      version.closed !== null ||
      messages(version.events).some((message) => message.kind === "error" && message.text === "unsupported version"),
  );
  expect(messages(version.events).some((message) => message.kind === "error")).toBe(true);
  await version.waitFor(() => version.closed !== null);

  const format = await openedClient();
  format.send("HELLO 1 320 240");
  format.send("FORMATS ab8");
  format.send("READY");
  await format.waitFor(() =>
    messages(format.events).some((message) => message.kind === "error" && message.text === "no common image format"),
  );
  format.close();
});

test("reports a normal Chrome user agent to the page", async () => {
  const client = await openedClient();
  await handshake(client);
  client.send(`NAV 0 ${server.origin}/tests/ua`);
  await client.waitFor(() =>
    messages(client.events).some((message) => message.kind === "title" && message.text.includes("Chrome/")),
  );
  const title = messages(client.events).find((message) => message.kind === "title" && message.text.includes("Chrome/"));
  if (title?.kind !== "title") throw new Error("missing title");
  expect(title.text).toContain(`Chrome/${PINNED_CHROMIUM}`);
  expect(title.text).not.toContain("HeadlessChrome");
  expect(title.text).toContain("Google Chrome");
  expect(title.text).toContain("webdriver=false");
  client.close();
});

test("renders the fixture, scrolls the marker into view, and accepts input", async () => {
  const client = await openedClient();
  await handshake(client);
  const negotiated = messages(client.events);
  expect(negotiated.find((message) => message.kind === "features")).toEqual({
    kind: "features",
    features: ["scroll", "multipage"],
  });
  expect(negotiated.find((message) => message.kind === "formats")).toEqual({
    kind: "formats",
    formats: ["png"],
  });

  const image = await openFixture(client);
  expect(image.width).toBe(320);
  expect(image.height).toBe(240);
  expect(rgba(image, 40, 40)).toEqual([255, 0, 0, 255]);
  expect(rgba(image, 280, 40)).toEqual([0, 255, 0, 255]);
  expect(rgba(image, 40, 200)).toEqual([0, 0, 255, 255]);
  expect(rgba(image, 280, 200)).toEqual([255, 255, 0, 255]);
  expect(rgba(image, 20, 180)).toEqual([0, 0, 255, 255]);
  expect(messages(client.events).some((message) => message.kind === "title" && message.text === "PRP Fixture")).toBe(
    true,
  );
  expect(messages(client.events).some((message) => message.kind === "history" && message.canBack === 1)).toBe(true);
  const areas = [...client.events].reverse().find((event) => event.type === "map");
  expect(areas?.type).toBe("map");
  if (areas?.type !== "map") throw new Error("missing map");
  const button = areas.areas.find((area) => area.type === "button");
  const field = areas.areas.find((area) => area.type === "text");
  expect(button && button.x <= 160 && 160 < button.x + button.w && button.y <= 102 && 102 < button.y + button.h).toBe(
    true,
  );
  expect(field && field.x <= 160 && 160 < field.x + field.w && field.y <= 132 && 132 < field.y + field.h).toBe(true);

  const framesBeforeClick = client.events.filter((event) => event.type === "frame").length;
  client.send("CLICK 0 160 102 1");
  await client.waitFor(() => client.events.filter((event) => event.type === "frame").length > framesBeforeClick);
  const painted = newestFrame(client.events);
  if (!painted) throw new Error("missing painted frame");
  expect(rgba(decodePng(painted.bytes), 280, 200)).toEqual([255, 136, 0, 255]);

  client.send("CLICK 0 160 132 1");
  await client.waitFor(() => {
    const focus = [...client.events]
      .reverse()
      .find((event) => event.type === "message" && event.message.kind === "focus");
    return focus?.type === "message" && focus.message.kind === "focus" && focus.message.areaId !== "none";
  });
  const framesBeforeType = client.events.filter((event) => event.type === "frame").length;
  client.send("TYPE 0 ab");
  await client.waitFor(() => client.events.filter((event) => event.type === "frame").length > framesBeforeType);
  const typed = newestFrame(client.events);
  if (!typed) throw new Error("missing typed frame");
  expect(rgba(decodePng(typed.bytes), 280, 40)).toEqual([0, 0, 0, 255]);

  const framesBeforeScroll = client.events.filter((event) => event.type === "frame").length;
  client.send("SCROLL 0 0 80 -1 -1");
  await client.waitFor(() => client.events.filter((event) => event.type === "frame").length > framesBeforeScroll);
  const scrolled = newestFrame(client.events);
  if (!scrolled) throw new Error("missing scrolled frame");
  const scrolledImage = decodePng(scrolled.bytes);
  expect(rgba(scrolledImage, 20, 180)).toEqual([255, 0, 255, 255]);
  expect(rgba(scrolledImage, 20, 170)).not.toEqual([255, 0, 255, 255]);

  const listed = client.events.length;
  client.send("LIST");
  await client.waitFor(() => messages(client.events.slice(listed)).some((message) => message.kind === "pages"));
  expect(messages(client.events.slice(listed)).find((message) => message.kind === "pages")).toEqual({
    kind: "pages",
    count: 1,
  });

  client.send("FOO extra");
  client.send("PING");
  await client.waitFor(() => messages(client.events).some((message) => message.kind === "pong"));
  client.send("TEST png");
  await client.waitFor(() => client.events.some((event) => event.type === "test"));
  const framesBeforeView = client.events.filter((event) => event.type === "frame").length;
  client.send("VIEW 0 400 200");
  await client.waitFor(() => client.events.filter((event) => event.type === "frame").length > framesBeforeView);
  const resized = newestFrame(client.events);
  if (!resized) throw new Error("missing resized frame");
  expect(resized.width).toBe(400);
  expect(resized.height).toBe(200);

  client.send("NAV 0 file:///etc/passwd");
  await client.waitFor(() =>
    messages(client.events).some(
      (message) => message.kind === "error" && message.text === "navigation url is not allowed",
    ),
  );
  client.send("QUIT");
  await client.waitFor(() => client.closed !== null);
}, 40_000);

function zoomedFixture(events: InboundEvent[]): boolean {
  const frame = newestFrame(events);
  if (frame?.type !== "frame" || frame.width !== 320 || frame.height !== 240) return false;
  const image = decodePng(frame.bytes);
  const grown = rgba(image, 100, 40);
  const moved = rgba(image, 280, 40);
  return (
    grown[0] === 255 && grown[1] === 0 && grown[2] === 0 && moved[0] === 255 && moved[1] === 255 && moved[2] === 255
  );
}

test("zooms the fixture inside the same viewport and keeps that zoom after reload", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    await openFixture(client);
    client.send("VIEW 0 320 240 2");
    await client.waitFor(() => zoomedFixture(client.events));
    const framesBeforeReload = client.events.filter((event) => event.type === "frame").length;
    client.send("RELOAD 0");
    await client.waitFor(
      () =>
        client.events.filter((event) => event.type === "frame").length > framesBeforeReload &&
        zoomedFixture(client.events),
    );
  } finally {
    client.close();
  }
}, 20_000);

test("reloads the current document and restores the fixture", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    await openFixture(client);
    const framesBeforeClick = client.events.filter((event) => event.type === "frame").length;
    client.send("CLICK 0 160 102 1");
    await client.waitFor(() => client.events.filter((event) => event.type === "frame").length > framesBeforeClick);
    const painted = newestFrame(client.events);
    if (!painted) throw new Error("missing painted frame");
    expect(rgba(decodePng(painted.bytes), 280, 200)).toEqual([255, 136, 0, 255]);
    const framesBeforeReload = client.events.filter((event) => event.type === "frame").length;
    client.send("RELOAD 0");
    await client.waitFor(() => client.events.filter((event) => event.type === "frame").length > framesBeforeReload);
    const restored = newestFrame(client.events);
    if (!restored) throw new Error("missing reloaded frame");
    expect(rgba(decodePng(restored.bytes), 280, 200)).toEqual([255, 255, 0, 255]);
    expect(rgba(decodePng(restored.bytes), 40, 40)).toEqual([255, 0, 0, 255]);
    client.send("RELOAD 4");
    await client.waitFor(() =>
      messages(client.events).some((message) => message.kind === "error" && message.text === "unknown page"),
    );
  } finally {
    client.close();
  }
}, 20_000);

test("keeps sessions isolated", async () => {
  const first = await openedClient();
  const second = await openedClient();
  await handshake(first);
  await handshake(second);
  const image = await openFixture(first);
  expect(rgba(image, 40, 40)).toEqual([255, 0, 0, 255]);
  await second.waitFor(() => second.events.some((event) => event.type === "frame"));
  const blank = [...second.events].reverse().find((event) => event.type === "frame");
  if (blank?.type !== "frame") throw new Error("missing blank frame");
  expect(rgba(decodePng(blank.bytes), 40, 40)).not.toEqual([255, 0, 0, 255]);
  first.close();
  second.close();
});

test("draws the fixture into the displayed canvas and maps scaled input", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const session = document.querySelector("#session");
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(session?.textContent && go && !go.disabled);
    });
    await page.fill("#url", "/tests/fixture");
    await page.click("#go");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      if (!canvas || canvas.width !== 1024 || canvas.height !== 768) return false;
      const pixel = canvas.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      return pixel?.[0] === 255 && pixel?.[1] === 0 && pixel?.[2] === 0 && pixel?.[3] === 255;
    });
    const samples = await page.evaluate(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement;
      const rect = canvas.getBoundingClientRect();
      const context = canvas.getContext("2d");
      if (!context) throw new Error("missing canvas context");
      const sample = (x: number, y: number) => {
        const pixel = context.getImageData(x, y, 1, 1).data;
        return [pixel[0], pixel[1], pixel[2], pixel[3]];
      };
      return {
        title: document.querySelector("#title")?.textContent ?? "",
        backDisabled: (document.querySelector("#back") as HTMLButtonElement).disabled,
        backing: [canvas.width, canvas.height],
        display: [rect.width, rect.height],
        red: sample(40, 40),
        green: sample(280, 40),
        blue: sample(40, 200),
        yellow: sample(280, 200),
        below: sample(20, 180),
      };
    });
    expect(samples.title).toBe("PRP Fixture");
    expect(samples.backDisabled).toBe(false);
    expect(samples.backing).toEqual([1024, 768]);
    expect(samples.display).toEqual([1024, 768]);
    expect(samples.red).toEqual([255, 0, 0, 255]);
    expect(samples.green).toEqual([0, 255, 0, 255]);
    expect(samples.blue).toEqual([0, 0, 255, 255]);
    expect(samples.yellow).toEqual([255, 255, 0, 255]);
    expect(samples.below).toEqual([0, 0, 255, 255]);

    const box = await page.locator("#screen").boundingBox();
    if (!box) throw new Error("canvas has no box");
    await page.mouse.click(box.x + (160 / 1024) * box.width, box.y + (102 / 768) * box.height);
    await page.waitForFunction(() => {
      const pixel = (document.querySelector("#screen") as HTMLCanvasElement)
        .getContext("2d")
        ?.getImageData(280, 200, 1, 1).data;
      return pixel?.[0] === 255 && pixel?.[1] === 136 && pixel?.[2] === 0;
    });
    const reload = page.locator("#reload");
    expect(await reload.isEnabled()).toBe(true);
    await reload.click();
    await page.waitForFunction(() => {
      const pixel = (document.querySelector("#screen") as HTMLCanvasElement)
        .getContext("2d")
        ?.getImageData(280, 200, 1, 1).data;
      return pixel?.[0] === 255 && pixel?.[1] === 255 && pixel?.[2] === 0;
    });

    await page.mouse.click(box.x + (160 / 1024) * box.width, box.y + (132 / 768) * box.height);
    await page.waitForFunction(() => document.activeElement?.id === "key-capture");
    await page.keyboard.type("ab");
    await page.waitForFunction(() => {
      const pixel = (document.querySelector("#screen") as HTMLCanvasElement)
        .getContext("2d")
        ?.getImageData(280, 40, 1, 1).data;
      return pixel?.[0] === 0 && pixel?.[1] === 0 && pixel?.[2] === 0;
    });

    await page.click("#settings-open");
    await page.fill("#view-height", "240");
    await page.click("#settings-apply");
    await page.waitForFunction(() => (document.querySelector("#screen") as HTMLCanvasElement | null)?.height === 240);
    const short = await page.locator("#screen").boundingBox();
    if (!short) throw new Error("canvas has no box");
    await page.mouse.move(short.x + 20, short.y + 20);
    await page.mouse.wheel(0, 80);
    await page.waitForFunction(() => {
      const pixel = (document.querySelector("#screen") as HTMLCanvasElement)
        .getContext("2d")
        ?.getImageData(20, 180, 1, 1).data;
      return pixel?.[0] === 255 && pixel?.[1] === 0 && pixel?.[2] === 255;
    });
  } finally {
    await browser.close();
  }
}, 20_000);

test("scrolls the fixture with the vertical scrollbar", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(go && !go.disabled);
    });
    await page.click("#settings-open");
    await page.fill("#view-width", "320");
    await page.fill("#view-height", "240");
    await page.click("#settings-apply");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      return canvas?.width === 320 && canvas.height === 240;
    });
    await page.fill("#url", "/tests/fixture");
    await page.click("#go");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const vertical = document.querySelector("#scroll-y") as HTMLElement | null;
      const horizontal = document.querySelector("#scroll-x") as HTMLElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      return Boolean(
        pixel?.[0] === 255 &&
        pixel?.[1] === 0 &&
        pixel?.[2] === 0 &&
        vertical &&
        !vertical.hidden &&
        vertical.clientHeight > 0 &&
        horizontal?.hidden,
      );
    });

    const bar = await page.locator("#scroll-y").boundingBox();
    const thumb = await page.locator("#thumb-y").boundingBox();
    if (!bar || !thumb) throw new Error("scrollbar has no box");
    expect(thumb.y + thumb.height).toBeLessThan(bar.y + bar.height - 8);
    await page.mouse.click(bar.x + bar.width / 2, bar.y + bar.height - 4);
    await page.waitForFunction(() => {
      const pixel = (document.querySelector("#screen") as HTMLCanvasElement)
        .getContext("2d")
        ?.getImageData(20, 112, 1, 1).data;
      return pixel?.[0] === 255 && pixel?.[1] === 0 && pixel?.[2] === 255;
    });
    const max = Number(await page.locator("#scroll-y").getAttribute("aria-valuemax"));
    const now = Number(await page.locator("#scroll-y").getAttribute("aria-valuenow"));
    expect(now).toBe(max);
    expect(max).toBeGreaterThan(80);

    const atEnd = await page.locator("#thumb-y").boundingBox();
    const track = await page.locator("#scroll-y").boundingBox();
    if (!atEnd || !track) throw new Error("thumb has no box");
    const travel = track.height - atEnd.height;
    const delta = (travel * (now - 80)) / max;
    const x = atEnd.x + atEnd.width / 2;
    const y = atEnd.y + atEnd.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - delta);
    await page.mouse.up();
    await page.waitForFunction(() => {
      const pixel = (document.querySelector("#screen") as HTMLCanvasElement)
        .getContext("2d")
        ?.getImageData(20, 192, 1, 1).data;
      return pixel?.[0] === 255 && pixel?.[1] === 0 && pixel?.[2] === 255;
    });
    expect(Number(await page.locator("#scroll-y").getAttribute("aria-valuenow"))).toBe(80);
  } finally {
    await browser.close();
  }
}, 20_000);

test("applies the viewport and scale from the web client", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const apply = document.querySelector("#settings-apply") as HTMLButtonElement | null;
      return Boolean(apply && !apply.disabled);
    });
    await page.fill("#url", "/tests/fixture");
    await page.click("#go");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      const rect = canvas?.getBoundingClientRect();
      return Boolean(
        canvas &&
        canvas.width === 1024 &&
        canvas.height === 768 &&
        rect &&
        rect.width === 1024 &&
        rect.height === 768 &&
        pixel?.[0] === 255 &&
        pixel?.[1] === 0 &&
        pixel?.[2] === 0,
      );
    });

    await page.click("#settings-open");
    await page.fill("#view-width", "400");
    await page.fill("#view-height", "200");
    await page.fill("#view-scale", "1");
    await page.click("#settings-apply");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      if (!canvas || canvas.width !== 400 || canvas.height !== 200) return false;
      const pixel = canvas.getContext("2d")?.getImageData(360, 40, 1, 1).data;
      const rect = canvas.getBoundingClientRect();
      const horizontal = document.querySelector("#scroll-x") as HTMLElement | null;
      const vertical = document.querySelector("#scroll-y") as HTMLElement | null;
      return Boolean(
        rect.width === 400 &&
        rect.height === 200 &&
        pixel?.[0] === 255 &&
        pixel?.[1] === 255 &&
        pixel?.[2] === 255 &&
        horizontal?.hidden &&
        vertical &&
        !vertical.hidden,
      );
    });

    const box = await page.locator("#screen").boundingBox();
    if (!box) throw new Error("canvas has no box");
    await page.mouse.click(box.x + (160 / 400) * box.width, box.y + (102 / 200) * box.height);
    await page.waitForFunction(() => {
      const pixel = (document.querySelector("#screen") as HTMLCanvasElement)
        .getContext("2d")
        ?.getImageData(280, 180, 1, 1).data;
      return pixel?.[0] === 255 && pixel?.[1] === 136 && pixel?.[2] === 0;
    });

    await page.click("#settings-open");
    await page.fill("#view-width", "320");
    await page.fill("#view-height", "240");
    await page.fill("#view-scale", "2");
    await page.click("#settings-apply");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      if (!canvas || canvas.width !== 320 || canvas.height !== 240) return false;
      const context = canvas.getContext("2d");
      const grown = context?.getImageData(100, 40, 1, 1).data;
      const moved = context?.getImageData(280, 40, 1, 1).data;
      const rect = canvas.getBoundingClientRect();
      return Boolean(
        rect.width === 320 &&
        rect.height === 240 &&
        grown?.[0] === 255 &&
        grown?.[1] === 0 &&
        grown?.[2] === 0 &&
        moved?.[0] === 255 &&
        moved?.[1] === 255 &&
        moved?.[2] === 255,
      );
    });
  } finally {
    await browser.close();
  }
}, 20_000);

test("opens a listed test page from the tests button", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const tests = document.querySelector("#tests") as HTMLButtonElement | null;
      return Boolean(tests && !tests.disabled);
    });
    await page.click("#more");
    await page.click("#tests");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(160, 19, 1, 1).data;
      return Boolean(pixel && pixel[0] === 230 && pixel[1] === 230 && pixel[2] === 230 && pixel[3] === 255);
    });
    const box = await page.locator("#screen").boundingBox();
    if (!box) throw new Error("canvas has no box");
    await page.mouse.click(box.x + (160 / 1024) * box.width, box.y + (19 / 768) * box.height);
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      const url = document.querySelector("#url") as HTMLInputElement | null;
      return Boolean(
        pixel &&
        pixel[0] === 255 &&
        pixel[1] === 0 &&
        pixel[2] === 0 &&
        pixel[3] === 255 &&
        url?.value.endsWith("/tests/fixture"),
      );
    });
  } finally {
    await browser.close();
  }
}, 20_000);

test("loads a page on another origin", async () => {
  const client = await openedClient();
  try {
    await handshake(client);
    const before = client.events.length;
    client.send("NAV 0 https://example.com");
    await client.waitFor(() =>
      messages(client.events.slice(before)).some(
        (message) =>
          message.kind === "status" && message.loading === 0 && message.url.startsWith("https://example.com"),
      ),
    );
    expect(
      messages(client.events.slice(before)).some(
        (message) => message.kind === "title" && message.text === "Example Domain",
      ),
    ).toBe(true);
    const frame = newestFrame(client.events.slice(before));
    expect(frame?.width).toBe(320);
    expect(frame?.height).toBe(240);
    expect(
      messages(client.events).some(
        (message) => message.kind === "error" && message.text === "navigation url is not allowed",
      ),
    ).toBe(false);
  } finally {
    client.close();
  }
}, 20_000);

test("opens another site from the url bar", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(go && !go.disabled && document.querySelector("#status")?.textContent === "ready");
    });
    await page.fill("#url", "https://example.com");
    await page.click("#go");
    await page.waitForFunction(() => {
      const url = document.querySelector("#url") as HTMLInputElement | null;
      const title = document.querySelector("#title")?.textContent ?? "";
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      return Boolean(
        url?.value.startsWith("https://example.com") &&
        title === "Example Domain" &&
        canvas?.width === 1024 &&
        canvas.height === 768,
      );
    });
  } finally {
    await browser.close();
  }
}, 20_000);

test("shows websocket messages and frame images in the network view", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(go && !go.disabled && document.querySelector("#status")?.textContent === "ready");
    });
    expect(await page.locator("#network").isHidden()).toBe(true);
    await page.click("#network-open");
    expect(await page.locator("#network").isHidden()).toBe(false);
    await page.waitForFunction(() => {
      const rows = [...document.querySelectorAll("#network-log li")];
      const hello = rows.some(
        (row) =>
          row.querySelector(".dir-out") !== null && row.querySelector(".body")?.textContent?.startsWith("HELLO "),
      );
      const session = rows.some(
        (row) =>
          row.querySelector(".dir-in") !== null && row.querySelector(".body")?.textContent?.startsWith("SESSION "),
      );
      const img = document.querySelector("#network-log img") as HTMLImageElement | null;
      return hello && session && Boolean(img && img.naturalWidth === 1024 && img.naturalHeight === 768);
    });
    expect(await page.locator("#network-in").isChecked()).toBe(true);
    expect(await page.locator("#network-out").isChecked()).toBe(true);
    expect(await page.locator("#network-images").isChecked()).toBe(true);
    const hello = page.locator("#network-log li", { hasText: "HELLO " }).first();
    const sessionLine = page.locator("#network-log li", { hasText: "SESSION " }).first();
    const frameImage = page.locator("#network-log img").first();
    await page.uncheck("#network-out");
    expect(await hello.isHidden()).toBe(true);
    expect(await sessionLine.isVisible()).toBe(true);
    expect(await frameImage.isVisible()).toBe(true);
    await page.uncheck("#network-in");
    expect(await sessionLine.isHidden()).toBe(true);
    expect(await frameImage.isVisible()).toBe(true);
    await page.uncheck("#network-images");
    expect(await frameImage.isHidden()).toBe(true);
    await page.check("#network-in");
    await page.check("#network-out");
    await page.check("#network-images");
    expect(await hello.isVisible()).toBe(true);
    expect(await sessionLine.isVisible()).toBe(true);
    expect(await frameImage.isVisible()).toBe(true);
    const before = await page.locator("#network-log img").count();
    await page.fill("#url", "/tests/fixture");
    await page.click("#go");
    await page.waitForFunction((count) => document.querySelectorAll("#network-log img").length > count, before);
    await page.click("#network-clear");
    expect(await page.locator("#network-log li").count()).toBe(0);
    await page.click("#network-open");
    expect(await page.locator("#network").isHidden()).toBe(true);
  } finally {
    await browser.close();
  }
}, 20_000);

test("draws map boxes and uses a hand on links and a caret on fields", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(go && !go.disabled && document.querySelector("#status")?.textContent === "ready");
    });
    expect(await page.locator("#show-map").isChecked()).toBe(false);
    expect(await page.locator("#map-overlay").isHidden()).toBe(true);
    await page.click("#settings-open");
    await page.check("#show-map");
    await page.click("#settings-apply");
    await page.click("#more");
    await page.click("#tests");
    await page.waitForFunction(() => {
      const box = document.querySelector("#map-overlay [data-type='a']") as HTMLElement | null;
      const canvas = document.querySelector("#screen") as HTMLElement | null;
      if (!box || !canvas || box.textContent !== "a") return false;
      const area = box.getBoundingClientRect();
      const frame = canvas.getBoundingClientRect();
      return (
        Math.abs(area.left - frame.left - 6) <= 2 &&
        Math.abs(area.top - frame.top - 6) <= 2 &&
        area.height >= 24 &&
        area.height <= 28
      );
    });
    const canvasBox = await page.locator("#screen").boundingBox();
    if (!canvasBox) throw new Error("missing canvas");
    await page.mouse.move(canvasBox.x + 160, canvasBox.y + 19);
    expect(await page.evaluate(() => getComputedStyle(document.querySelector("#screen") as HTMLElement).cursor)).toBe(
      "pointer",
    );
    await page.fill("#url", "/tests/fixture");
    await page.click("#go");
    await page.waitForFunction(() => {
      const input = document.querySelector("#map-overlay [data-type='text']") as HTMLElement | null;
      const button = document.querySelector("#map-overlay [data-type='button']") as HTMLElement | null;
      const canvas = document.querySelector("#screen") as HTMLElement | null;
      if (!input || !button || !canvas) return false;
      if (input.textContent !== "text" || button.textContent !== "button") return false;
      const frame = canvas.getBoundingClientRect();
      const field = input.getBoundingClientRect();
      const paint = button.getBoundingClientRect();
      return (
        Math.abs(field.left - frame.left - 90) <= 2 &&
        Math.abs(field.top - frame.top - 120) <= 2 &&
        Math.abs(paint.left - frame.left - 90) <= 2 &&
        Math.abs(paint.top - frame.top - 88) <= 2
      );
    });
    const nextBox = await page.locator("#screen").boundingBox();
    if (!nextBox) throw new Error("missing canvas");
    await page.mouse.move(nextBox.x + 160, nextBox.y + 132);
    expect(await page.evaluate(() => getComputedStyle(document.querySelector("#screen") as HTMLElement).cursor)).toBe(
      "text",
    );
    await page.mouse.move(nextBox.x + 160, nextBox.y + 102);
    expect(await page.evaluate(() => getComputedStyle(document.querySelector("#screen") as HTMLElement).cursor)).toBe(
      "crosshair",
    );
    await page.click("#settings-open");
    await page.uncheck("#show-map");
    await page.click("#settings-apply");
    expect(await page.locator("#map-overlay").isHidden()).toBe(true);
    await page.mouse.move(nextBox.x + 160, nextBox.y + 132);
    expect(await page.evaluate(() => getComputedStyle(document.querySelector("#screen") as HTMLElement).cursor)).toBe(
      "text",
    );
  } finally {
    await browser.close();
  }
}, 20_000);

test("uses decimal PREFER scale when HELLO omits zoom", async () => {
  const client = await openedClient();
  try {
    client.send("HELLO 1 320 240");
    client.send("PREFER scale 1.5");
    client.send("READY");
    client.send("NAV 0 /tests/fixture");
    await client.waitFor(() => fixtureFrame(client.events) !== undefined);
    expect(messages(client.events).filter((message) => message.kind === "error")).toEqual([]);
    const frame = fixtureFrame(client.events)!;
    const image = decodePng(frame.bytes);
    expect(rgba(image, 119, 40)).toEqual([255, 0, 0, 255]);
    expect(rgba(image, 120, 40)).toEqual([255, 255, 255, 255]);
  } finally {
    client.close();
  }
}, 20_000);

test("reports capture failures and recovers with a complete snapshot", async () => {
  class FailingCapturePool extends BrowserPool {
    override async open(...args: Parameters<BrowserPool["open"]>) {
      const remote = await server.pool.open(...args);
      const capture = remote.capture.bind(remote);
      let calls = 0;
      remote.capture = async (id) => {
        if (++calls === 2) throw new Error("simulated failure");
        return capture(id);
      };
      return remote;
    }
  }
  const isolated = await startServer({ port: 0, pool: new FailingCapturePool(), loadDelayMs: 0 });
  const client = new PrpClient(isolated.origin.replace("http", "ws") + "/prp");
  try {
    await client.open();
    client.send("HELLO 1 320 240");
    client.send("FEATURES partial");
    client.send("READY");
    client.send("REFRESH 0");
    client.send("REFRESH 0");
    client.send("LIST");
    await client.waitFor(() => messages(client.events).some((m) => m.kind === "pages"));
    const replies = messages(client.events);
    const at = replies.findIndex((m) => m.kind === "error");
    expect(replies[at]).toEqual({ kind: "error", pageId: 0, text: "snapshot failed" });
    expect(replies[at + 1]).toMatchObject({ kind: "status", pageId: 0, loading: 0 });
    expect(client.events.filter((e) => e.type === "frame" && !e.partial)).toHaveLength(2);
  } finally {
    client.close();
    await isolated.stop();
  }
}, 20_000);

test("wheel scrolls independent panes on a page without document scrollbars", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 1100 } });
    await page.goto(server.origin);
    await page.fill("#url", "/tests/scroll");
    await page.click("#go");
    const checkTile = (x: number, y: number, green: number) =>
      page.waitForFunction(
        ([x, y, green]) => {
          const canvas = document.querySelector<HTMLCanvasElement>("#screen")!;
          return canvas.getContext("2d")!.getImageData(x, y, 1, 1).data[1] === green;
        },
        [x, y, green] as const,
      );
    await checkTile(60, 90, 224);
    expect(await page.isHidden("#scroll-y")).toBe(true);
    const box = await page.locator("#screen").boundingBox();
    if (!box) throw new Error("canvas has no box");
    const move = (x: number, y: number) =>
      page.mouse.move(box.x + (x / 1024) * box.width, box.y + (y / 768) * box.height);
    await move(620, 90);
    await page.mouse.wheel(0, 80);
    await checkTile(620, 90, 204);
    await page.mouse.wheel(0, 80);
    await checkTile(620, 90, 192);
    await checkTile(60, 90, 224);
    await page.mouse.wheel(0, -80);
    await checkTile(620, 90, 204);
    await move(50, 410);
    await page.mouse.wheel(160, 0);
    await checkTile(50, 410, 204);
  } finally {
    await browser.close();
  }
}, 20_000);
