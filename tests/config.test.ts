import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium } from "playwright";
import {
  formatServerConfig,
  loadServerConfig,
  parseServerConfig,
  resolveBootConfig,
  saveServerConfig,
} from "../src/server/config";
import { DEFAULT_SEARCH_ENGINE } from "../src/server/location";
import { startServer, type RunningServer } from "../src/server/serve";

const configDir = mkdtempSync(join(tmpdir(), "prp-config-"));
const configPath = join(configDir, "prp.toml");
let server: RunningServer;

beforeAll(async () => {
  server = await startServer({
    port: 0,
    hostname: "127.0.0.1",
    loadDelayMs: 0,
    configPath,
    searchEngine: DEFAULT_SEARCH_ENGINE,
    renderZoom: false,
  });
});

afterAll(async () => {
  await server.stop();
  rmSync(configDir, { recursive: true, force: true });
});

function commentsAbove(text: string, key: string): string {
  const lines = text.split("\n");
  const index = lines.findIndex((line) => line.startsWith(`${key} =`) || line.startsWith(`${key}=`));
  const block: string[] = [];
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const line = lines[cursor] ?? "";
    if (line.startsWith("#")) block.push(line);
    else if (line.trim() === "") continue;
    else break;
  }
  return block.join("\n");
}

test("toml is created on save, keeps a comment on each setting, and wins at boot", () => {
  const dir = mkdtempSync(join(tmpdir(), "prp-config-unit-"));
  const path = join(dir, "nested", "prp.toml");
  try {
    expect(loadServerConfig(path)).toBeNull();
    expect(existsSync(path)).toBe(false);
    const env = { PRP_SEARCH_ENGINE: "https://example.org/from-env?q=", PRP_RENDER_ZOOM: "1" };
    expect(resolveBootConfig(path, env)).toEqual({
      searchEngine: "https://example.org/from-env?q=",
      renderZoom: true,
      fromFile: false,
    });
    expect(existsSync(path)).toBe(false);

    saveServerConfig(path, { searchEngine: "https://example.org/look", zoom: "render" });
    const text = readFileSync(path, "utf8");
    expect(commentsAbove(text, "search_engine")).toContain("Search engine for words typed in the URL bar.");
    expect(commentsAbove(text, "zoom")).toContain("How session zoom is drawn.");
    expect(commentsAbove(text, "zoom")).toContain("css -");
    expect(commentsAbove(text, "zoom")).toContain("render -");
    expect(parseServerConfig(text)).toEqual({
      searchEngine: "https://example.org/look?q=",
      zoom: "render",
    });
    expect(formatServerConfig(parseServerConfig(text))).toBe(text);
    expect(resolveBootConfig(path, { PRP_SEARCH_ENGINE: "https://ignored.example/q=", PRP_RENDER_ZOOM: "0" })).toEqual({
      searchEngine: "https://example.org/look?q=",
      renderZoom: true,
      fromFile: true,
    });

    writeFileSync(path, 'search_engine = "https://example.org/find?text="\nzoom = "css"\nextra = 1\n');
    expect(() => loadServerConfig(path)).toThrow("unknown setting extra");
    writeFileSync(path, 'zoom = "sideways"\n');
    expect(() => resolveBootConfig(path, env)).toThrow("zoom must be css or render");
    expect(existsSync(path)).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a hand-edited prefix is kept and a bare endpoint gains q", () => {
  expect(parseServerConfig('search_engine = "https://example.org/find?text="\nzoom = "css"\n')).toEqual({
    searchEngine: "https://example.org/find?text=",
    zoom: "css",
  });
  expect(parseServerConfig('search_engine = "https://example.org/find"\nzoom = "render"\n').searchEngine).toBe(
    "https://example.org/find?q=",
  );
  expect(() => parseServerConfig('search_engine = "file:///tmp"\nzoom = "css"\n')).toThrow("search_engine");
  expect(() => parseServerConfig('zoom = "css"\n')).toThrow("search_engine");
  expect(() => parseServerConfig("search_engine = =\n")).toThrow("not valid TOML");
});

test("the config page creates the toml on the first valid save and leaves the running process alone", async () => {
  expect(existsSync(configPath)).toBe(false);
  const first = await fetch(`${server.origin}/config`);
  expect(first.status).toBe(200);
  const firstHtml = await first.text();
  expect(firstHtml).toContain("<title>PRP Config</title>");
  expect(firstHtml).toContain('<dl id="running">');
  expect(firstHtml).toContain("<dt>Zoom</dt>");
  expect(firstHtml).toContain("<dt>Search</dt>");
  expect(firstHtml).toContain('id="running-zoom">css<');
  expect(firstHtml).toContain(`id="running-search">${DEFAULT_SEARCH_ENGINE}<`);
  expect(firstHtml).toContain('id="zoom-css" name="zoom" type="radio" value="css" checked');
  expect(firstHtml).toContain("No config file yet");
  expect(firstHtml).not.toContain("comment on each setting");
  expect(existsSync(configPath)).toBe(false);

  const rejected = await fetch(`${server.origin}/config`, { method: "PUT" });
  expect(rejected.status).toBe(405);
  expect(existsSync(configPath)).toBe(false);

  const invalid = await fetch(`${server.origin}/config`, {
    method: "POST",
    body: new URLSearchParams({ search_engine: '"><b>', zoom: "sideways" }),
  });
  expect(invalid.status).toBe(400);
  const invalidHtml = await invalid.text();
  expect(invalidHtml).toContain("search_engine must be an HTTP(S) URL");
  expect(invalidHtml).toContain("zoom must be css or render");
  expect(invalidHtml).not.toContain("<b>");
  expect(invalidHtml).toContain("&quot;&gt;&lt;b&gt;");
  expect(invalidHtml).toContain(`id="running-search">${DEFAULT_SEARCH_ENGINE}<`);
  expect(existsSync(configPath)).toBe(false);

  const saved = await fetch(`${server.origin}/config`, {
    method: "POST",
    body: new URLSearchParams({ search_engine: "https://example.org/find?text=", zoom: "render" }),
  });
  expect(saved.status).toBe(200);
  const savedHtml = await saved.text();
  expect(savedHtml).toContain("Saved ");
  expect(savedHtml).toContain("Restart the server to load it.");
  expect(savedHtml.indexOf('id="bar"')).toBeLessThan(savedHtml.indexOf('id="notice"'));
  expect(savedHtml.indexOf('id="notice"')).toBeLessThan(savedHtml.indexOf("<main"));
  expect(savedHtml).toContain('value="https://example.org/find?text="');
  expect(savedHtml).toContain('id="zoom-render" name="zoom" type="radio" value="render" checked');
  expect(savedHtml).toContain(`id="running-zoom">css<`);
  expect(savedHtml).toContain(`id="running-search">${DEFAULT_SEARCH_ENGINE}<`);
  expect(existsSync(configPath)).toBe(true);
  const text = readFileSync(configPath, "utf8");
  expect(commentsAbove(text, "search_engine")).toContain("Search engine for words typed in the URL bar.");
  expect(commentsAbove(text, "zoom")).toContain("How session zoom is drawn.");
  expect(loadServerConfig(configPath)).toEqual({
    searchEngine: "https://example.org/find?text=",
    zoom: "render",
  });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
    await page.setContent(savedHtml, { waitUntil: "load" });
    const box = await page.evaluate(() => {
      const bar = document.querySelector("#bar")?.getBoundingClientRect();
      const notice = document.querySelector("#notice")?.getBoundingClientRect();
      const main = document.querySelector("main")?.getBoundingClientRect();
      const style = getComputedStyle(document.querySelector("#notice")!);
      return {
        belowHeader: Boolean(bar && notice && notice.top >= bar.bottom - 1),
        abovePage: Boolean(notice && main && notice.bottom <= main.top + 1),
        border: style.borderTopWidth,
        background: style.backgroundColor,
      };
    });
    expect(box.belowHeader).toBe(true);
    expect(box.abovePage).toBe(true);
    expect(box.border).toBe("1px");
    expect(box.background).toBe("rgb(231, 246, 231)");
  } finally {
    await browser.close();
  }

  const again = await fetch(`${server.origin}/config`);
  expect(again.status).toBe(200);
  const againHtml = await again.text();
  expect(againHtml).toContain('value="https://example.org/find?text="');
  expect(againHtml).toContain(`id="running-search">${DEFAULT_SEARCH_ENGINE}<`);
  expect(againHtml).not.toContain('id="notice"');

  writeFileSync(configPath, 'zoom = "sideways"\n');
  const broken = await fetch(`${server.origin}/config`);
  expect(broken.status).toBe(200);
  expect(await broken.text()).toContain("zoom must be css or render");
}, 20_000);

test("the config button opens the settings page", async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(server.origin);
    await page.waitForFunction(() => {
      const config = document.querySelector("#config") as HTMLButtonElement | null;
      return Boolean(config && !config.disabled);
    });
    await page.click("#more");
    await page.click("#config");
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#screen") as HTMLCanvasElement | null;
      const pixel = canvas?.getContext("2d")?.getImageData(4, 4, 1, 1).data;
      const url = document.querySelector("#url") as HTMLInputElement | null;
      const title = document.querySelector("#title")?.textContent;
      return Boolean(
        title === "PRP Config" &&
        url?.value.endsWith("/config") &&
        pixel &&
        pixel[0] === 0x1a &&
        pixel[1] === 0x4a &&
        pixel[2] === 0x8a &&
        pixel[3] === 255,
      );
    });
    const direct = await context.newPage();
    await direct.goto(`${server.origin}/config`);
    const layout = await direct.evaluate(() => {
      const bar = document.querySelector("#bar")?.getBoundingClientRect();
      const list = document.querySelector("#running")?.getBoundingClientRect();
      return {
        tag: document.querySelector("#running")?.tagName,
        rows: document.querySelectorAll("#running > dt").length,
        listBelowBar: Boolean(bar && list && list.top >= bar.bottom - 1),
        zoom: document.querySelector("#running-zoom")?.textContent,
        search: document.querySelector("#running-search")?.textContent,
        mentionsComment: document.body.innerText.includes("comment on each setting"),
      };
    });
    expect(layout.tag).toBe("DL");
    expect(layout.rows).toBe(2);
    expect(layout.listBelowBar).toBe(true);
    expect(layout.zoom).toBe("css");
    expect(layout.search).toBe(DEFAULT_SEARCH_ENGINE);
    expect(layout.mentionsComment).toBe(false);
  } finally {
    await browser.close();
  }
}, 20_000);
