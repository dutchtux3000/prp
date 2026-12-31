import { changeSelection, readSelection } from "./selection";
import { dirname, join } from "node:path";
import type {
  Browser,
  BrowserContext,
  BrowserType,
  CDPSession,
  Dialog,
  Download,
  FileChooser,
  Page,
  Route,
} from "playwright";
import { basicRealm } from "./auth";
import { pickerScript } from "./pickers";
import { findRendered } from "./search";
import { pngSize } from "./png";
import { PINNED_CHROMIUM } from "./runtime";
import { mapLength, mapSpan, mapToRender, renderViewport, scalePng } from "./zoom-render";

let chromiumType: BrowserType | undefined;

async function chromiumLauncher(): Promise<BrowserType> {
  if (chromiumType) return chromiumType;
  try {
    const playwright = await import("playwright");
    chromiumType = playwright.chromium;
    return chromiumType;
  } catch (error) {
    if (!import.meta.dir.startsWith("/$bunfs")) throw error;
    const runtime = join(dirname(process.execPath), "playwright-core");
    const detail = error instanceof Error ? error.message : "import failed";
    const flat = detail.replace(/\s+/g, " ").trim().slice(0, 300);
    throw new Error(`Flashwright runtime is missing beside the executable (${runtime}). ${flat}`);
  }
}

const NAV_TIMEOUT_MS = 15_000;
const STOP_SETTLE_MS = 2_000;

export class NavigationStopped extends Error {
  constructor() {
    super("navigation stopped");
    this.name = "NavigationStopped";
  }
}

export function isNavigationStopped(error: unknown): boolean {
  return error instanceof NavigationStopped;
}

// The headless shell's own client hints, with HeadlessChrome renamed to Google Chrome.
const CHROME_GREASE = { brand: "Not/A)Brand", version: "8" };
const CHROME_GREASE_FULL = { brand: "Not/A)Brand", version: "8.0.0.0" };

export function chromeUserAgent(version: string): string {
  if (process.platform === "darwin") {
    return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`;
  }
  if (process.platform === "win32") {
    return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`;
  }
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  return `Mozilla/5.0 (X11; Linux ${arch}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`;
}

function chromeUserAgentMetadata(version: string) {
  const major = version.split(".")[0] || version;
  const platform = process.platform === "darwin" ? "macOS" : process.platform === "win32" ? "Windows" : "Linux";
  return {
    brands: [{ brand: "Google Chrome", version: major }, CHROME_GREASE, { brand: "Chromium", version: major }],
    fullVersionList: [{ brand: "Google Chrome", version }, CHROME_GREASE_FULL, { brand: "Chromium", version }],
    fullVersion: version,
    platform,
    platformVersion: "",
    architecture: process.arch === "arm64" ? "arm" : "x86",
    model: "",
    mobile: false,
    bitness: "64",
    wow64: false,
    formFactors: ["Desktop"],
  };
}

const KEYS: Record<string, string> = {
  enter: "Enter",
  backspace: "Backspace",
  tab: "Tab",
  escape: "Escape",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  pageup: "PageUp",
  pagedown: "PageDown",
  home: "Home",
  end: "End",
  delete: "Delete",
  space: "Space",
};

const MODIFIER_KEYS: Record<string, string> = {
  shift: "Shift",
  ctrl: "Control",
  alt: "Alt",
  meta: "Meta",
};

function playwrightKey(name: string): string | null {
  if (Object.prototype.hasOwnProperty.call(KEYS, name)) return KEYS[name] ?? null;
  if (Object.prototype.hasOwnProperty.call(MODIFIER_KEYS, name)) return MODIFIER_KEYS[name] ?? null;
  if (/^[a-z0-9]$/.test(name)) return name;
  return null;
}

export function isKnownKey(name: string): boolean {
  return playwrightKey(name) !== null;
}

function buttonName(button: number): "left" | "middle" | "right" {
  if (button === 3) return "right";
  if (button === 2) return "middle";
  return "left";
}

async function watchPageChanges(context: BrowserContext, report: (page: Page) => void): Promise<void> {
  await context.exposeBinding("prpReportChange", (source) => {
    report(source.page);
  });
  const install = () => {
    const host = window as Window & {
      prpReportChange?: () => void;
      prpWatching?: boolean;
      prpSuppressChanges?: boolean;
    };
    if (host.prpWatching) return;
    host.prpWatching = true;
    let scheduled = false;
    const reportChange = () => {
      // Screenshots set this while they write caret-color. That write is not a page change.
      if (host.prpSuppressChanges) return;
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        host.prpReportChange?.();
      });
    };
    const watch = () => {
      const root = document.documentElement;
      if (!root) return;
      new MutationObserver(reportChange).observe(root, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watch, { once: true });
    else watch();
  };
  await context.addInitScript(install);
  // A resumed context can already have loaded documents in every tab.
  await Promise.all(
    context.pages().flatMap((page) =>
      page.frames().map(async (frame) => {
        try {
          await frame.evaluate(install);
        } catch (error) {
          if (!frame.isDetached() && !page.isClosed()) throw error;
        }
      }),
    ),
  );
}

export type MappedArea = {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  type: string;
  href?: string;
};

export type Capture = {
  url: string;
  title: string;
  canBack: number;
  canForward: number;
  contentWidth: number;
  contentHeight: number;
  scrollable: number;
  scrollX: number;
  scrollY: number;
  png: Uint8Array;
  width: number;
  height: number;
  areas: MappedArea[];
  selectionLength?: number;
  focus: number | "none";
};

type PageModel = {
  contentWidth: number;
  contentHeight: number;
  scrollable: number;
  scrollX: number;
  scrollY: number;
  areas: MappedArea[];
  focus: number | "none";
};

function allowedTarget(target: string): boolean {
  if (target === "about:blank") return true;
  try {
    const url = new URL(target);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export class BrowserPool {
  private browser: Browser | null = null;

  constructor(private readonly renderZoom = false) {}

  async start(): Promise<void> {
    let browser: Browser;
    try {
      const chromium = await chromiumLauncher();
      browser = await chromium.launch({
        headless: true,
        chromiumSandbox: true,
        args: ["--disable-blink-features=AutomationControlled"],
      });
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Flashwright runtime")) throw error;
      const detail = error instanceof Error ? error.message : "launch failed";
      const flat = detail
        .split("\n")
        .map((line) => line.replace(/[╔╗╚╝║═]/g, "").trim())
        .filter((line) => line.length > 0)
        .slice(0, 4)
        .join(" ");
      throw new Error(`Chromium ${PINNED_CHROMIUM} is missing or could not start. ${flat}`);
    }
    const version = browser.version();
    if (!version.includes(PINNED_CHROMIUM)) {
      await browser.close();
      throw new Error(`Chromium ${version} is not the pinned ${PINNED_CHROMIUM}`);
    }
    this.browser = browser;
  }

  get ready(): boolean {
    return this.browser?.isConnected() ?? false;
  }

  /** User agent string configured on every session context. */
  userAgent(): string {
    const browser = this.browser;
    if (!browser) return "unavailable";
    return chromeUserAgent(browser.version());
  }

  async open(
    width: number,
    height: number,
    scale: number,
    hooks: SessionHooks,
    watchChanges: boolean,
    authenticate: boolean,
    darkMode = false,
  ): Promise<RemoteSession> {
    if (!this.browser) throw new Error("browser is not running");
    return RemoteSession.open(
      this.browser,
      width,
      height,
      scale,
      hooks,
      watchChanges,
      authenticate,
      this.renderZoom,
      darkMode,
    );
  }

  /**
   * Open a page that is not part of any session, screenshot one viewport, and close it.
   * `deviceScaleFactor` stays 1, so the PNG is one pixel per requested pixel.
   */
  async captureUrl(url: string, width: number, height: number, darkMode = false): Promise<Uint8Array> {
    if (!this.browser) throw new Error("browser is not running");
    const context = await this.browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      colorScheme: darkMode ? "dark" : "light",
      reducedMotion: "reduce",
      userAgent: chromeUserAgent(this.browser.version()),
    });
    try {
      const page = await context.newPage();
      await page.goto(url, { waitUntil: "load", timeout: NAV_TIMEOUT_MS });
      return new Uint8Array(
        await page.screenshot({
          type: "png",
          animations: "disabled",
          caret: "hide",
          scale: "device",
        }),
      );
    } finally {
      await context.close();
    }
  }

  async stop(): Promise<void> {
    const browser = this.browser;
    this.browser = null;
    await browser?.close();
  }
}

export type SessionHooks = {
  onDownload: (pageId: number, download: Download) => void;
  onFileChooser: (pageId: number, chooser: FileChooser) => void;
  onDialog: (pageId: number, dialog: Dialog) => Promise<void>;
  onBasicChallenge: (pageId: number, origin: string, realm: string) => Promise<string | null>;
  onForeignPage: (page: Page, openerId: number | null) => void;
  onBrowserClosed: (pageId: number) => void;
  onPageChanged: (pageId: number) => void;
};

type PageSlot = {
  id: number;
  page: Page;
  closing: boolean;
  /** Viewport the client asked for. Frames and input use this grid. */
  viewWidth: number;
  viewHeight: number;
  /** Browser viewport. Differs from the frame while render zoom is on. */
  renderWidth: number;
  renderHeight: number;
};

export class RemoteSession {
  private context: BrowserContext | null = null;
  private scale = 1;
  private closed = false;
  private creating = 0;
  private nextId = 0;
  private readonly slots = new Map<number, PageSlot>();
  // Pages created by this session. `newPage()` emits the context page event
  // before its promise resolves, and a late event must not be adopted twice.
  private readonly owned = new WeakSet<Page>();
  private readonly credentials = new Map<string, string>();
  private interactionWaits = 0;
  private routeActive = 0;
  private routeWaiters: Array<() => void> = [];
  private watching = false;
  private navTimer: ReturnType<typeof setTimeout> | null = null;
  private navReject: ((error: Error) => void) | null = null;
  private navGeneration = 0;
  private navPageId: number | null = null;
  private readonly loads = new Map<number, AbortController>();
  private readonly navCounts = new Map<number, number>();
  private readonly identityClients = new WeakMap<Page, CDPSession>();

  private constructor(
    private readonly browser: Browser,
    private hooks: SessionHooks,
    private watchChanges: boolean,
    private authenticate: boolean,
    private readonly renderZoom: boolean,
    private readonly initialDarkMode: boolean,
  ) {
    this.darkMode = initialDarkMode;
  }

  private darkMode: boolean;

  static async open(
    browser: Browser,
    width: number,
    height: number,
    scale: number,
    hooks: SessionHooks,
    watchChanges: boolean,
    authenticate: boolean,
    renderZoom = false,
    darkMode = false,
  ): Promise<RemoteSession> {
    const session = new RemoteSession(browser, hooks, watchChanges, authenticate, renderZoom, darkMode);
    try {
      await session.attach(width, height, scale);
      await session.createPage(width, height);
      return session;
    } catch (error) {
      await session.close();
      throw error;
    }
  }

  get viewportScale(): number {
    return this.scale;
  }

  setHooks(hooks: SessionHooks): void {
    this.hooks = hooks;
  }

  setAuthenticate(enabled: boolean): void {
    this.authenticate = enabled;
    if (!enabled) this.credentials.clear();
  }

  setWatch(enabled: boolean): void {
    this.watchChanges = enabled;
  }

  /** Mark this context so a later request to the PRP origin can find the session. */
  async tagSession(id: string, origin: string, cookieName: string): Promise<void> {
    const context = this.context;
    if (!context || this.closed) return;
    await context.addCookies([
      {
        name: cookieName,
        value: id,
        url: `${origin}/`,
        httpOnly: true,
        secure: origin.startsWith("https:"),
        sameSite: "Lax",
      },
    ]);
  }

  async ensureWatch(): Promise<void> {
    if (this.watching || !this.context) return;
    this.watching = true;
    try {
      await watchPageChanges(this.context, (page) => this.reportChange(page));
    } catch (error) {
      this.watching = false;
      throw error;
    }
  }

  has(id: number): boolean {
    return this.slots.has(id);
  }

  url(id: number): string {
    return this.slots.get(id)?.page.url() ?? "about:blank";
  }

  async createPage(width: number, height: number): Promise<number> {
    const page = await this.spawn();
    const slot = this.bind(page, this.nextId++);
    await this.place(slot, width, height);
    return slot.id;
  }

  async adopt(page: Page, width: number, height: number): Promise<number> {
    this.owned.add(page);
    const slot = this.bind(page, this.nextId++);
    await this.place(slot, width, height);
    return slot.id;
  }

  async setDarkMode(enabled: boolean): Promise<void> {
    if (this.darkMode === enabled) return;
    for (const slot of this.slots.values()) {
      if (slot.closing || slot.page.isClosed()) continue;
      await slot.page.emulateMedia({ colorScheme: enabled ? "dark" : "light" });
    }
    this.darkMode = enabled;
  }

  async setZoom(scale: number): Promise<void> {
    this.scale = scale;
    for (const slot of this.slots.values()) {
      if (slot.closing || slot.page.isClosed()) continue;
      if (this.renderZoom) await this.applyRenderViewport(slot);
      else await this.applyZoom(slot.page, scale);
    }
  }

  async dismiss(page: Page): Promise<void> {
    this.owned.add(page);
    await page.close().catch(() => {});
  }

  async popupUrl(page: Page): Promise<string> {
    if (page.isClosed()) return "about:blank";
    if (page.url() !== "about:blank") return page.url();
    await page.waitForURL((url) => url.href !== "about:blank", { timeout: 5_000 }).catch(() => {});
    return page.isClosed() ? "about:blank" : page.url();
  }

  async closePage(id: number): Promise<void> {
    const slot = this.slots.get(id);
    if (!slot) return;
    slot.closing = true;
    this.slots.delete(id);
    this.navCounts.delete(id);
    this.loads.get(id)?.abort();
    this.loads.delete(id);
    await slot.page.close().catch(() => {});
  }

  beginLoad(id: number): AbortSignal {
    const controller = new AbortController();
    this.loads.set(id, controller);
    return controller.signal;
  }

  finishLoad(id: number): void {
    this.loads.delete(id);
  }

  hasLoad(id: number): boolean {
    return this.loads.has(id);
  }

  // Tell Chromium to stop, then abort the server-side wait for this page.
  stopLoading(id: number): void {
    const slot = this.slots.get(id);
    if (slot && !slot.page.isClosed()) {
      const client = this.identityClients.get(slot.page);
      if (client) void client.send("Page.stopLoading").catch(() => {});
      else void slot.page.evaluate(() => window.stop()).catch(() => {});
    }
    this.loads.get(id)?.abort();
    if (this.navPageId !== id) return;
    const reject = this.navReject;
    this.navReject = null;
    this.clearNavTimer();
    reject?.(new NavigationStopped());
  }

  async goto(id: number, url: string): Promise<void> {
    await this.withNavTimeout(id, () => this.page(id).goto(url, { waitUntil: "load", timeout: 0 }));
  }

  async back(id: number): Promise<void> {
    await this.withNavTimeout(id, () => this.page(id).goBack({ waitUntil: "load", timeout: 0 }));
  }

  async forward(id: number): Promise<void> {
    await this.withNavTimeout(id, () => this.page(id).goForward({ waitUntil: "load", timeout: 0 }));
  }

  async reload(id: number): Promise<void> {
    await this.withNavTimeout(id, () => this.page(id).reload({ waitUntil: "load", timeout: 0 }));
  }

  mainNavCount(id: number): number {
    return this.navCounts.get(id) ?? 0;
  }

  // Poll without a CDP command. A screenshot or load-state wait before the
  // document commits keeps the new page from replacing the previous frame.
  async waitForNewerNav(id: number, seen: number): Promise<void> {
    const signal = this.loads.get(id)?.signal;
    const deadline = Date.now() + NAV_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new NavigationStopped();
      const slot = this.slots.get(id);
      if (!slot || slot.page.isClosed() || this.closed) return;
      if ((this.navCounts.get(id) ?? 0) > seen) {
        await this.raceSignal(
          signal,
          slot.page.waitForLoadState("load", { timeout: NAV_TIMEOUT_MS }).catch(() => {}),
        );
        if (signal?.aborted) throw new NavigationStopped();
        return;
      }
      await this.delay(10, signal);
    }
  }

  async resize(id: number, width: number, height: number): Promise<void> {
    const slot = this.slots.get(id);
    if (!slot || slot.page.isClosed()) throw new Error("unknown page");
    if (this.renderZoom) {
      await this.place(slot, width, height);
      return;
    }
    slot.viewWidth = width;
    slot.viewHeight = height;
    slot.renderWidth = width;
    slot.renderHeight = height;
    await slot.page.setViewportSize({ width, height });
  }

  async wheel(id: number, x: number, y: number, deltaX: number, deltaY: number): Promise<void> {
    const page = this.page(id);
    const point = this.renderPoint(id, x, y);
    const slot = this.slots.get(id)!;
    if (this.renderZoom) {
      deltaX *= slot.renderWidth / slot.viewWidth;
      deltaY *= slot.renderHeight / slot.viewHeight;
    }
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(deltaX, deltaY);
    // Wheel dispatch returns before Chromium commits the scroll to the next frame.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
  }

  async scrollTo(id: number, x: number, y: number): Promise<void> {
    const point = this.renderScroll(id, x, y);
    await this.page(id).evaluate(({ x, y }) => {
      const root = document.documentElement;
      const maxX = Math.max(0, root.scrollWidth - window.innerWidth);
      const maxY = Math.max(0, root.scrollHeight - window.innerHeight);
      const nextX = Math.min(Math.max(0, x), maxX);
      const nextY = Math.min(Math.max(0, y), maxY);
      window.scrollTo(nextX, nextY);
    }, point);
  }

  async find(id: number, query: string, index: number): Promise<{ total: number; index: number }> {
    const page = this.slots.get(id)?.page;
    if (!page || page.isClosed()) return { total: 0, index: 0 };
    return page.evaluate(findRendered, { query, index });
  }

  async clearFind(id: number): Promise<void> {
    await this.find(id, "", 0);
  }

  async move(id: number, x: number, y: number, modifiers: readonly string[]): Promise<void> {
    const page = this.page(id);
    const point = this.renderPoint(id, x, y);
    await this.withModifiers(page, modifiers, async () => {
      await page.mouse.move(point.x, point.y, { steps: 1 });
    });
  }

  async down(
    id: number,
    x: number,
    y: number,
    button: number,
    count: number,
    modifiers: readonly string[],
  ): Promise<void> {
    const page = this.page(id);
    const point = this.renderPoint(id, x, y);
    await this.withModifiers(page, modifiers, async () => {
      await page.mouse.move(point.x, point.y, { steps: 1 });
      await page.mouse.down({ button: buttonName(button), clickCount: count });
    });
  }

  async up(
    id: number,
    x: number,
    y: number,
    button: number,
    count: number,
    modifiers: readonly string[],
  ): Promise<void> {
    const page = this.page(id);
    const point = this.renderPoint(id, x, y);
    await this.pointerAction(page, modifiers, async () => {
      await page.mouse.move(point.x, point.y, { steps: 1 });
      await page.mouse.up({ button: buttonName(button), clickCount: count });
    });
  }

  async click(
    id: number,
    x: number,
    y: number,
    button: number,
    count: number,
    modifiers: readonly string[],
  ): Promise<void> {
    const page = this.page(id);
    const point = this.renderPoint(id, x, y);
    await this.pointerAction(page, modifiers, async () => {
      await page.mouse.click(point.x, point.y, { button: buttonName(button), clickCount: count });
    });
  }

  async settle(id: number): Promise<void> {
    const page = this.slots.get(id)?.page;
    if (!page || page.isClosed()) return;
    const signal = this.loads.get(id)?.signal;
    if (signal?.aborted) throw new NavigationStopped();
    await this.raceSignal(
      signal,
      page.waitForLoadState("load", { timeout: 3_000 }).catch(() => {}),
    );
    if (signal?.aborted) throw new NavigationStopped();
  }

  // True when this action dispatched a document load. The listener is attached
  // before the action, so a load that finishes inside goto or settle counts.
  async withLoad(id: number, action: () => Promise<void>): Promise<boolean> {
    const page = this.slots.get(id)?.page;
    if (!page || page.isClosed()) {
      await action();
      return false;
    }
    let loaded = false;
    const onLoad = () => {
      loaded = true;
    };
    const signal = this.loads.get(id)?.signal;
    page.on("load", onLoad);
    try {
      await this.raceSignal(signal, action());
      if (signal?.aborted) throw new NavigationStopped();
      if (!loaded && !page.isClosed()) {
        const pending = await page.evaluate(() => document.readyState !== "complete").catch(() => false);
        if (pending) {
          await this.raceSignal(
            signal,
            page.waitForLoadState("load", { timeout: NAV_TIMEOUT_MS }).catch(() => {}),
          );
          if (signal?.aborted) throw new NavigationStopped();
          loaded = await page.evaluate(() => document.readyState === "complete").catch(() => false);
        }
      }
    } finally {
      page.off("load", onLoad);
    }
    return loaded;
  }

  async type(id: number, text: string): Promise<void> {
    await this.page(id).keyboard.insertText(text);
  }

  async press(id: number, name: string, modifiers: readonly string[]): Promise<void> {
    const key = playwrightKey(name);
    if (!key) throw new Error("unknown key");
    const page = this.page(id);
    await this.withModifiers(page, modifiers, async () => {
      await page.keyboard.press(key);
    });
  }

  private async holdModifiers(page: Page, modifiers: readonly string[]): Promise<void> {
    for (const name of modifiers) {
      const key = MODIFIER_KEYS[name];
      if (key) await page.keyboard.down(key);
    }
  }

  private async releaseModifiers(page: Page, modifiers: readonly string[]): Promise<void> {
    if (page.isClosed()) return;
    for (const name of [...modifiers].reverse()) {
      const key = MODIFIER_KEYS[name];
      if (!key) continue;
      await page.keyboard.up(key).catch(() => {});
    }
  }

  private async withModifiers(page: Page, modifiers: readonly string[], action: () => Promise<void>): Promise<void> {
    await this.holdModifiers(page, modifiers);
    try {
      await action();
    } finally {
      await this.releaseModifiers(page, modifiers);
    }
  }

  // The document route is delivered only while no CDP command is in flight.
  // Idle here until that handler starts, then let it finish before settle
  // takes another screenshot. A page command in between leaves the link unfollowed.
  // Modifier keys stay down through that wait and are released after it.
  private async pointerAction(page: Page, modifiers: readonly string[], action: () => Promise<void>): Promise<void> {
    const before = page.url();
    let requested = false;
    const onRequest = () => {
      requested = true;
    };
    page.on("request", onRequest);
    try {
      await this.holdModifiers(page, modifiers);
      await action();
      const deadline = Date.now() + 1_000;
      const idleLimit = Date.now() + 50;
      while (Date.now() < deadline) {
        if (page.isClosed()) return;
        if (this.routeActive > 0 || page.url() !== before) break;
        if (!requested && Date.now() >= idleLimit) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await this.waitForRoutes();
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (page.isClosed() || message.includes("Download is starting")) return;
      throw error;
    } finally {
      page.off("request", onRequest);
      await this.releaseModifiers(page, modifiers);
    }
  }

  async selectedText(id: number, limit: number): Promise<string | null> {
    const result = await this.page(id).evaluate(readSelection, limit);
    if (result.length > limit) return null;
    return result.text ?? "";
  }

  async changeSelection(id: number, action: "all" | "document" | "clear"): Promise<void> {
    await this.page(id).evaluate(changeSelection, action);
  }

  async capture(id: number, selection = false): Promise<Capture> {
    const page = this.page(id);
    const model = await this.readModel(page);
    const history = await this.historyFlags(page);
    const suppress = this.watchChanges;
    if (suppress) await this.setChangeSuppress(page, true);
    let png: Uint8Array;
    try {
      png = new Uint8Array(
        await page.screenshot({
          type: "png",
          animations: "disabled",
          caret: "hide",
          scale: "device",
        }),
      );
    } finally {
      if (suppress) await this.setChangeSuppress(page, false);
    }
    const presented = this.presentCapture(id, png, model);
    const title = await page.title();
    return {
      url: page.url(),
      title,
      canBack: history.canBack,
      canForward: history.canForward,
      contentWidth: presented.model.contentWidth,
      contentHeight: presented.model.contentHeight,
      scrollable: presented.model.scrollable,
      scrollX: presented.model.scrollX,
      scrollY: presented.model.scrollY,
      png: presented.png,
      width: presented.width,
      height: presented.height,
      areas: presented.model.areas,
      selectionLength: selection ? (await page.evaluate(readSelection, -1)).length : undefined,
      focus: presented.model.focus,
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const controller of this.loads.values()) controller.abort();
    this.loads.clear();
    const reject = this.navReject;
    this.clearNavTimer();
    this.navReject = null;
    reject?.(new Error("navigation timed out"));
    for (const slot of this.slots.values()) slot.closing = true;
    this.slots.clear();
    this.navCounts.clear();
    await this.waitForRoutes();
    await this.context?.close().catch(() => {});
    this.context = null;
    this.credentials.clear();
  }

  private noteRoute(work: Promise<unknown>): void {
    this.routeActive += 1;
    void work.finally(() => {
      this.routeActive -= 1;
      if (this.routeActive === 0) {
        const waiters = this.routeWaiters;
        this.routeWaiters = [];
        for (const waiter of waiters) waiter();
      }
    });
  }

  private async waitForRoutes(): Promise<void> {
    if (this.routeActive === 0) return;
    await new Promise<void>((resolve) => {
      this.routeWaiters.push(resolve);
    });
  }

  private async handleRoute(route: Route): Promise<void> {
    try {
      if (allowedTarget(route.request().url())) await route.continue();
      else await route.abort();
    } catch {
      await route.abort().catch(() => {});
    }
  }

  // Inspect each document hop in Chromium. A header override applies to just
  // one request, so even a redirect after successful sign-in gets a fresh check.
  private async watchDocuments(page: Page, client: CDPSession): Promise<void> {
    const attempts = new Map<string, string>();
    const retries = new Map<string, { url: string; header: string }>();
    client.on("Fetch.requestPaused", (event) => {
      const { requestId, request, responseStatusCode, redirectedRequestId } = event;
      const proceed = () => client.send("Fetch.continueRequest", { requestId });
      const handle = async () => {
        if (!this.authenticate || this.closed) return proceed();
        const origin = new URL(request.url).origin;
        if (responseStatusCode === undefined && !event.responseErrorReason) {
          const retry = redirectedRequestId && retries.get(redirectedRequestId);
          if (redirectedRequestId) retries.delete(redirectedRequestId);
          const header = retry && retry.url === request.url ? retry.header : this.credentials.get(origin);
          if (!header) return proceed();
          attempts.set(requestId, header);
          const headers = Object.entries(request.headers)
            .filter(([name]) => name.toLowerCase() !== "authorization")
            .map(([name, value]) => ({ name, value: String(value) }));
          headers.push({ name: "Authorization", value: header });
          return client.send("Fetch.continueRequest", { requestId, headers });
        }

        const sent = attempts.get(requestId);
        attempts.delete(requestId);
        if (sent) {
          if (responseStatusCode === 401) {
            if (this.credentials.get(origin) === sent) this.credentials.delete(origin);
          } else if (responseStatusCode !== undefined && responseStatusCode < 400) {
            this.credentials.set(origin, sent);
          }
          return proceed();
        }
        if (responseStatusCode !== 401) return proceed();
        const realm = event.responseHeaders
          ?.filter(({ name }) => name.toLowerCase() === "www-authenticate")
          .map(({ value }) => basicRealm(value))
          .find((value) => value !== null);
        const pageId = this.idOf(page);
        if (realm == null || pageId === null) return proceed();

        this.interactionWaits++;
        this.clearNavTimer();
        let header: string | null;
        try {
          header = await this.hooks.onBasicChallenge(pageId, origin, realm);
        } finally {
          this.interactionWaits--;
          this.armNavTimer();
        }
        if (!header || this.closed || !this.authenticate) return proceed();
        // An internal 307 keeps Chromium's original method, body, cookies and
        // navigation history. Only its immediate same-URL successor can retry.
        retries.set(requestId, { url: request.url, header });
        return client.send("Fetch.fulfillRequest", {
          requestId,
          responseCode: 307,
          responseHeaders: [
            { name: "Location", value: request.url },
            { name: "Content-Length", value: "0" },
            { name: "Cache-Control", value: "no-store" },
          ],
          body: "",
        });
      };
      this.noteRoute(
        handle().catch(async () => {
          attempts.delete(requestId);
          retries.delete(requestId);
          await client.send("Fetch.failRequest", { requestId, errorReason: "Failed" }).catch(() => {});
        }),
      );
    });
    await client.send("Fetch.enable", {
      patterns: [
        { urlPattern: "http*://*", resourceType: "Document", requestStage: "Request" },
        { urlPattern: "http*://*", resourceType: "Document", requestStage: "Response" },
      ],
    });
  }

  private async attach(width: number, height: number, scale: number): Promise<void> {
    this.watching = false;
    const context = await this.browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      acceptDownloads: true,
      colorScheme: this.initialDarkMode ? "dark" : "light",
      reducedMotion: "reduce",
      userAgent: chromeUserAgent(this.browser.version()),
    });
    // Select, color, and date popups are not hit targets for CDP input.
    await context.addInitScript({ content: pickerScript() });
    await context.route("**/*", (route) => {
      const pending = this.handleRoute(route);
      this.noteRoute(pending);
      return pending;
    });
    context.on("page", (page) => void this.observe(page));
    this.context = context;
    this.scale = scale;
    if (this.watchChanges) await this.ensureWatch();
  }

  private reportChange(page: Page): void {
    const id = this.idOf(page);
    if (id === null || this.closed) return;
    this.hooks.onPageChanged(id);
  }

  private async applyZoom(page: Page, scale: number): Promise<void> {
    const zoom = String(scale);
    await page.addInitScript((value: string) => {
      const apply = () => {
        const root = document.documentElement;
        if (root) root.style.zoom = value;
      };
      apply();
      document.addEventListener("DOMContentLoaded", apply);
    }, zoom);
    if (page.isClosed()) return;
    await page
      .evaluate((value: string) => {
        const root = document.documentElement;
        if (root) root.style.zoom = value;
      }, zoom)
      .catch(() => {});
  }

  private async spawn(): Promise<Page> {
    const context = this.context;
    if (!context) throw new Error("browser context is closed");
    this.creating += 1;
    try {
      const page = await context.newPage();
      this.owned.add(page);
      await this.applyChromeIdentity(page);
      return page;
    } finally {
      this.creating -= 1;
    }
  }

  private async applyChromeIdentity(page: Page): Promise<void> {
    if (page.isClosed()) return;
    let client = this.identityClients.get(page);
    if (!client) {
      client = await page.context().newCDPSession(page);
      this.identityClients.set(page, client);
      await this.watchDocuments(page, client);
    }
    const version = this.browser.version();
    await client.send("Emulation.setUserAgentOverride", {
      userAgent: chromeUserAgent(version),
      userAgentMetadata: chromeUserAgentMetadata(version),
    });
  }

  private async observe(page: Page): Promise<void> {
    if (!(this.creating > 0 || this.owned.has(page))) void this.applyChromeIdentity(page).catch(() => {});
    if (this.closed || this.creating > 0 || this.owned.has(page) || this.idOf(page) !== null) return;
    const opener = await page.opener().catch(() => null);
    if (this.closed || page.isClosed()) return;
    this.hooks.onForeignPage(page, opener ? this.idOf(opener) : null);
  }

  private async place(slot: PageSlot, width: number, height: number): Promise<void> {
    // New tabs and popups inherit the context's original scheme, even after a live change.
    if (this.darkMode !== this.initialDarkMode && !slot.page.isClosed()) {
      await slot.page.emulateMedia({ colorScheme: this.darkMode ? "dark" : "light" });
    }
    slot.viewWidth = width;
    slot.viewHeight = height;
    if (this.renderZoom) {
      await this.applyRenderViewport(slot);
      return;
    }
    slot.renderWidth = width;
    slot.renderHeight = height;
    if (slot.page.isClosed()) return;
    await slot.page.setViewportSize({ width, height });
    await this.applyZoom(slot.page, this.scale);
  }

  private async applyRenderViewport(slot: PageSlot): Promise<void> {
    const next = renderViewport(slot.viewWidth, slot.viewHeight, this.scale);
    const changed = next.width !== slot.renderWidth || next.height !== slot.renderHeight;
    slot.renderWidth = next.width;
    slot.renderHeight = next.height;
    if (slot.page.isClosed()) return;
    await slot.page.setViewportSize({ width: next.width, height: next.height });
    if (changed && (next.width !== slot.viewWidth || next.height !== slot.viewHeight)) {
      console.info(
        `prp render zoom ${this.scale} page ${slot.id} ${next.width}x${next.height} frame ${slot.viewWidth}x${slot.viewHeight}`,
      );
    }
  }

  private renderPoint(id: number, x: number, y: number): { x: number; y: number } {
    if (!this.renderZoom) return { x, y };
    const slot = this.slots.get(id);
    if (!slot || slot.viewWidth < 1 || slot.viewHeight < 1 || slot.renderWidth < 1 || slot.renderHeight < 1) {
      return { x, y };
    }
    return {
      x: mapToRender(x, slot.viewWidth, slot.renderWidth),
      y: mapToRender(y, slot.viewHeight, slot.renderHeight),
    };
  }

  private renderScroll(id: number, x: number, y: number): { x: number; y: number } {
    if (!this.renderZoom) return { x, y };
    const slot = this.slots.get(id);
    if (!slot || slot.viewWidth < 1 || slot.viewHeight < 1) return { x, y };
    return {
      x: mapLength(x, slot.viewWidth, slot.renderWidth),
      y: mapLength(y, slot.viewHeight, slot.renderHeight),
    };
  }

  private presentCapture(
    id: number,
    png: Uint8Array,
    model: PageModel,
  ): { png: Uint8Array; width: number; height: number; model: PageModel } {
    const size = pngSize(png);
    if (!this.renderZoom) return { png, width: size.width, height: size.height, model };
    const slot = this.slots.get(id);
    if (!slot || slot.viewWidth < 1 || slot.viewHeight < 1)
      return { png, width: size.width, height: size.height, model };
    if (size.width === slot.viewWidth && size.height === slot.viewHeight) {
      return { png, width: size.width, height: size.height, model };
    }
    return {
      png: scalePng(png, slot.viewWidth, slot.viewHeight),
      width: slot.viewWidth,
      height: slot.viewHeight,
      model: this.scaleModel(model, size.width, size.height, slot.viewWidth, slot.viewHeight),
    };
  }

  private scaleModel(
    model: PageModel,
    fromWidth: number,
    fromHeight: number,
    toWidth: number,
    toHeight: number,
  ): PageModel {
    const areas: MappedArea[] = [];
    let focus: number | "none" = "none";
    for (const area of model.areas) {
      const x = mapSpan(area.x, area.w, fromWidth, toWidth);
      const y = mapSpan(area.y, area.h, fromHeight, toHeight);
      if (x.length < 1 || y.length < 1) continue;
      const id = areas.length;
      if (model.focus === area.id) focus = id;
      const next: MappedArea = { id, x: x.start, y: y.start, w: x.length, h: y.length, type: area.type };
      if (area.href) next.href = area.href;
      areas.push(next);
    }
    return {
      contentWidth: mapLength(model.contentWidth, fromWidth, toWidth),
      contentHeight: mapLength(model.contentHeight, fromHeight, toHeight),
      scrollable: model.scrollable,
      scrollX: mapLength(model.scrollX, fromWidth, toWidth),
      scrollY: mapLength(model.scrollY, fromHeight, toHeight),
      areas,
      focus,
    };
  }

  private bind(page: Page, id: number): PageSlot {
    const slot: PageSlot = {
      id,
      page,
      closing: false,
      viewWidth: 0,
      viewHeight: 0,
      renderWidth: 0,
      renderHeight: 0,
    };
    this.slots.set(id, slot);
    page.setDefaultTimeout(15_000);
    page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);
    page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame()) return;
      this.navCounts.set(id, (this.navCounts.get(id) ?? 0) + 1);
    });
    page.on("dialog", (dialog) => {
      this.interactionWaits++;
      this.clearNavTimer();
      void this.hooks
        .onDialog(id, dialog)
        .catch(() => {
          // The page can disappear while the user is answering.
          return dialog.dismiss().catch(() => {});
        })
        .finally(() => {
          this.interactionWaits--;
          this.armNavTimer();
        });
    });
    page.on("download", (download) => {
      try {
        this.hooks.onDownload(id, download);
      } catch (error) {
        console.error("prp download failed", error instanceof Error ? error.message : "error");
        void download.cancel().catch(() => {});
      }
    });
    page.on("filechooser", (chooser) => {
      try {
        this.hooks.onFileChooser(id, chooser);
      } catch (error) {
        console.error("prp upload failed", error instanceof Error ? error.message : "error");
        void chooser.setFiles([]).catch(() => {});
      }
    });
    page.on("close", () => {
      const current = this.slots.get(id);
      if (!current || current.closing || this.closed) return;
      this.slots.delete(id);
      this.navCounts.delete(id);
      this.hooks.onBrowserClosed(id);
    });
    return slot;
  }

  private armNavTimer(): void {
    if (!this.navReject || this.navTimer !== null || this.interactionWaits > 0) return;
    const generation = this.navGeneration;
    this.navTimer = setTimeout(() => {
      if (generation !== this.navGeneration) return;
      this.navTimer = null;
      const reject = this.navReject;
      this.navReject = null;
      reject?.(new Error("navigation timed out"));
    }, NAV_TIMEOUT_MS);
  }

  private clearNavTimer(): void {
    this.navGeneration += 1;
    if (this.navTimer !== null) clearTimeout(this.navTimer);
    this.navTimer = null;
  }

  // Playwright's own timeout stays off (timeout 0) so only this timer runs.
  // Pause it while a Basic challenge or dialog is pending. A stop ends the race and
  // then waits briefly for Chromium so the snapshot is not taken mid-commit.
  private async withNavTimeout(pageId: number, work: () => Promise<unknown>): Promise<void> {
    const signal = this.loads.get(pageId)?.signal;
    if (signal?.aborted) throw new NavigationStopped();
    let rejectTimer: ((error: Error) => void) | null = null;
    const timed = new Promise<never>((_, reject) => {
      rejectTimer = reject;
    });
    this.navPageId = pageId;
    this.navReject = (error) => rejectTimer?.(error);
    this.armNavTimer();
    const pending = Promise.resolve().then(work);
    void pending.catch(() => {});
    const racers: Array<Promise<unknown>> = [pending, timed];
    if (signal) racers.push(this.abortPromise(signal));
    let stopped = signal?.aborted === true;
    try {
      await Promise.race(racers);
    } catch (error) {
      if (signal?.aborted || isNavigationStopped(error)) stopped = true;
      else throw error;
    } finally {
      this.clearNavTimer();
      this.navReject = null;
      if (this.navPageId === pageId) this.navPageId = null;
    }
    if (!stopped && !signal?.aborted) return;
    await Promise.race([pending.catch(() => {}), this.delay(STOP_SETTLE_MS)]);
    throw new NavigationStopped();
  }

  private abortPromise(signal: AbortSignal): Promise<never> {
    if (signal.aborted) return Promise.reject(new NavigationStopped());
    return new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(new NavigationStopped()), { once: true });
    });
  }

  private raceSignal<T>(signal: AbortSignal | undefined, work: Promise<T>): Promise<T> {
    if (!signal) return work;
    if (signal.aborted) return Promise.reject(new NavigationStopped());
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        signal.removeEventListener("abort", onAbort);
        reject(new NavigationStopped());
      };
      signal.addEventListener("abort", onAbort);
      work.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }

  private delay(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new NavigationStopped());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new NavigationStopped());
      };
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private page(id: number): Page {
    const slot = this.slots.get(id);
    if (!slot || slot.page.isClosed()) throw new Error("unknown page");
    return slot.page;
  }

  private idOf(page: Page): number | null {
    for (const slot of this.slots.values()) {
      if (slot.page === page) return slot.id;
    }
    return null;
  }

  private async setChangeSuppress(page: Page, suppressed: boolean): Promise<void> {
    await Promise.all(
      page.frames().map((frame) =>
        frame
          .evaluate((value) => {
            (window as Window & { prpSuppressChanges?: boolean }).prpSuppressChanges = value;
          }, suppressed)
          .catch(() => {}),
      ),
    );
  }

  private async historyFlags(page: Page): Promise<{ canBack: number; canForward: number }> {
    const context = this.context;
    if (!context) return { canBack: 0, canForward: 0 };
    const session = await context.newCDPSession(page);
    try {
      const nav = await session.send("Page.getNavigationHistory");
      return {
        canBack: nav.currentIndex > 0 ? 1 : 0,
        canForward: nav.currentIndex < nav.entries.length - 1 ? 1 : 0,
      };
    } catch {
      return { canBack: 0, canForward: 0 };
    } finally {
      await session.detach().catch(() => {});
    }
  }

  private async readModel(page: Page): Promise<PageModel> {
    return page.evaluate(() => {
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      const root = document.documentElement;
      const contentWidth = Math.max(0, Math.round(root.scrollWidth));
      const contentHeight = Math.max(0, Math.round(root.scrollHeight));
      const scrollable = contentWidth > viewportWidth || contentHeight > viewportHeight ? 1 : 0;
      // Same integers the client uses: rounded content size minus the viewport.
      const maxX = Math.max(0, contentWidth - Math.round(viewportWidth));
      const maxY = Math.max(0, contentHeight - Math.round(viewportHeight));
      const scrollX = Math.min(maxX, Math.max(0, Math.round(window.scrollX)));
      const scrollY = Math.min(maxY, Math.max(0, Math.round(window.scrollY)));
      const areaType = (node: Element): string => {
        if (node instanceof HTMLAnchorElement) return "a";
        if (node instanceof HTMLTextAreaElement) return "textarea";
        if (node instanceof HTMLSelectElement) return "select";
        if (node instanceof HTMLButtonElement) return "button";
        if (node instanceof HTMLInputElement && /^[a-z0-9-]+$/.test(node.type)) return node.type;
        const tag = node.tagName.toLowerCase();
        return /^[a-z0-9-]+$/.test(tag) ? tag : "input";
      };
      const nodes = Array.from(document.querySelectorAll("a, button, input, textarea, select"));
      const areas: Array<{
        id: number;
        x: number;
        y: number;
        w: number;
        h: number;
        type: string;
        href?: string;
      }> = [];
      let focus: number | "none" = "none";
      const active = document.activeElement;
      const textTypes = new Set(["text", "search", "url", "password", "email", "number", "tel"]);
      for (const node of nodes) {
        if (!(node instanceof HTMLElement)) continue;
        const rect = node.getBoundingClientRect();
        const left = Math.max(0, rect.left);
        const top = Math.max(0, rect.top);
        const right = Math.min(viewportWidth, rect.right);
        const bottom = Math.min(viewportHeight, rect.bottom);
        const w = Math.round(right - left);
        const h = Math.round(bottom - top);
        if (w < 1 || h < 1) continue;
        const id = areas.length;
        const type = areaType(node);
        const area: {
          id: number;
          x: number;
          y: number;
          w: number;
          h: number;
          type: string;
          href?: string;
        } = {
          id,
          x: Math.round(left),
          y: Math.round(top),
          w,
          h,
          type,
        };
        if (node instanceof HTMLAnchorElement && node.getAttribute("href")) {
          try {
            const href = new URL(node.href).href;
            if (!href.includes(" ") && href.length <= 512) area.href = href;
          } catch {
            // Leave the region without an href.
          }
        }
        areas.push(area);
        const textEntry =
          (node instanceof HTMLInputElement && textTypes.has(node.type)) ||
          node instanceof HTMLTextAreaElement ||
          node instanceof HTMLSelectElement ||
          node.isContentEditable;
        if (node === active && textEntry) focus = id;
      }
      return { contentWidth, contentHeight, scrollable, scrollX, scrollY, areas, focus };
    });
  }
}
