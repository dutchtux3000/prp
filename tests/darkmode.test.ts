import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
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

const light: ReturnType<typeof rgba> = [248, 249, 250, 255];
const dark: ReturnType<typeof rgba> = [37, 40, 44, 255];

async function connect(features: string, id = "") {
  const client = new PrpClient(server.origin.replace("http", "ws") + "/prp");
  await client.open();
  client.send("HELLO 1 320 240 1" + (id ? " " + id : ""));
  client.send("FEATURES " + features);
  client.send("FORMATS png");
  client.send("PREFER darkmode on");
  client.send("READY");
  return client;
}

async function pictures(client: PrpClient, count: number, type: "frame" | "test" = "frame") {
  await client.waitFor(() => client.events.filter((event) => event.type === type).length >= count);
  return client.events
    .filter((event) => event.type === type)
    .map((event) => {
      if (event.type !== "frame" && event.type !== "test") throw new Error("expected picture");
      return rgba(decodePng(event.bytes), 2, 2);
    });
}

test("darkmode requires negotiation", async () => {
  const client = await connect("scroll");
  try {
    client.send("PREFER darkmode on");
    client.send("NAV 0 /tests/article");
    expect((await pictures(client, 2))[1]).toEqual(light);
  } finally {
    client.close();
  }
}, 20_000);

test("darkmode changes full frames, new tabs, TEST captures and resumed pages", async () => {
  const features = "multipage partial resume darkmode";
  const client = await connect(features);
  try {
    client.send("NAV 0 /tests/article");
    client.send("PREFER darkmode invalid");
    client.send("TEST png 320 240");
    client.send("PREFER darkmode off");
    client.send("NEWPAGE");
    client.send("NAV 1 /tests/article");
    client.send("TEST png 320 240");
    expect(await pictures(client, 2, "test")).toEqual([dark, light]);
    expect((await pictures(client, 5)).slice(1)).toEqual([dark, light, [255, 255, 255, 255], light]);
    const messages = client.events.flatMap((event) => (event.type === "message" ? [event.message] : []));
    expect(messages.find((message) => message.kind === "features")).toEqual({
      kind: "features",
      features: features.split(" "),
    });
    const session = messages.find((message) => message.kind === "session");
    if (!session) throw new Error("missing session");
    client.close();
    const next = await connect(features, session.sessionId);
    try {
      expect(await pictures(next, 2)).toEqual([dark, dark]);
      next.send("PREFER darkmode off");
      expect((await pictures(next, 4)).slice(2)).toEqual([light, light]);
      expect(next.events.some((event) => event.type === "frame" && event.partial)).toBe(false);
      expect(next.events.flatMap((event) => (event.type === "frame" ? [event.pageId] : []))).toEqual([0, 1, 0, 1]);
    } finally {
      next.close();
    }
  } finally {
    client.close();
  }
}, 20_000);

test("Settings applies dark mode live and discards uncommitted changes", async () => {
  const browser = await chromium.launch({ headless: true, chromiumSandbox: true });
  try {
    const page = await browser.newPage();
    let sockets = 0;
    page.on("websocket", () => sockets++);
    await page.goto(server.origin);
    await page.fill("#url", "/tests/article");
    await page.click("#go");
    const waitForBanner = (red: number) =>
      page.waitForFunction(
        (expected) =>
          document.querySelector<HTMLCanvasElement>("#screen")?.getContext("2d")?.getImageData(2, 2, 1, 1).data[0] ===
          expected,
        red,
      );
    await waitForBanner(248);
    await page.click("#settings-open");
    expect(await page.isChecked("#darkmode")).toBe(false);
    await page.check("#darkmode");
    await page.keyboard.press("Escape");
    await page.click("#settings-open");
    expect(await page.isChecked("#darkmode")).toBe(false);
    await page.check("#darkmode");
    await page.click("#settings-apply");
    await waitForBanner(37);
    await page.click("#settings-open");
    await page.uncheck("#darkmode");
    await page.click("#settings-apply");
    await waitForBanner(248);
    expect(sockets).toBe(1);
  } finally {
    await browser.close();
  }
}, 20_000);
