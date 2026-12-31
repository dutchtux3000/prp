import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
import type { InboundEvent } from "../src/protocol/messages";
import { decodeGif } from "../src/server/gif";
import { startServer, type RunningServer } from "../src/server/serve";
import { cropRgba, decodePng, dirtyRect, encodePng } from "../src/server/png";
import { rgba } from "./png";
import { PrpClient } from "./socket";

let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ port: 0, hostname: "127.0.0.1", loadDelayMs: 0 });
});

afterAll(async () => {
  await server.stop();
});

test("dirty rectangle is the bounding box of changed pixels", () => {
  const width = 4;
  const height = 3;
  const previous = new Uint8Array(width * height * 4).fill(255);
  const next = previous.slice();
  const index = (1 * width + 2) * 4;
  next[index] = 0;
  next[index + 1] = 0;
  next[index + 2] = 255;
  expect(dirtyRect(previous, next, width, height)).toEqual({ x: 2, y: 1, w: 1, h: 1 });
  expect(dirtyRect(previous, previous, width, height)).toBeNull();
  const cropped = cropRgba(next, width, 2, 1, 1, 1);
  expect(rgba(decodePng(encodePng(1, 1, cropped)), 0, 0)).toEqual([0, 0, 255, 255]);
  next.fill(0);
  expect(dirtyRect(previous, next, width, height)).toEqual({ x: 0, y: 0, w: width, h: height });
});

async function openedClient(): Promise<PrpClient> {
  const client = new PrpClient(`${server.origin.replace("http", "ws")}/prp`);
  await client.open();
  return client;
}

async function handshake(client: PrpClient, features: string, updates = "off"): Promise<void> {
  client.send("HELLO 1 320 240 1");
  client.send(`FEATURES ${features}`);
  client.send("FORMATS png");
  client.send("PREFER format png");
  client.send(`PREFER updates ${updates}`);
  client.send("READY");
  await client.waitFor(() => messages(client.events).some((message) => message.kind === "page"));
}

function messages(events: InboundEvent[]) {
  return events.flatMap((event) => (event.type === "message" ? [event.message] : []));
}

function frames(events: InboundEvent[]) {
  return events.flatMap((event) => (event.type === "frame" ? [event] : []));
}

function newestFrame(events: InboundEvent[]) {
  const found = frames(events);
  return found[found.length - 1];
}

async function openUpdates(client: PrpClient): Promise<void> {
  client.send(`NAV 0 ${server.origin}/tests/updates`);
  await client.waitFor(() =>
    messages(client.events).some(
      (message) => message.kind === "status" && message.loading === 0 && message.url.includes("/tests/updates"),
    ),
  );
}

test("keeps full frames when partial is not negotiated", async () => {
  const client = await openedClient();
  await handshake(client, "scroll updates", "on");
  expect(messages(client.events).find((message) => message.kind === "features")).toEqual({
    kind: "features",
    features: ["scroll", "updates"],
  });
  await openUpdates(client);
  const beforeClick = client.events.length;
  client.send("CLICK 0 140 34 1");
  await client.waitFor(() => {
    const frame = newestFrame(client.events.slice(beforeClick));
    if (!frame) return false;
    const pixel = rgba(decodePng(frame.bytes), 40, 40);
    return pixel[0] === 0 && pixel[2] === 255;
  });
  const frame = newestFrame(client.events.slice(beforeClick));
  if (!frame) throw new Error("missing frame");
  expect(frame.partial).toBe(false);
  expect(frame.width).toBe(320);
  expect(frame.height).toBe(240);
  client.close();
}, 20_000);

test("sends a dirty rectangle and a full frame after a viewport change", async () => {
  const client = await openedClient();
  await handshake(client, "scroll partial updates", "on");
  expect(messages(client.events).find((message) => message.kind === "features")).toEqual({
    kind: "features",
    features: ["scroll", "updates", "partial"],
  });
  await client.waitFor(() => frames(client.events).length > 0);
  const opening = frames(client.events)[0];
  if (!opening) throw new Error("missing opening frame");
  expect(opening.partial).toBe(false);
  expect(opening.width).toBe(320);
  expect(opening.height).toBe(240);
  await openUpdates(client);
  const beforeClick = client.events.length;
  client.send("CLICK 0 140 34 1");
  await client.waitFor(() => {
    const frame = newestFrame(client.events.slice(beforeClick));
    if (!frame?.partial || frame.x !== 0 || frame.y !== 0 || frame.width !== 80 || frame.height !== 80) return false;
    const pixel = rgba(decodePng(frame.bytes), 40, 40);
    return pixel[0] === 0 && pixel[1] === 0 && pixel[2] === 255 && pixel[3] === 255;
  });
  const beforeRefresh = client.events.length;
  client.send("REFRESH 0");
  await client.waitFor(() =>
    messages(client.events.slice(beforeRefresh)).some((message) => message.kind === "status" && message.loading === 0),
  );
  expect(frames(client.events.slice(beforeRefresh))).toHaveLength(0);
  const beforeFull = client.events.length;
  client.send("REFRESH 0 full");
  await client.waitFor(() => {
    const frame = newestFrame(client.events.slice(beforeFull));
    return frame !== undefined && !frame.partial && frame.width === 320 && frame.height === 240;
  });
  const full = newestFrame(client.events.slice(beforeFull));
  if (!full) throw new Error("missing full refresh");
  expect(messages(client.events.slice(beforeFull)).some((message) => message.kind === "changed")).toBe(false);
  expect(rgba(decodePng(full.bytes), 40, 40)).toEqual([0, 0, 255, 255]);
  const afterFull = client.events.length;
  client.send("REFRESH 0");
  await client.waitFor(() =>
    messages(client.events.slice(afterFull)).some((message) => message.kind === "status" && message.loading === 0),
  );
  expect(frames(client.events.slice(afterFull))).toHaveLength(0);
  const beforeView = client.events.length;
  client.send("VIEW 0 200 150");
  await client.waitFor(() => {
    const frame = newestFrame(client.events.slice(beforeView));
    return frame !== undefined && !frame.partial && frame.width === 200 && frame.height === 150;
  });
  const resized = newestFrame(client.events.slice(beforeView));
  if (!resized) throw new Error("missing resized frame");
  expect(rgba(decodePng(resized.bytes), 40, 40)).toEqual([0, 0, 255, 255]);
  client.close();
}, 20_000);

test("composites a partial frame on the displayed canvas", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const refresh = document.querySelector("#refresh") as HTMLButtonElement | null;
      const go = document.querySelector("#go") as HTMLButtonElement | null;
      return Boolean(
        refresh &&
        !refresh.disabled &&
        go &&
        !go.disabled &&
        document.querySelector("#status")?.textContent === "ready",
      );
    });
    await page.evaluate(() => {
      const status = document.querySelector("#status");
      const record = { seen: [] as string[] };
      (window as unknown as { __reconnect: { seen: string[] } }).__reconnect = record;
      if (!status) return;
      new MutationObserver(() => {
        record.seen.push(status.textContent ?? "");
      }).observe(status, { childList: true, characterData: true, subtree: true });
    });
    await page.click("#settings-open");
    expect(await page.inputValue("#update-boxes")).toBe("0");
    await page.selectOption("#update-boxes", "5");
    await page.selectOption("#updates", "on");
    await page.click("#settings-apply");
    await page.waitForFunction(() => {
      const seen = (window as unknown as { __reconnect?: { seen: string[] } }).__reconnect?.seen ?? [];
      const refresh = document.querySelector("#refresh") as HTMLButtonElement | null;
      return Boolean(
        seen.includes("handshake") &&
        refresh &&
        !refresh.disabled &&
        document.querySelector("#status")?.textContent === "ready",
      );
    });
    await page.fill("#url", "/tests/updates");
    await page.click("#go");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      if (!canvas || canvas.width !== 1024 || canvas.height !== 768) return false;
      const pixel = canvas.getContext("2d")?.getImageData(40, 40, 1, 1).data;
      return pixel?.[0] === 255 && pixel?.[1] === 0 && pixel?.[2] === 0;
    });
    const box = await page.locator("#screen").boundingBox();
    if (!box) throw new Error("canvas has no box");
    await page.mouse.click(box.x + (140 / 1024) * box.width, box.y + (34 / 768) * box.height);
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      if (!canvas || canvas.width !== 1024 || canvas.height !== 768) return false;
      const context = canvas.getContext("2d");
      const swatch = context?.getImageData(40, 40, 1, 1).data;
      const outside = context?.getImageData(200, 200, 1, 1).data;
      return (
        swatch?.[0] === 0 &&
        swatch?.[2] === 255 &&
        outside?.[0] === 255 &&
        outside?.[1] === 255 &&
        outside?.[2] === 255 &&
        document.querySelector("#changed")?.textContent === "changed"
      );
    });
    const boxes = page.locator(".update-box");
    expect(await boxes.count()).toBeGreaterThan(1);
    expect(await boxes.last().boundingBox()).toEqual({ x: box.x, y: box.y, width: 80, height: 80 });
    expect(await boxes.last().evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
    await page.click("#settings-open");
    await page.selectOption("#update-boxes", "1");
    await page.click("#settings-apply");
    expect(await boxes.count()).toBe(1);
    expect(await boxes.last().evaluate((el) => el.clientWidth)).toBe(80);
    await page.click("#settings-open");
    await page.selectOption("#update-boxes", "0");
    await page.click("#settings-apply");
    expect(await boxes.count()).toBe(0);
  } finally {
    await browser.close();
  }
}, 20_000);

test("dithered patches composite to the same pixels as a full viewport", async () => {
  for (const format of ["png", "gif"]) {
    for (const dither of ["d", "p"]) {
      const client = await openedClient();
      try {
        // Fractional zoom moves the patch off the 4x4 ordered dither grid.
        client.send("HELLO 1 349 259 1.07");
        client.send("FEATURES partial");
        client.send(`FORMATS ${format}`);
        client.send("PREFER colors 216");
        client.send(`PREFER dither ${dither}`);
        client.send("READY");
        client.send("NAV 0 /tests/fixture");
        const decode = format === "png" ? decodePng : decodeGif;
        async function snapshot(command: string) {
          const start = client.events.length;
          client.send(command);
          await client.waitFor(() =>
            messages(client.events.slice(start)).some(
              (m) => m.kind === "status" && !m.loading && m.url.endsWith("/tests/fixture"),
            ),
          );
          const frame = newestFrame(client.events.slice(start));
          if (!frame) throw new Error("missing frame for " + command);
          return frame;
        }
        await client.waitFor(() =>
          messages(client.events).some((m) => m.kind === "status" && !m.loading && m.url.endsWith("/tests/fixture")),
        );
        const view = "VIEW 0 349 259";
        const base = decode((await snapshot(view)).bytes);
        const patch = await snapshot("CLICK 0 160 110");
        expect(patch.partial).toBe(true);
        const pixels = decode(patch.bytes).data;
        const stride = patch.width * 4;
        for (let row = 0; row < patch.height; row++) {
          const offset = ((patch.y! + row) * base.width + patch.x!) * 4;
          base.data.set(pixels.subarray(row * stride, (row + 1) * stride), offset);
        }
        const full = await snapshot(view);
        expect(full.partial).toBe(false);
        expect(Buffer.from(base.data).equals(decode(full.bytes).data)).toBe(true);
      } finally {
        client.close();
      }
    }
  }
}, 20_000);

test("live preferences change the next full frame and zoom without renegotiating", async () => {
  const client = await openedClient();
  client.send("HELLO 1 320 240 1");
  client.send("FEATURES partial");
  client.send("FORMATS png jpeg");
  client.send("READY");
  await client.waitFor(() => messages(client.events).some((message) => message.kind === "page"));
  await openUpdates(client);
  const start = client.events.length;
  client.send("PREFER format jpeg");
  client.send("PREFER format gif");
  client.send("REFRESH 0");
  client.send("PREFER quality 20");
  client.send("PREFER quality 101");
  client.send("REFRESH 0");
  client.send("PREFER scale 2");
  await client.waitFor(() => frames(client.events.slice(start)).length >= 3);
  const pictures = frames(client.events.slice(start));
  for (const frame of pictures) {
    expect(frame).toMatchObject({ format: "jpeg", partial: false, width: 320, height: 240 });
  }
  expect(pictures[1]?.bytes).not.toEqual(pictures[0]?.bytes);
  expect(pictures[2]?.bytes).not.toEqual(pictures[1]?.bytes);
  client.close();
}, 20_000);

test("live palette and dither changes repaint a static page", async () => {
  const client = await openedClient();
  await handshake(client, "partial");
  await openUpdates(client);
  const start = client.events.length;
  client.send("PREFER colors 2");
  client.send("REFRESH 0");
  client.send("PREFER dither p");
  client.send("REFRESH 0");
  await client.waitFor(() => frames(client.events.slice(start)).length >= 2);
  const [nearest, ordered] = frames(client.events.slice(start));
  if (!nearest || !ordered) throw new Error("missing palette frames");
  expect(nearest.partial).toBe(false);
  expect(ordered.partial).toBe(false);
  expect(rgba(decodePng(nearest.bytes), 40, 40)).toEqual([0, 0, 0, 255]);
  expect(ordered.bytes).not.toEqual(nearest.bytes);

  const reset = client.events.length;
  client.send("PREFER colors full");
  client.send("REFRESH 0");
  client.send("PREFER colors 2");
  client.send("PREFER colors invalid");
  client.send("REFRESH 0");
  await client.waitFor(() => frames(client.events.slice(reset)).length >= 2);
  const [full, restored] = frames(client.events.slice(reset));
  if (!full || !restored) throw new Error("missing reset frames");
  expect(full.partial).toBe(false);
  expect(rgba(decodePng(full.bytes), 40, 40)).toEqual([255, 0, 0, 255]);
  expect(restored.bytes).toEqual(ordered.bytes);
  client.close();
}, 20_000);
