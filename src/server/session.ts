import { parseDecimal, readWireLine } from "../protocol/line";
import { parseClientLine } from "../protocol/parse";
import {
  formatArea,
  formatAuthReq,
  formatChanged,
  formatDownload,
  formatError,
  formatFeatures,
  formatFocus,
  formatFormats,
  formatFrame,
  formatHistory,
  formatMap,
  formatMatch,
  formatNoMatch,
  formatPage,
  formatPages,
  formatPong,
  formatSession,
  formatShutdown,
  formatSize,
  formatStatus,
  formatTest,
  formatTitle,
  formatUpload,
} from "../protocol/format";
import type { ClientMessage } from "../protocol/messages";
import type { Download, FileChooser, Page } from "playwright";
import { BrowserPool, isKnownKey, type RemoteSession, type SessionHooks } from "./browser";
import { basicHeader } from "./auth";
import { DownloadRegistry } from "./downloads";
import { ResumeRegistry, type ResumedPage } from "./resume";
import { UploadRegistry } from "./uploads";
import type { Outbound } from "./outbound";
import { colorCount, ditherMode, IMPLEMENTED_FORMATS, isFrameFormat, jpegQuality, probeImage, transcodePng, type FrameFormat } from "./codec";
import { prefsForSession } from "./levels";
import { cropRgba, decodePng, dirtyRect, encodePng } from "./png";

const KNOWN_PREFS = new Set(["format", "colors", "quality", "dither", "scale", "updates", "newpage"]);
const MAX_LINE = 65_536;
const MAX_PAGES = 8;

/** `on` is 4 updates per second. A number from 1 to 30 is that many per second. */
export function updateIntervalMs(value: string | undefined): number | null {
  if (value === "on") return 250;
  if (value === undefined || !/^[0-9]+$/.test(value)) return null;
  const rate = Number(value);
  if (!Number.isInteger(rate) || rate < 1 || rate > 30) return null;
  return Math.ceil(1000 / rate);
}

export type SessionSocket = {
  close(code?: number, reason?: string): void;
};

type PageState = {
  id: number;
  width: number;
  height: number;
  textFocus: boolean;
};

type PopupPolicy = "allow" | "block" | "samepage";

function newSessionId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function viewportError(width: number, height: number, scale: number | undefined): string | null {
  if (width < 1 || height < 1 || width > 1920 || height > 1080) return "viewport is out of range";
  if (scale !== undefined && !(scale > 0 && scale <= 4)) return "scale is out of range";
  return null;
}

export function resolveNavigation(raw: string, origin: string): string | null {
  if (raw === "about:blank") return raw;
  let url: URL;
  try {
    url = new URL(raw, origin);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  return url.href;
}

export class PrpSession {
  private phase: "hello" | "offer" | "resuming" | "live" = "hello";
  private closed = false;
  private suppressPark = false;
  private dropBrowser = false;
  private registered = false;
  private resumeId: string | null = null;
  private width = 0;
  private height = 0;
  private scale = 1;
  private scaleFromHello = false;
  private readonly offeredFeatures = new Set<string>();
  private readonly offeredFormats = new Set<string>();
  private readonly prefers = new Map<string, string>();
  private scroll = false;
  private multipage = false;
  private newpage = false;
  private search = false;
  private updates = false;
  private partial = false;
  private upload = false;
  private auth = false;
  private resume = false;
  private featureList: string[] = [];
  private readonly authChallenges = new Map<
    string,
    {
      pageId: number;
      resolve: (header: string | null) => void;
      promise: Promise<string | null>;
    }
  >();
  private updateInterval: number | null = null;
  private readonly baselines = new Map<number, { width: number; height: number; pixels: Uint8Array }>();
  private busy = 0;
  private readonly updateTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly updateScheduled = new Set<number>();
  private readonly nextUpdateAt = new Map<number, number>();
  private readonly finds = new Map<number, { query: string; index: number }>();
  private popupPolicy: PopupPolicy = "allow";
  private formats: FrameFormat[] = ["png"];
  private frameFormat: FrameFormat = "png";
  private jpegQuality = 75;
  private colorCount: 2 | 16 | 216 | 256 | null = null;
  private dither: "n" | "d" | "p" = "n";
  private remote: RemoteSession | null = null;
  private readonly pages = new Map<number, PageState>();
  private chain: Promise<void> = Promise.resolve();
  private remoteClose: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private sessionId = "";

  constructor(
    private readonly outbound: Outbound,
    private readonly socket: SessionSocket,
    private readonly pool: BrowserPool,
    private readonly origin: string,
    private readonly handshakeTimeoutMs: number,
    private readonly downloads: DownloadRegistry,
    private readonly uploads: UploadRegistry,
    private readonly registry: ResumeRegistry,
    private readonly loadDelayMs: number,
    private readonly onClosed: () => void,
  ) {}

  start(): void {
    console.info("prp connection open");
    this.timer = setTimeout(() => {
      if (this.phase !== "live") this.failHandshake("handshake timeout");
    }, this.handshakeTimeoutMs);
  }

  onMessage(message: string | Uint8Array): void {
    if (this.closed) return;
    if (typeof message !== "string") {
      this.send(formatError("unexpected binary"));
      return;
    }
    if (message.length > MAX_LINE) {
      this.send(formatError("control line is too long"));
      return;
    }
    const wire = readWireLine(message);
    if (!wire.ok) {
      this.send(formatError(wire.reason));
      return;
    }
    if (wire.line.length === 0) return;
    this.dispatch(parseClientLine(wire.line));
  }

  async shutdown(reason: string): Promise<void> {
    if (this.closed) return;
    this.send(formatShutdown(reason));
    this.finish(1001, reason);
    await this.remoteClose;
  }

  dispose(): void {
    if (this.closed || this.suppressPark) return;
    if (this.phase === "resuming") {
      this.detachPending();
      return;
    }
    this.park();
  }

  private dispatch(message: ClientMessage): void {
    if (message.kind === "ignore" || message.kind === "unknown") return;
    if (message.kind === "invalid") {
      this.send(formatError(message.reason));
      return;
    }
    if (message.kind === "ping") {
      this.send(formatPong());
      return;
    }
    if (message.kind === "pong") return;
    if (message.kind === "quit") {
      this.finish(1000, "quit");
      return;
    }
    if (this.phase === "hello" || this.phase === "offer") {
      this.dispatchHandshake(message);
      return;
    }
    if (this.phase === "resuming") {
      this.enqueue(async () => {
        if (this.closed || this.phase !== "live") return;
        this.dispatchLive(message);
      });
      return;
    }
    this.dispatchLive(message);
  }

  private dispatchHandshake(message: ClientMessage): void {
    if (message.kind === "hello") {
      if (this.phase !== "hello") {
        this.failHandshake("duplicate HELLO");
        return;
      }
      if (message.version !== 1) {
        this.send(formatError("unsupported version"));
        this.finish(1000, "unsupported version");
        return;
      }
      const problem = viewportError(message.width, message.height, message.scale);
      if (problem) {
        this.failHandshake(problem);
        return;
      }
      if (message.sessionId) {
        if (!this.registry.has(message.sessionId)) {
          this.failHandshake("resume failed");
          return;
        }
        this.resumeId = message.sessionId;
      }
      this.width = message.width;
      this.height = message.height;
      if (message.scale !== undefined) {
        this.scale = message.scale;
        this.scaleFromHello = true;
      }
      this.phase = "offer";
      return;
    }
    if (this.phase !== "offer") {
      this.failHandshake("expected HELLO");
      return;
    }
    if (message.kind === "features") {
      for (const feature of message.features) this.offeredFeatures.add(feature);
      return;
    }
    if (message.kind === "formats") {
      for (const format of message.formats) this.offeredFormats.add(format);
      return;
    }
    if (message.kind === "prefer") {
      if (KNOWN_PREFS.has(message.key)) this.prefers.set(message.key, message.value);
      return;
    }
    if (message.kind === "ready") {
      this.finishHandshake();
      return;
    }
    this.send(formatError("handshake incomplete"));
  }

  private finishHandshake(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const offered = this.offeredFormats.size > 0 ? this.offeredFormats : new Set(["png"]);
    const negotiated = IMPLEMENTED_FORMATS.filter((format) => offered.has(format));
    const selected = negotiated[0];
    if (!selected) {
      this.failHandshake("no common image format");
      return;
    }
    const prefs = prefsForSession(this.offeredFeatures, this.prefers);
    const preferred = prefs.get("format");
    this.formats = [...negotiated];
    this.frameFormat = isFrameFormat(preferred) && negotiated.includes(preferred) ? preferred : selected;
    this.jpegQuality = jpegQuality(prefs.get("quality"));
    this.colorCount = colorCount(prefs.get("colors"));
    this.dither = ditherMode(prefs.get("dither"));
    if (!this.resumeId && !this.scaleFromHello && prefs.has("scale")) {
      const scale = parseDecimal(prefs.get("scale") ?? "");
      const problem = scale === null ? "scale is out of range" : viewportError(this.width, this.height, scale);
      if (problem || scale === null) {
        this.failHandshake(problem ?? "scale is out of range");
        return;
      }
      this.scale = scale;
    }
    const features: string[] = [];
    if (this.offeredFeatures.has("scroll")) {
      this.scroll = true;
      features.push("scroll");
    }
    if (this.offeredFeatures.has("multipage")) {
      this.multipage = true;
      features.push("multipage");
    }
    if (this.offeredFeatures.has("newpage")) {
      this.newpage = true;
      features.push("newpage");
      const policy = prefs.get("newpage");
      if (policy === "allow" || policy === "block" || policy === "samepage") this.popupPolicy = policy;
    }
    if (this.offeredFeatures.has("search")) {
      this.search = true;
      features.push("search");
    }
    if (this.offeredFeatures.has("updates")) {
      this.updates = true;
      features.push("updates");
      this.updateInterval = updateIntervalMs(prefs.get("updates"));
    }
    if (this.offeredFeatures.has("partial")) {
      this.partial = true;
      features.push("partial");
    }
    if (this.offeredFeatures.has("upload")) {
      this.upload = true;
      features.push("upload");
    }
    if (this.offeredFeatures.has("auth")) {
      this.auth = true;
      features.push("auth");
    }
    if (this.offeredFeatures.has("resume")) {
      this.resume = true;
      features.push("resume");
    }
    this.featureList = features;
    if (this.resumeId) {
      this.sessionId = this.resumeId;
      this.phase = "resuming";
      this.enqueue(() => this.finishResume());
      return;
    }
    this.sessionId = newSessionId();
    this.phase = "live";
    this.send(formatSession(this.sessionId));
    this.send(formatFeatures(features));
    this.send(formatFormats(this.formats));
    console.info(`prp session ${this.sessionId.slice(0, 8)} open`);
    this.enqueue(() => this.openBrowser());
  }

  private browserHooks(): SessionHooks {
    return {
      onDownload: (pageId, download) => this.onDownload(pageId, download),
      onFileChooser: (pageId, chooser) => this.onFileChooser(pageId, chooser),
      onBasicChallenge: (pageId, realm) => this.requestBasic(pageId, realm),
      onForeignPage: (page, openerId) => {
        this.enqueue(() => this.receiveForeign(page, openerId));
      },
      onBrowserClosed: (pageId) => {
        this.enqueue(() => this.noteBrowserClosed(pageId));
      },
      onPageChanged: (pageId) => this.notePageChanged(pageId),
    };
  }

  private async openBrowser(): Promise<void> {
    let remote: RemoteSession;
    try {
      remote = await this.pool.open(
        this.width,
        this.height,
        this.scale,
        this.origin,
        this.browserHooks(),
        this.updateInterval !== null,
        this.auth,
      );
    } catch (error) {
      console.error("prp browser session failed", error instanceof Error ? error.message : "error");
      this.send(formatError("browser is unavailable"));
      this.finish(1011, "browser unavailable");
      return;
    }
    if (this.closed) {
      await remote.close().catch(() => {});
      return;
    }
    this.remote = remote;
    this.pages.set(0, { id: 0, width: this.width, height: this.height, textFocus: false });
    if (this.resume && this.sessionId) {
      this.registry.remember(this.sessionId, this.origin, remote, () => this.releaseHeld());
      this.registered = true;
      this.registry.notePages(this.sessionId, this.snapshotPages(), remote.viewportScale);
    }
    this.send(formatPage(0, remote.url(0)));
    await this.emitSnapshot(0);
  }

  private adoptHeld(held: { remote: RemoteSession; pages: Map<number, ResumedPage> }): void {
    const remote = held.remote;
    this.remote = remote;
    this.scale = remote.viewportScale;
    this.pages.clear();
    for (const page of held.pages.values()) {
      this.pages.set(page.id, { id: page.id, width: page.width, height: page.height, textFocus: page.textFocus });
    }
    remote.setHooks(this.browserHooks());
    remote.setAuthenticate(this.auth);
    remote.setWatch(this.updateInterval !== null);
    this.registered = true;
    this.send(formatSession(this.sessionId));
    this.send(formatFeatures(this.featureList));
    this.send(formatFormats(this.formats));
    this.sendPageList();
    console.info(`prp session ${this.sessionId.slice(0, 8)} resume`);
    this.phase = "live";
  }

  private async finishResume(): Promise<void> {
    const id = this.sessionId;
    let adopted = false;
    const held = await this.registry.claim(id, this.origin, (browser) => {
      if (this.dropBrowser || (this.closed && !this.resume)) return { action: "discard" };
      if (this.closed) {
        console.info(`prp session ${id.slice(0, 8)} park`);
        return { action: "park" };
      }
      this.adoptHeld(browser);
      adopted = true;
      return { action: "hold", release: () => this.releaseHeld() };
    });
    if (adopted) {
      if (this.updateInterval !== null && this.remote && !this.closed) {
        await this.remote.ensureWatch().catch((error: unknown) => {
          console.error("prp watch failed", error instanceof Error ? error.message : "error");
        });
      }
      if (this.closed || !this.remote) return;
      const ids = [...this.pages.keys()].sort((left, right) => left - right);
      for (const pageId of ids) this.enqueue(() => this.emitSnapshot(pageId));
      return;
    }
    if (held) {
      await held.remote.close().catch(() => {});
      return;
    }
    if (!this.closed) this.failHandshake("resume failed");
  }

  private dispatchLive(message: ClientMessage): void {
    if (
      message.kind === "hello" ||
      message.kind === "ready" ||
      message.kind === "features" ||
      message.kind === "formats" ||
      message.kind === "prefer"
    ) {
      if (message.kind === "hello" || message.kind === "ready") {
        this.send(formatError("handshake is already complete"));
      }
      return;
    }
    if (message.kind === "list") {
      this.enqueue(async () => {
        this.sendPageList();
      });
      return;
    }
    if (message.kind === "newpage") {
      if (!this.multipage) {
        this.send(formatError("multipage is not negotiated"));
        return;
      }
      if (this.newpage && this.popupPolicy !== "allow") return;
      if (this.pages.size >= MAX_PAGES) {
        this.send(formatError("too many pages"));
        return;
      }
      this.enqueue(() => this.openPage());
      return;
    }
    if (message.kind === "close") {
      if (!this.multipage) {
        this.send(formatError("multipage is not negotiated"));
        return;
      }
      if (!this.pages.has(message.pageId)) {
        this.send(formatError("unknown page"));
        return;
      }
      if (this.pages.size === 1) {
        this.send(formatError("cannot close the last page", message.pageId));
        return;
      }
      const pageId = message.pageId;
      this.enqueue(() => this.closePage(pageId));
      return;
    }
    if (message.kind === "test") {
      const format = isFrameFormat(message.format) ? message.format : null;
      if (!format || !this.formats.includes(format)) {
        this.send(formatError("unsupported format"));
        return;
      }
      const image = probeImage(format);
      this.outbound.pair(formatTest(message.format, image.width, image.height, image.bytes.byteLength), image.bytes);
      return;
    }
    if ("pageId" in message && !this.pages.has(message.pageId)) {
      this.send(formatError("unknown page"));
      return;
    }
    if (message.kind === "auth") {
      // Navigation is blocked inside the route until this resolves. Queuing AUTH
      // behind that navigation would deadlock.
      this.answerAuth(message.pageId, message.scheme, message.value);
      return;
    }
    if (message.kind === "nav") {
      const pageId = message.pageId;
      this.enqueue(() => this.navigate(pageId, message.url));
      return;
    }
    if (message.kind === "back" || message.kind === "forward") {
      const pageId = message.pageId;
      const direction = message.kind;
      this.enqueue(() => this.travel(pageId, direction));
      return;
    }
    if (message.kind === "reload") {
      const pageId = message.pageId;
      this.enqueue(() => this.reloadPage(pageId));
      return;
    }
    if (message.kind === "view") {
      const page = this.pages.get(message.pageId);
      const problem = viewportError(message.width, message.height, message.scale);
      if (problem || !page) {
        this.send(formatError(problem ?? "unknown page", message.pageId));
        return;
      }
      this.enqueue(() => this.view(page, message.width, message.height, message.scale ?? this.scale));
      return;
    }
    if (message.kind === "search" || message.kind === "next" || message.kind === "prev" || message.kind === "clear") {
      if (!this.search) {
        this.send(formatError("search is not negotiated"));
        return;
      }
      const pageId = message.pageId;
      if (message.kind === "search") {
        const query = message.query;
        this.enqueue(() => this.runFind(pageId, query, 1));
        return;
      }
      if (message.kind === "clear") {
        this.enqueue(() => this.clearFind(pageId));
        return;
      }
      const step = message.kind === "next" ? 1 : -1;
      this.enqueue(() => this.stepFind(pageId, step));
      return;
    }
    if (message.kind === "refresh") {
      const pageId = message.pageId;
      this.enqueue(() => this.emitSnapshot(pageId));
      return;
    }
    if (message.kind === "scroll") {
      if (!this.scroll) {
        this.send(formatError("scroll is not negotiated"));
        return;
      }
      const pageId = message.pageId;
      this.enqueue(async () => {
        if (!this.remote || !this.pages.has(pageId)) return;
        await this.remote.scrollTo(pageId, message.x, message.y);
        await this.emitSnapshot(pageId);
      });
      return;
    }
    if (message.kind === "mouse") {
      const page = this.pages.get(message.pageId);
      if (!page || !this.inside(page, message.x, message.y)) return;
      const pageId = page.id;
      const modifiers = message.modifiers;
      this.enqueue(async () => {
        if (!this.pages.has(pageId)) return;
        await this.remote?.move(pageId, message.x, message.y, modifiers);
      });
      return;
    }
    if (message.kind === "down") {
      const page = this.pages.get(message.pageId);
      if (!page || !this.inside(page, message.x, message.y)) return;
      const pageId = page.id;
      const point = { x: message.x, y: message.y };
      const button = message.button;
      const count = message.count;
      const modifiers = message.modifiers;
      this.enqueue(async () => {
        if (!this.remote || !this.pages.has(pageId)) return;
        await this.remote.down(pageId, point.x, point.y, button, count, modifiers);
      });
      return;
    }
    if (message.kind === "up") {
      const page = this.pages.get(message.pageId);
      const point = page ? this.clampInside(page, message.x, message.y) : null;
      if (!page || !point) return;
      const pageId = page.id;
      const button = message.button;
      const count = message.count;
      const modifiers = message.modifiers;
      this.enqueue(async () => {
        if (!this.remote || !this.pages.has(pageId)) return;
        const loaded = await this.remote.withLoad(pageId, async () => {
          const remote = this.remote;
          if (!remote || !this.pages.has(pageId)) return;
          await remote.up(pageId, point.x, point.y, button, count, modifiers);
          if (!this.pages.has(pageId)) return;
          await remote.settle(pageId);
        });
        if (!this.pages.has(pageId)) return;
        if (loaded) await this.pauseAfterLoad();
        await this.emitSnapshot(pageId);
      });
      return;
    }
    if (message.kind === "click") {
      const page = this.pages.get(message.pageId);
      if (!page || !this.inside(page, message.x, message.y)) return;
      const pageId = page.id;
      const point = { x: message.x, y: message.y };
      const button = message.button;
      const count = message.count;
      const modifiers = message.modifiers;
      this.enqueue(async () => {
        if (!this.remote || !this.pages.has(pageId)) return;
        const loaded = await this.remote.withLoad(pageId, async () => {
          const remote = this.remote;
          if (!remote || !this.pages.has(pageId)) return;
          await remote.click(pageId, point.x, point.y, button, count, modifiers);
          if (!this.pages.has(pageId)) return;
          await remote.settle(pageId);
        });
        if (!this.pages.has(pageId)) return;
        if (loaded) await this.pauseAfterLoad();
        await this.emitSnapshot(pageId);
      });
      return;
    }
    if (message.kind === "type") {
      const pageId = message.pageId;
      this.enqueue(async () => {
        const page = this.pages.get(pageId);
        if (!this.remote || !page?.textFocus) return;
        const loaded = await this.remote.withLoad(pageId, async () => {
          await this.remote?.type(pageId, message.text);
        });
        if (loaded) await this.pauseAfterLoad();
        await this.emitSnapshot(pageId);
      });
      return;
    }
    if (message.kind === "key") {
      if (!isKnownKey(message.name)) {
        this.send(formatError("unknown key", message.pageId));
        return;
      }
      const pageId = message.pageId;
      const name = message.name;
      this.enqueue(async () => {
        const page = this.pages.get(pageId);
        if (!this.remote || !page?.textFocus) return;
        const loaded = await this.remote.withLoad(pageId, async () => {
          await this.remote?.press(pageId, name, message.modifiers);
        });
        if (loaded) await this.pauseAfterLoad();
        await this.emitSnapshot(pageId);
      });
    }
  }

  private async openPage(): Promise<void> {
    const remote = this.remote;
    const template = this.templatePage();
    if (!remote || !template || this.pages.size >= MAX_PAGES) return;
    const id = await remote.createPage(template.width, template.height);
    const state = { id, width: template.width, height: template.height, textFocus: false };
    this.pages.set(id, state);
    console.info(`prp page open ${id}`);
    this.send(formatPage(id, remote.url(id)));
    await this.emitSnapshot(id);
  }

  private async closePage(pageId: number): Promise<void> {
    if (!this.remote || !this.pages.has(pageId) || this.pages.size === 1) return;
    this.pages.delete(pageId);
    this.finds.delete(pageId);
    this.baselines.delete(pageId);
    this.uploads.revokePage(this, pageId);
    this.cancelAuth(pageId);
    await this.remote.closePage(pageId);
    console.info(`prp page close ${pageId}`);
    this.sendPageList();
  }

  private async noteBrowserClosed(pageId: number): Promise<void> {
    if (!this.pages.has(pageId)) return;
    this.pages.delete(pageId);
    this.finds.delete(pageId);
    this.baselines.delete(pageId);
    this.uploads.revokePage(this, pageId);
    this.cancelAuth(pageId);
    console.info(`prp page close ${pageId}`);
    if (this.pages.size > 0) {
      this.sendPageList();
      return;
    }
    const remote = this.remote;
    if (!remote) return;
    const id = await remote.createPage(this.width, this.height);
    this.pages.set(id, { id, width: this.width, height: this.height, textFocus: false });
    console.info(`prp page open ${id}`);
    this.send(formatPage(id, remote.url(id)));
    await this.emitSnapshot(id);
  }

  private async receiveForeign(page: Page, openerId: number | null): Promise<void> {
    const remote = this.remote;
    if (!remote || page.isClosed()) return;
    const policy: PopupPolicy = this.multipage && this.newpage ? this.popupPolicy : "block";
    if (policy === "block" || this.pages.size >= MAX_PAGES) {
      await remote.dismiss(page);
      return;
    }
    if (policy === "samepage") {
      const raw = await remote.popupUrl(page);
      await remote.dismiss(page);
      const target = openerId !== null && this.pages.has(openerId) ? openerId : this.lowestPage()?.id;
      if (target === undefined || raw === "about:blank") return;
      await this.navigate(target, raw);
      return;
    }
    const template =
      (openerId !== null ? this.pages.get(openerId) : undefined) ?? this.templatePage() ?? this.lowestPage();
    if (!template || page.isClosed()) {
      await remote.dismiss(page);
      return;
    }
    await remote.popupUrl(page);
    if (page.isClosed() || !this.pages.has(template.id)) {
      await remote.dismiss(page);
      return;
    }
    const id = await remote.adopt(page, template.width, template.height);
    this.pages.set(id, { id, width: template.width, height: template.height, textFocus: false });
    console.info(`prp page open ${id}`);
    this.send(formatPage(id, remote.url(id)));
    const loaded = await remote.withLoad(id, () => remote.settle(id));
    if (loaded) await this.pauseAfterLoad();
    await this.emitSnapshot(id);
  }

  private async navigate(pageId: number, raw: string): Promise<void> {
    if (!this.remote || !this.pages.has(pageId)) return;
    const url = resolveNavigation(raw, this.origin);
    if (!url) {
      this.send(formatError("navigation url is not allowed", pageId));
      return;
    }
    this.finds.delete(pageId);
    this.send(formatStatus(pageId, 1, url));
    try {
      const path = url === "about:blank" ? url : new URL(url).pathname;
      console.info(`prp navigate ${path}`);
      const loaded = await this.remote.withLoad(pageId, () => {
        const remote = this.remote;
        if (!remote) return Promise.resolve();
        return remote.goto(pageId, url);
      });
      if (this.closed || !this.remote || !this.pages.has(pageId)) return;
      if (loaded) await this.pauseAfterLoad();
    } catch {
      if (this.closed) return;
      console.info("prp navigate failed");
      this.send(formatError("navigation failed", pageId));
      if (this.remote && this.pages.has(pageId)) this.send(formatStatus(pageId, 0, this.remote.url(pageId)));
      return;
    }
    await this.emitSnapshot(pageId);
  }

  private async travel(pageId: number, direction: "back" | "forward"): Promise<void> {
    if (!this.remote || !this.pages.has(pageId)) return;
    this.finds.delete(pageId);
    this.send(formatStatus(pageId, 1, this.remote.url(pageId)));
    let loaded = false;
    try {
      loaded = await this.remote.withLoad(pageId, async () => {
        const remote = this.remote;
        if (!remote) return;
        if (direction === "back") await remote.back(pageId);
        else await remote.forward(pageId);
      });
    } catch {
      this.send(formatError("navigation failed", pageId));
    }
    if (this.closed || !this.remote || !this.pages.has(pageId)) return;
    if (loaded) await this.pauseAfterLoad();
    await this.emitSnapshot(pageId);
  }

  private async reloadPage(pageId: number): Promise<void> {
    if (!this.remote || !this.pages.has(pageId)) return;
    const current = this.remote.url(pageId);
    this.finds.delete(pageId);
    this.send(formatStatus(pageId, 1, current));
    try {
      const path = current === "about:blank" ? current : new URL(current).pathname;
      console.info(`prp reload ${path}`);
      const loaded = await this.remote.withLoad(pageId, () => {
        const remote = this.remote;
        if (!remote) return Promise.resolve();
        return remote.reload(pageId);
      });
      if (this.closed || !this.remote || !this.pages.has(pageId)) return;
      if (loaded) await this.pauseAfterLoad();
    } catch {
      if (this.closed) return;
      console.info("prp reload failed");
      this.send(formatError("navigation failed", pageId));
      if (this.remote && this.pages.has(pageId)) this.send(formatStatus(pageId, 0, this.remote.url(pageId)));
      return;
    }
    if (this.closed || !this.remote || !this.pages.has(pageId)) return;
    await this.emitSnapshot(pageId);
  }

  private async view(page: PageState, width: number, height: number, scale: number): Promise<void> {
    const remote = this.remote;
    if (!remote || !this.pages.has(page.id)) return;
    const scaleChanged = scale !== remote.viewportScale;
    if (scaleChanged) await remote.setZoom(scale);
    if (page.width !== width || page.height !== height || !scaleChanged) {
      await remote.resize(page.id, width, height);
    }
    page.width = width;
    page.height = height;
    this.scale = scale;
    if (scaleChanged) this.baselines.clear();
    else this.baselines.delete(page.id);
    if (!scaleChanged) {
      await this.emitSnapshot(page.id);
      return;
    }
    for (const item of [...this.pages.values()].sort((left, right) => left.id - right.id)) {
      await this.emitSnapshot(item.id);
    }
  }

  private async runFind(pageId: number, query: string, index: number): Promise<void> {
    if (!this.remote || !this.pages.has(pageId)) return;
    const had = this.finds.has(pageId);
    let result = { total: 0, index: 0 };
    try {
      result = await this.remote.find(pageId, query, index);
    } catch {
      return;
    }
    if (this.closed || !this.pages.has(pageId)) return;
    if (result.total < 1 || result.index < 1) {
      this.finds.delete(pageId);
      this.send(formatNoMatch(pageId));
      if (had) await this.emitSnapshot(pageId);
      return;
    }
    this.finds.set(pageId, { query, index: result.index });
    console.info(`prp search ${pageId} ${result.index}/${result.total}`);
    this.send(formatMatch(pageId, result.index, result.total));
    await this.emitSnapshot(pageId);
  }

  private async stepFind(pageId: number, step: number): Promise<void> {
    const current = this.finds.get(pageId);
    if (!current) {
      this.send(formatNoMatch(pageId));
      return;
    }
    await this.runFind(pageId, current.query, current.index + step);
  }

  private async clearFind(pageId: number): Promise<void> {
    const had = this.finds.delete(pageId);
    if (!this.remote || !this.pages.has(pageId)) return;
    try {
      await this.remote.clearFind(pageId);
    } catch {
      return;
    }
    if (had && !this.closed && this.pages.has(pageId)) await this.emitSnapshot(pageId);
  }

  private async emitSnapshot(pageId: number): Promise<void> {
    const remote = this.remote;
    const page = this.pages.get(pageId);
    if (!remote || !page || this.closed || !remote.has(pageId)) return;
    let snap;
    try {
      snap = await remote.capture(pageId);
    } catch {
      return;
    }
    if (this.closed || !this.pages.has(pageId)) return;
    page.textFocus = snap.focus !== "none";
    this.send(formatTitle(pageId, snap.title));
    this.send(formatHistory(pageId, snap.canBack, snap.canForward));
    if (this.scroll) {
      this.send(formatSize(pageId, snap.contentWidth, snap.contentHeight, snap.scrollable ? 1 : 0));
    }
    this.sendFrame(pageId, snap.png);
    this.send(formatMap(pageId, snap.areas.length));
    for (const area of snap.areas) this.send(formatArea(pageId, area));
    this.send(formatFocus(pageId, snap.focus));
    this.send(formatStatus(pageId, 0, snap.url));
  }

  // Spontaneous updates already follow a slow paint. With those off, hold the
  // snapshot until PRP_LOAD_DELAY_MS after the document load event.
  private async pauseAfterLoad(): Promise<void> {
    if (this.updateInterval !== null || this.loadDelayMs <= 0 || this.closed) return;
    await new Promise((resolve) => setTimeout(resolve, this.loadDelayMs));
  }

  private sendFrame(pageId: number, png: Uint8Array): void {
    const options = {
      format: this.frameFormat,
      quality: this.jpegQuality,
      colors: this.colorCount,
      dither: this.dither,
    };
    const sendFull = (bytes: Uint8Array): void => {
      const frame = transcodePng(bytes, options);
      this.outbound.pair(formatFrame(pageId, frame.format, frame.width, frame.height, frame.bytes.byteLength), frame.bytes);
    };
    if (!this.partial) {
      sendFull(png);
      return;
    }
    let image;
    try {
      image = decodePng(png);
    } catch {
      sendFull(png);
      return;
    }
    const previous = this.baselines.get(pageId);
    const sameSize = previous !== undefined && previous.width === image.width && previous.height === image.height;
    const rect = sameSize && previous ? dirtyRect(previous.pixels, image.data, image.width, image.height) : null;
    this.baselines.set(pageId, { width: image.width, height: image.height, pixels: image.data });
    if (!rect) {
      if (sameSize) return;
      sendFull(png);
      return;
    }
    if (rect.x === 0 && rect.y === 0 && rect.w === image.width && rect.h === image.height) {
      sendFull(png);
      return;
    }
    const patch = encodePng(rect.w, rect.h, cropRgba(image.data, image.width, rect.x, rect.y, rect.w, rect.h));
    const frame = transcodePng(patch, options);
    this.outbound.pair(
      formatFrame(pageId, frame.format, frame.width, frame.height, frame.bytes.byteLength, rect.x, rect.y),
      frame.bytes,
    );
  }

  private sendPageList(): void {
    const ids = [...this.pages.keys()].sort((left, right) => left - right);
    this.send(formatPages(ids.length));
    for (const id of ids) this.send(formatPage(id, this.remote?.url(id) ?? "about:blank"));
  }

  private templatePage(): PageState | null {
    return this.pages.get(0) ?? this.lowestPage();
  }

  private lowestPage(): PageState | null {
    const id = [...this.pages.keys()].sort((left, right) => left - right)[0];
    return id === undefined ? null : (this.pages.get(id) ?? null);
  }

  private inside(page: PageState, x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < page.width && y < page.height;
  }

  private clampInside(page: PageState, x: number, y: number): { x: number; y: number } | null {
    if (page.width < 1 || page.height < 1) return null;
    return {
      x: Math.min(Math.max(x, 0), page.width - 1),
      y: Math.min(Math.max(y, 0), page.height - 1),
    };
  }

  private enqueue(task: () => Promise<void>): void {
    this.chain = this.chain.then(async () => {
      if (this.closed) return;
      this.busy += 1;
      try {
        await task();
      } catch (error) {
        if (this.closed) return;
        console.error("prp command failed", error instanceof Error ? error.message : "error");
        this.send(formatError("internal error"));
      } finally {
        this.busy -= 1;
      }
    });
  }

  private notePageChanged(pageId: number): void {
    if (this.closed || this.busy > 0 || this.updateInterval === null || !this.pages.has(pageId)) return;
    this.planUpdate(pageId);
  }

  private planUpdate(pageId: number): void {
    if (this.closed || this.updateInterval === null || this.updateScheduled.has(pageId) || !this.pages.has(pageId)) return;
    this.updateScheduled.add(pageId);
    const wait = Math.max(0, (this.nextUpdateAt.get(pageId) ?? 0) - Date.now());
    const timer = setTimeout(() => {
      this.updateTimers.delete(timer);
      this.enqueue(async () => {
        this.updateScheduled.delete(pageId);
        if (this.closed || this.updateInterval === null || !this.remote || !this.pages.has(pageId)) return;
        console.info(`prp changed ${pageId}`);
        this.send(formatChanged(pageId));
        await this.emitSnapshot(pageId);
        this.nextUpdateAt.set(pageId, Date.now() + this.updateInterval);
      });
    }, wait);
    this.updateTimers.add(timer);
  }

  private failHandshake(text: string): void {
    this.send(formatError(text));
    this.finish(1000, text);
  }

  private stopTimers(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const timer of this.updateTimers) clearTimeout(timer);
    this.updateTimers.clear();
  }

  private async drainChain(): Promise<void> {
    let drain = this.chain;
    for (;;) {
      await drain;
      if (drain === this.chain) return;
      drain = this.chain;
    }
  }

  private snapshotPages(): Map<number, ResumedPage> {
    const pages = new Map<number, ResumedPage>();
    for (const page of this.pages.values()) {
      pages.set(page.id, { id: page.id, width: page.width, height: page.height, textFocus: page.textFocus });
    }
    return pages;
  }

  private detachPending(): void {
    this.closed = true;
    this.cancelAuth();
    this.stopTimers();
    this.baselines.clear();
    this.finds.clear();
    this.onClosed();
    this.downloads.revokeOwner(this);
    void this.uploads.revokeOwner(this).catch(() => {});
  }

  private park(): void {
    if (this.closed || this.suppressPark) return;
    if (!(this.resume && this.phase === "live" && this.remote && this.sessionId)) {
      this.finish();
      return;
    }
    const id = this.sessionId;
    const remote = this.remote;
    this.suppressPark = true;
    this.closed = true;
    this.cancelAuth();
    this.stopTimers();
    this.onClosed();
    this.downloads.revokeOwner(this);
    const uploadsClosed = this.uploads.revokeOwner(this);
    console.info("prp connection close");
    console.info(`prp session ${id.slice(0, 8)} park`);
    const drain = uploadsClosed.then(() => this.drainChain()).then(() => {
      if (this.remote && this.sessionId) {
        this.registry.notePages(this.sessionId, this.snapshotPages(), this.remote.viewportScale);
      }
      this.baselines.clear();
      this.finds.clear();
      this.remote = null;
      this.pages.clear();
    });
    this.registry.park(id, this.snapshotPages(), remote.viewportScale, drain);
  }

  private async releaseHeld(): Promise<void> {
    if (this.closed || this.suppressPark) return;
    // Bun can run the socket close handler before close() returns.
    this.suppressPark = true;
    console.info(`prp session ${this.sessionId.slice(0, 8)} release`);
    this.send(formatShutdown("resumed"));
    this.closed = true;
    this.registered = false;
    this.cancelAuth();
    this.stopTimers();
    this.onClosed();
    this.downloads.revokeOwner(this);
    const uploadsClosed = this.uploads.revokeOwner(this);
    try {
      this.socket.close(1001, "resumed");
    } catch {
      // The peer is already gone.
    }
    await uploadsClosed.catch(() => {});
    await this.drainChain();
    if (this.remote && this.sessionId) {
      this.registry.notePages(this.sessionId, this.snapshotPages(), this.remote.viewportScale);
    }
    this.baselines.clear();
    this.finds.clear();
    this.remote = null;
    this.pages.clear();
  }

  private finish(code?: number, reason?: string): void {
    if (this.closed) return;
    this.dropBrowser = true;
    this.suppressPark = true;
    this.closed = true;
    this.cancelAuth();
    this.stopTimers();
    this.baselines.clear();
    this.finds.clear();
    this.onClosed();
    this.downloads.revokeOwner(this);
    const uploadsClosed = this.uploads.revokeOwner(this);
    if (this.registered && this.sessionId) {
      this.registry.discard(this.sessionId);
      this.registered = false;
    }
    console.info("prp connection close");
    if (code !== undefined) {
      try {
        this.socket.close(code, reason ?? "");
      } catch {
        // The peer is already gone.
      }
    }
    const remote = this.remote;
    this.remote = null;
    this.pages.clear();
    if (remote) this.remoteClose = uploadsClosed.then(() => remote.close()).catch(() => {});
    else void uploadsClosed.catch(() => {});
  }

  private requestBasic(pageId: number, realm: string): Promise<string | null> {
    if (this.closed || !this.auth || !this.pages.has(pageId)) return Promise.resolve(null);
    const key = `${pageId}\0${realm}`;
    const existing = this.authChallenges.get(key);
    if (existing) return existing.promise;
    let resolve!: (header: string | null) => void;
    const promise = new Promise<string | null>((done) => {
      resolve = done;
    });
    this.authChallenges.set(key, { pageId, resolve, promise });
    console.info("prp auth request");
    this.send(formatAuthReq(pageId, "basic", realm));
    return promise;
  }

  private answerAuth(pageId: number, scheme: string, value: string): void {
    if (!this.auth) {
      this.send(formatError("auth is not negotiated"));
      return;
    }
    if (scheme.toLowerCase() !== "basic") {
      this.send(formatError("unsupported scheme"));
      return;
    }
    const match = [...this.authChallenges.entries()].find(([, item]) => item.pageId === pageId);
    if (!match) {
      this.send(formatError("no authentication is requested"));
      return;
    }
    // Read the count before the route fulfills. The click or navigation that
    // opened the dialog can snapshot the previous document, and updates off
    // would leave that frame on screen.
    const seen = this.remote?.mainNavCount(pageId) ?? 0;
    this.authChallenges.delete(match[0]);
    match[1].resolve(value === "" ? null : basicHeader(value));
    this.enqueue(async () => {
      if (!this.remote || !this.pages.has(pageId)) return;
      await this.remote.waitForNewerNav(pageId, seen);
      if (this.closed || !this.remote || !this.pages.has(pageId)) return;
      if (this.remote.mainNavCount(pageId) > seen) await this.pauseAfterLoad();
      await this.emitSnapshot(pageId);
    });
  }

  private cancelAuth(pageId?: number): void {
    for (const [key, pending] of this.authChallenges) {
      if (pageId !== undefined && pending.pageId !== pageId) continue;
      pending.resolve(null);
      this.authChallenges.delete(key);
    }
  }

  private onFileChooser(pageId: number, chooser: FileChooser): void {
    if (!this.upload || this.closed || !this.pages.has(pageId)) {
      void chooser.setFiles([]).catch(() => {});
      return;
    }
    const grant = this.uploads.claim(this, pageId, chooser, () => {
      if (this.closed || !this.pages.has(pageId)) return;
      this.enqueue(() => this.emitSnapshot(pageId));
    });
    if (this.closed) {
      void this.uploads.revokeOwner(this);
      return;
    }
    console.info("prp upload open");
    this.send(formatUpload(pageId, grant.id, grant.url));
  }

  private onDownload(pageId: number, download: Download): void {
    const grant = this.downloads.claim(this, download);
    if (this.closed) {
      this.downloads.revokeOwner(this);
      return;
    }
    console.info("prp download open");
    this.send(formatDownload(pageId, grant.id, grant.filename, 0, grant.url));
  }

  private send(line: string): void {
    if (this.closed) return;
    this.outbound.send(line);
  }
}
