import { MAX_CLIENT_LINE, parseDecimal, readWireLine } from "../protocol/line";
import { parseClientLine } from "../protocol/parse";
import {
  formatArea,
  formatAuthReq,
  formatChanged,
  formatDialog,
  formatDialogDefault,
  formatDialogEnd,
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
  formatSelection,
  formatText,
  formatSession,
  formatShutdown,
  formatSize,
  formatStatus,
  formatTest,
  formatTitle,
  formatUpload,
} from "../protocol/format";
import type { ClientMessage } from "../protocol/messages";
import { PROTOCOL_VERSION } from "../protocol/version";
import type { Dialog, Download, FileChooser, Page } from "playwright";
import {
  BrowserPool,
  isKnownKey,
  isNavigationStopped,
  type Capture,
  type RemoteSession,
  type SessionHooks,
} from "./browser";
import { basicHeader } from "./auth";
import { DownloadRegistry } from "./downloads";
import { ResumeRegistry, type ResumedPage } from "./resume";
import { UploadRegistry } from "./uploads";
import type { Outbound } from "./outbound";
import {
  colorCount,
  ditherMode,
  encodePixels,
  framePixels,
  IMPLEMENTED_FORMATS,
  isFrameFormat,
  jpegQuality,
  transcodePng,
  type FrameFormat,
} from "./codec";
import { captureTestArticle, TEST_IMAGE_HEIGHT, TEST_IMAGE_WIDTH } from "./test-shot";
import { resolveNavigation } from "./location";
import { SESSION_COOKIE } from "./about-page";
import { prefsForSession } from "./levels";
import { cropRgba, decodePng, dirtyRect } from "./png";

export { resolveNavigation };

const KNOWN_PREFS = new Set(["format", "colors", "quality", "dither", "scale", "updates", "newpage", "darkmode"]);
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
  private darkMode = false;
  private featureList: string[] = [];
  private nextDialogId = 1;
  private readonly dialogs = new Map<
    number,
    {
      id: number;
      prompt: boolean;
      resolve: (value: string | null) => void;
    }
  >();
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
  // Last snapshot actually written to this connection. Spontaneous updates that match it are dropped.
  private readonly sentViews = new Map<number, string>();
  // Only pages covered by the current queued operation should suppress CHANGED.
  private readonly busyPages = new Set<number>();
  private readonly updateTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private readonly lastUpdateAt = new Map<number, number>();
  private readonly finds = new Map<number, { query: string; index: number }>();
  // Bumped by STOP so a navigation queued before the stop does not start.
  private readonly loadEpoch = new Map<number, number>();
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
    private readonly searchPrefix: string,
    private readonly selectionLimit: number,
    private readonly onClosed: () => void,
  ) {}

  /** Negotiated features for a live session. `/about` reads this for the browser that carries the session cookie. */
  about(): { id: string; features: readonly string[] } | null {
    if (this.closed || this.phase !== "live" || this.sessionId.length === 0) return null;
    return { id: this.sessionId, features: [...this.featureList] };
  }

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
    if (message.length > MAX_CLIENT_LINE) {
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
    // Both answers must unblock Chromium even while navigation owns the queue.
    if ((message.kind === "auth" || message.kind === "dialogreply") && this.phase === "live") {
      void this.dispatchLive(message);
      return;
    }
    // STOP must interrupt the load that owns the queue. Queueing it would wait
    // until that load finished.
    if (message.kind === "stop" && this.phase === "live") {
      this.stopPage(message.pageId);
      return;
    }
    const stamp = this.loadStamp(message);
    // Validate page ids, limits and coordinates against the preceding command's result.
    this.enqueue(async () => {
      if (stamp && (this.loadEpoch.get(stamp.pageId) ?? 0) !== stamp.epoch) return;
      await this.dispatchLive(message);
    });
  }

  private loadStamp(message: ClientMessage): { pageId: number; epoch: number } | null {
    if (message.kind !== "nav" && message.kind !== "back" && message.kind !== "forward" && message.kind !== "reload") {
      return null;
    }
    return { pageId: message.pageId, epoch: this.loadEpoch.get(message.pageId) ?? 0 };
  }

  private stopPage(pageId: number): void {
    if (!this.pages.has(pageId)) {
      this.send(formatError("unknown page"));
      return;
    }
    this.loadEpoch.set(pageId, (this.loadEpoch.get(pageId) ?? 0) + 1);
    // Release a paused document route before telling Chromium to stop, then
    // stop once more after that route continues.
    this.cancelAuth(pageId);
    const remote = this.remote;
    if (remote?.hasLoad(pageId)) this.cancelDialog(pageId);
    remote?.stopLoading(pageId);
    queueMicrotask(() => {
      if (this.closed || this.remote !== remote || !remote || !remote.hasLoad(pageId)) return;
      remote.stopLoading(pageId);
    });
  }

  private dispatchHandshake(message: ClientMessage): void {
    if (message.kind === "hello") {
      if (this.phase !== "hello") {
        this.failHandshake("duplicate HELLO");
        return;
      }
      this.resumeId = message.sessionId ?? null;
      if (message.version !== PROTOCOL_VERSION) {
        this.failHandshake("unsupported version");
        return;
      }
      const problem = viewportError(message.width, message.height, message.scale);
      if (problem) {
        this.failHandshake(problem);
        return;
      }
      if (this.resumeId && !this.registry.has(this.resumeId)) {
        this.failHandshake("resume failed");
        return;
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
      if (message.key === "darkmode" && message.value !== "on" && message.value !== "off") return;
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
    if (this.offeredFeatures.has("darkmode")) {
      features.push("darkmode");
      this.darkMode = prefs.get("darkmode") === "on";
    }
    if (this.offeredFeatures.has("selection")) features.push("selection");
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

  private async tagBrowser(): Promise<void> {
    if (!this.remote || !this.sessionId) return;
    try {
      await this.remote.tagSession(this.sessionId, this.origin, SESSION_COOKIE);
    } catch (error) {
      console.error("prp session cookie failed", error instanceof Error ? error.message : "error");
    }
  }

  private browserHooks(): SessionHooks {
    return {
      onDownload: (pageId, download) => this.onDownload(pageId, download),
      onFileChooser: (pageId, chooser) => this.onFileChooser(pageId, chooser),
      onDialog: (pageId, dialog) => this.requestDialog(pageId, dialog),
      onBasicChallenge: (pageId, origin, realm) => this.requestBasic(pageId, origin, realm),
      onForeignPage: (page, openerId) => {
        this.enqueue(() => this.receiveForeign(page, openerId));
      },
      onBrowserClosed: (pageId) => {
        this.cancelDialog(pageId);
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
        this.browserHooks(),
        this.updateInterval !== null,
        this.auth,
        this.darkMode,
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
    await this.tagBrowser();
    this.pages.set(0, { id: 0, width: this.width, height: this.height, textFocus: false });
    if (this.resume && this.sessionId) {
      this.registry.remember(this.sessionId, this.origin, remote, (reason) => this.releaseHeld(reason));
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
      return { action: "hold", release: (reason) => this.releaseHeld(reason) };
    });
    if (adopted) {
      await this.tagBrowser();
      if (this.updateInterval !== null && this.remote && !this.closed) {
        await this.remote.ensureWatch().catch((error: unknown) => {
          console.error("prp watch failed", error instanceof Error ? error.message : "error");
        });
      }
      if (this.closed || !this.remote) return;
      await this.remote.setDarkMode(this.darkMode);
      await this.snapshotAll();
      return;
    }
    if (held) {
      await held.remote.close().catch(() => {});
      return;
    }
    if (!this.closed) this.failHandshake("resume failed");
  }

  private async applyPreference(key: string, value: string): Promise<void> {
    if (key === "darkmode") {
      if (!this.remote || !this.featureList.includes("darkmode") || (value !== "on" && value !== "off")) return;
      const enabled = value === "on";
      if (enabled === this.darkMode) return;
      await this.remote.setDarkMode(enabled);
      this.darkMode = enabled;
      await this.snapshotAll();
      return;
    }
    if (key === "scale") {
      const scale = parseDecimal(value);
      const page = this.pages.values().next().value;
      if (page && scale !== null && scale !== this.scale && !viewportError(page.width, page.height, scale)) {
        await this.view(page, page.width, page.height, scale);
      }
      return;
    }
    if (key === "newpage") {
      if (this.newpage && (value === "allow" || value === "block" || value === "samepage")) {
        this.popupPolicy = value;
      }
      return;
    }
    if (key === "updates") {
      const interval = updateIntervalMs(value);
      if (!this.updates || interval === this.updateInterval || (interval === null && value !== "off")) return;
      if (interval !== null) await this.remote?.ensureWatch();
      this.remote?.setWatch(interval !== null);
      this.updateInterval = interval;
      // Recalculate pending deadlines at the new rate, or cancel them when disabled.
      const pending = [...this.updateTimers.keys()];
      this.clearUpdateTimers();
      for (const id of pending) this.planUpdate(id);
      return;
    }
    if (key === "format") {
      if (!isFrameFormat(value) || !this.formats.includes(value) || value === this.frameFormat) return;
      this.frameFormat = value;
    } else if (key === "colors") {
      const count = colorCount(value);
      if ((count === null && value !== "full") || count === this.colorCount) return;
      this.colorCount = count;
    } else if (key === "quality") {
      const quality = jpegQuality(value, this.jpegQuality);
      if (quality === this.jpegQuality) return;
      this.jpegQuality = quality;
    } else if (key === "dither") {
      if (value !== ditherMode(value) || value === this.dither) return;
      this.dither = value;
    } else {
      return;
    }
    this.baselines.clear();
  }

  private async dispatchLive(message: ClientMessage): Promise<void> {
    if (
      message.kind === "hello" ||
      message.kind === "ready" ||
      message.kind === "features" ||
      message.kind === "formats"
    ) {
      if (message.kind === "hello" || message.kind === "ready") {
        this.send(formatError("handshake is already complete"));
      }
      return;
    }
    if (message.kind === "stop") {
      this.stopPage(message.pageId);
      return;
    }
    if (message.kind === "prefer") return this.applyPreference(message.key, message.value);
    if (message.kind === "list") {
      this.sendPageList();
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
      await this.openPage();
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
      await this.closePage(message.pageId);
      return;
    }
    if (message.kind === "test") {
      const format = isFrameFormat(message.format) ? message.format : null;
      if (!format || !this.formats.includes(format)) {
        this.send(formatError("unsupported format"));
        return;
      }
      const width = message.width ?? TEST_IMAGE_WIDTH;
      const height = message.height ?? TEST_IMAGE_HEIGHT;
      const problem = viewportError(width, height, undefined);
      if (problem) {
        this.send(formatError(problem));
        return;
      }
      const png = await captureTestArticle(this.pool, this.origin, width, height, this.darkMode);
      const image = transcodePng(png, { ...this.frameOptions(), format });
      this.outbound.pair(formatTest(format, image.width, image.height, image.bytes.byteLength), image.bytes);
      return;
    }
    if ("pageId" in message && !this.pages.has(message.pageId)) {
      this.send(formatError("unknown page"));
      return;
    }
    if (message.kind === "dialogreply") {
      const pending = this.dialogs.get(message.pageId);
      if (!pending || pending.id !== message.dialogId) {
        this.send(formatError("unknown dialog"));
      } else if (!pending.prompt && message.value) {
        this.send(formatError("invalid DIALOGREPLY"));
      } else {
        this.dialogs.delete(message.pageId);
        pending.resolve(message.action === "ok" ? message.value : null);
      }
      return;
    }
    if (message.kind === "auth") {
      this.answerAuth(message.pageId, message.scheme, message.value);
      return;
    }
    if ("pageId" in message) this.busyPages.add(message.pageId);
    if (message.kind === "nav") {
      await this.navigate(message.pageId, message.url);
      return;
    }
    if (message.kind === "back" || message.kind === "forward") {
      await this.travel(message.pageId, message.kind);
      return;
    }
    if (message.kind === "reload") {
      await this.reloadPage(message.pageId);
      return;
    }
    if (message.kind === "view") {
      const page = this.pages.get(message.pageId);
      const problem = viewportError(message.width, message.height, message.scale);
      if (problem || !page) {
        this.send(formatError(problem ?? "unknown page", message.pageId));
        return;
      }
      await this.view(page, message.width, message.height, message.scale ?? this.scale);
      return;
    }
    if (message.kind === "getselection" || message.kind === "clearselection" || message.kind === "selectall") {
      if (!this.featureList.includes("selection")) {
        this.send(formatError("selection is not negotiated"));
        return;
      }
      if (!this.remote) return;
      const { pageId } = message;
      try {
        if (message.kind === "getselection") {
          const text = await this.remote.selectedText(pageId, this.selectionLimit);
          if (text === null || Buffer.byteLength(text) > this.selectionLimit) {
            this.send(formatError("selection too large", pageId));
          } else if (!text) {
            this.send(formatText(pageId, 0));
          } else {
            const bytes = new TextEncoder().encode(text);
            this.outbound.pair(formatText(pageId, bytes.length), bytes);
          }
          return;
        }
        await this.remote.changeSelection(
          pageId,
          message.kind === "clearselection" ? "clear" : message.document ? "document" : "all",
        );
      } catch {
        this.send(formatError("selection failed", pageId));
        return;
      }
      await this.emitSnapshot(pageId);
      return;
    }
    if (message.kind === "search" || message.kind === "next" || message.kind === "prev" || message.kind === "clear") {
      if (!this.search) {
        this.send(formatError("search is not negotiated"));
        return;
      }
      const pageId = message.pageId;
      if (message.kind === "search") {
        await this.runFind(pageId, message.query, 1);
        return;
      }
      if (message.kind === "clear") {
        await this.clearFind(pageId);
        return;
      }
      const step = message.kind === "next" ? 1 : -1;
      await this.stepFind(pageId, step);
      return;
    }
    if (message.kind === "refresh") {
      await this.emitSnapshot(message.pageId, false, message.full);
      return;
    }
    if (message.kind === "scroll") {
      if (!this.scroll) {
        this.send(formatError("scroll is not negotiated"));
        return;
      }
      const pageId = message.pageId;
      if (!this.remote) return;
      const { x, y, mouseX, mouseY } = message;
      if (mouseX === -1) {
        await this.remote.scrollTo(pageId, x, y);
      } else {
        const page = this.pages.get(pageId);
        if (!page || !this.inside(page, mouseX, mouseY)) {
          this.send(formatError("invalid SCROLL"));
          return;
        }
        await this.remote.wheel(pageId, mouseX, mouseY, x, y);
      }
      await this.emitSnapshot(pageId);
      return;
    }
    if (message.kind === "mouse") {
      const page = this.pages.get(message.pageId);
      if (!page || !this.inside(page, message.x, message.y)) return;
      await this.remote?.move(page.id, message.x, message.y, message.modifiers);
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
      if (!this.remote) return;
      await this.remote.down(pageId, point.x, point.y, button, count, modifiers);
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
      if (!this.remote) return;
      await this.gestureLoad(pageId, async () => {
        const remote = this.remote;
        if (!remote || !this.pages.has(pageId)) return;
        await remote.up(pageId, point.x, point.y, button, count, modifiers);
        if (!this.pages.has(pageId)) return;
        await remote.settle(pageId);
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
      if (!this.remote) return;
      await this.gestureLoad(pageId, async () => {
        const remote = this.remote;
        if (!remote || !this.pages.has(pageId)) return;
        await remote.click(pageId, point.x, point.y, button, count, modifiers);
        if (!this.pages.has(pageId)) return;
        await remote.settle(pageId);
      });
      return;
    }
    if (message.kind === "type") {
      const pageId = message.pageId;
      const page = this.pages.get(pageId);
      if (!this.remote || !page?.textFocus) return;
      await this.gestureLoad(pageId, async () => {
        await this.remote?.type(pageId, message.text);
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
      const page = this.pages.get(pageId);
      if (!this.remote || !page?.textFocus) return;
      await this.gestureLoad(pageId, async () => {
        await this.remote?.press(pageId, name, message.modifiers);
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
    this.sentViews.delete(pageId);
    this.uploads.revokePage(this, pageId);
    this.cancelAuth(pageId);
    this.cancelDialog(pageId);
    await this.remote.closePage(pageId);
    console.info(`prp page close ${pageId}`);
    this.sendPageList();
  }

  private async noteBrowserClosed(pageId: number): Promise<void> {
    if (!this.pages.has(pageId)) return;
    this.pages.delete(pageId);
    this.finds.delete(pageId);
    this.baselines.delete(pageId);
    this.sentViews.delete(pageId);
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
    const policy = this.newpage ? this.popupPolicy : "block";
    if (policy === "block" || (policy === "allow" && (!this.multipage || this.pages.size >= MAX_PAGES))) {
      await remote.dismiss(page);
      return;
    }
    if (policy === "samepage") {
      const raw = await remote.popupUrl(page);
      await remote.dismiss(page);
      const target = openerId !== null && this.pages.has(openerId) ? openerId : this.lowestPage()?.id;
      if (target === undefined || raw === "about:blank") return;
      this.busyPages.add(target);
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
    this.busyPages.add(id);
    await this.gestureLoad(id, () => remote.settle(id));
  }

  private async navigate(pageId: number, raw: string): Promise<void> {
    const remote = this.remote;
    if (!remote || !this.pages.has(pageId)) return;
    const url = resolveNavigation(raw, this.origin, this.searchPrefix);
    if (!url) {
      this.send(formatError("navigation url is not allowed", pageId));
      return;
    }
    this.finds.delete(pageId);
    const signal = remote.beginLoad(pageId);
    this.send(formatStatus(pageId, 1, url));
    let failed = false;
    try {
      const path = url === "about:blank" ? url : new URL(url).pathname;
      console.info(`prp navigate ${path}`);
      const loaded = await remote.withLoad(pageId, () => {
        const current = this.remote;
        if (!current) return Promise.resolve();
        return current.goto(pageId, url);
      });
      if (this.closed || !this.remote || !this.pages.has(pageId)) return;
      if (!signal.aborted && loaded) await this.pauseAfterLoad(signal);
    } catch (error) {
      if (this.closed) return;
      if (!(signal.aborted || isNavigationStopped(error))) {
        failed = true;
        console.info("prp navigate failed");
        this.send(formatError("navigation failed", pageId));
        if (this.remote && this.pages.has(pageId)) this.send(formatStatus(pageId, 0, this.remote.url(pageId)));
      }
    } finally {
      remote.finishLoad(pageId);
    }
    if (failed || this.closed || !this.remote || !this.pages.has(pageId)) return;
    await this.emitSnapshot(pageId);
  }

  private async travel(pageId: number, direction: "back" | "forward"): Promise<void> {
    const remote = this.remote;
    if (!remote || !this.pages.has(pageId)) return;
    this.finds.delete(pageId);
    const signal = remote.beginLoad(pageId);
    this.send(formatStatus(pageId, 1, remote.url(pageId)));
    let loaded = false;
    try {
      loaded = await remote.withLoad(pageId, async () => {
        const current = this.remote;
        if (!current) return;
        if (direction === "back") await current.back(pageId);
        else await current.forward(pageId);
      });
      if (this.closed || !this.remote || !this.pages.has(pageId)) return;
      if (!signal.aborted && loaded) await this.pauseAfterLoad(signal);
    } catch (error) {
      if (this.closed) return;
      if (!(signal.aborted || isNavigationStopped(error))) this.send(formatError("navigation failed", pageId));
    } finally {
      remote.finishLoad(pageId);
    }
    if (this.closed || !this.remote || !this.pages.has(pageId)) return;
    await this.emitSnapshot(pageId);
  }

  private async reloadPage(pageId: number): Promise<void> {
    const remote = this.remote;
    if (!remote || !this.pages.has(pageId)) return;
    const current = remote.url(pageId);
    this.finds.delete(pageId);
    const signal = remote.beginLoad(pageId);
    this.send(formatStatus(pageId, 1, current));
    let failed = false;
    try {
      const path = current === "about:blank" ? current : new URL(current).pathname;
      console.info(`prp reload ${path}`);
      const loaded = await remote.withLoad(pageId, () => {
        const next = this.remote;
        if (!next) return Promise.resolve();
        return next.reload(pageId);
      });
      if (this.closed || !this.remote || !this.pages.has(pageId)) return;
      if (!signal.aborted && loaded) await this.pauseAfterLoad(signal);
    } catch (error) {
      if (this.closed) return;
      if (!(signal.aborted || isNavigationStopped(error))) {
        failed = true;
        console.info("prp reload failed");
        this.send(formatError("navigation failed", pageId));
        if (this.remote && this.pages.has(pageId)) this.send(formatStatus(pageId, 0, this.remote.url(pageId)));
      }
    } finally {
      remote.finishLoad(pageId);
    }
    if (failed || this.closed || !this.remote || !this.pages.has(pageId)) return;
    await this.emitSnapshot(pageId);
  }

  private async view(page: PageState, width: number, height: number, scale: number): Promise<void> {
    const remote = this.remote;
    if (!remote || !this.pages.has(page.id)) return;
    const scaleChanged = scale !== remote.viewportScale;
    if (scaleChanged) {
      for (const id of this.pages.keys()) this.busyPages.add(id);
      await remote.setZoom(scale);
    }
    if (page.width !== width || page.height !== height || !scaleChanged) {
      await remote.resize(page.id, width, height);
    }
    page.width = width;
    page.height = height;
    this.scale = scale;
    if (scaleChanged) return this.snapshotAll();
    this.baselines.delete(page.id);
    await this.emitSnapshot(page.id);
  }

  private async snapshotAll(): Promise<void> {
    this.baselines.clear();
    for (const item of [...this.pages.values()].sort((left, right) => left.id - right.id)) {
      await this.emitSnapshot(item.id);
    }
  }

  private async runFind(pageId: number, query: string, index: number): Promise<void> {
    if (!this.remote || !this.pages.has(pageId)) return;
    const had = this.finds.has(pageId);
    let result;
    try {
      result = await this.remote.find(pageId, query, index);
    } catch {
      this.send(formatError("search failed", pageId));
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
      this.send(formatError("search failed", pageId));
      return;
    }
    if (had && !this.closed && this.pages.has(pageId)) await this.emitSnapshot(pageId);
  }

  private async emitSnapshot(pageId: number, spontaneous = false, full = false): Promise<void> {
    const remote = this.remote;
    const page = this.pages.get(pageId);
    if (!remote || !page || this.closed || !remote.has(pageId)) return;
    this.busyPages.add(pageId);
    let snap: Capture;
    let frame: { header: string; bytes: Uint8Array } | null;
    try {
      snap = await remote.capture(pageId, this.featureList.includes("selection"));
      if (this.closed || !this.pages.has(pageId)) return;
      const rendered = this.partial || this.updates ? this.renderPicture(snap.png) : null;
      if (spontaneous && this.sentViews.get(pageId) === this.viewKey(snap) && this.pictureUnchanged(pageId, rendered)) {
        return;
      }
      if (spontaneous) {
        console.info(`prp changed ${pageId}`);
        this.send(formatChanged(pageId));
      }
      frame = this.prepareFrame(pageId, snap.png, rendered, full);
    } catch {
      if (this.closed || !remote.has(pageId)) return;
      this.baselines.delete(pageId);
      this.sentViews.delete(pageId);
      this.send(formatError("snapshot failed", pageId));
      this.send(formatStatus(pageId, 0, remote.url(pageId)));
      return;
    }
    page.textFocus = snap.focus !== "none";
    this.send(formatTitle(pageId, snap.title));
    this.send(formatHistory(pageId, snap.canBack, snap.canForward));
    if (this.scroll) {
      this.send(
        formatSize(pageId, snap.contentWidth, snap.contentHeight, snap.scrollable ? 1 : 0, snap.scrollX, snap.scrollY),
      );
    }
    if (frame) this.outbound.pair(frame.header, frame.bytes);
    this.send(formatMap(pageId, snap.areas.length));
    for (const area of snap.areas) this.send(formatArea(pageId, area));
    this.send(formatFocus(pageId, snap.focus));
    if (snap.selectionLength !== undefined) this.send(formatSelection(pageId, snap.selectionLength));
    this.send(formatStatus(pageId, 0, snap.url));
    this.sentViews.set(pageId, this.viewKey(snap));
  }

  // Spontaneous updates already follow a slow paint. With those off, hold the
  // snapshot until PRP_LOAD_DELAY_MS after the document load event. STOP ends the wait.
  private async pauseAfterLoad(signal?: AbortSignal): Promise<void> {
    if (this.updateInterval !== null || this.loadDelayMs <= 0 || this.closed || signal?.aborted) return;
    await new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", finish);
        resolve();
      };
      timer = setTimeout(finish, this.loadDelayMs);
      signal?.addEventListener("abort", finish, { once: true });
    });
  }

  // A click, key, or popup load can be stopped. The snapshot is the page that remains.
  private async gestureLoad(pageId: number, action: () => Promise<void>): Promise<void> {
    const remote = this.remote;
    if (!remote || !this.pages.has(pageId)) return;
    const signal = remote.beginLoad(pageId);
    let loaded = false;
    try {
      loaded = await remote.withLoad(pageId, action);
      if (this.closed || !this.pages.has(pageId)) return;
      if (!signal.aborted && loaded) await this.pauseAfterLoad(signal);
    } catch (error) {
      if (this.closed) return;
      if (!(signal.aborted || isNavigationStopped(error))) throw error;
    } finally {
      remote.finishLoad(pageId);
    }
    if (this.closed || !this.pages.has(pageId)) return;
    await this.emitSnapshot(pageId);
  }

  private frameOptions(): {
    format: FrameFormat;
    quality: number;
    colors: 2 | 16 | 216 | 256 | null;
    dither: "n" | "d" | "p";
  } {
    return {
      format: this.frameFormat,
      quality: this.jpegQuality,
      colors: this.colorCount,
      dither: this.dither,
    };
  }

  private renderPicture(png: Uint8Array): { pixels: Uint8Array; width: number; height: number } {
    const { data, width, height } = decodePng(png);
    return { pixels: framePixels(data, width, height, this.frameOptions()), width, height };
  }

  // Title, history, scroll, focus, url, and every area. The picture is compared separately.
  private viewKey(snap: Capture): string {
    const size = this.scroll
      ? [snap.contentWidth, snap.contentHeight, snap.scrollable ? 1 : 0, snap.scrollX, snap.scrollY]
      : null;
    return JSON.stringify([
      snap.title,
      snap.canBack,
      snap.canForward,
      size,
      snap.focus,
      snap.selectionLength,
      snap.url,
      snap.areas.map((area) => [area.id, area.x, area.y, area.w, area.h, area.type, area.href ?? null]),
    ]);
  }

  private pictureUnchanged(
    pageId: number,
    rendered: { pixels: Uint8Array; width: number; height: number } | null,
  ): boolean {
    if (!rendered) return false;
    const previous = this.baselines.get(pageId);
    if (!previous || previous.width !== rendered.width || previous.height !== rendered.height) return false;
    return dirtyRect(previous.pixels, rendered.pixels, rendered.width, rendered.height) === null;
  }

  private prepareFrame(
    pageId: number,
    png: Uint8Array,
    rendered: { pixels: Uint8Array; width: number; height: number } | null,
    full = false,
  ): { header: string; bytes: Uint8Array } | null {
    const options = this.frameOptions();
    if (!rendered) {
      const { format, width, height, bytes } = transcodePng(png, options);
      return { header: formatFrame(pageId, format, width, height, bytes.byteLength), bytes };
    }
    const { pixels, width, height } = rendered;
    // `full` is REFRESH's whole-image request. It skips the dirty rectangle.
    if (!this.partial || full) {
      this.baselines.set(pageId, { width, height, pixels });
      const bytes =
        options.format === "png" && options.colors === null ? png : encodePixels(pixels, width, height, options);
      return { header: formatFrame(pageId, options.format, width, height, bytes.byteLength), bytes };
    }
    const previous = this.baselines.get(pageId);
    if (previous && previous.width === width && previous.height === height) {
      const rect = dirtyRect(previous.pixels, pixels, width, height);
      if (!rect) return null;
      if (rect.w !== width || rect.h !== height) {
        const { x, y, w, h } = rect;
        const bytes = encodePixels(cropRgba(pixels, width, x, y, w, h), w, h, options);
        this.baselines.set(pageId, { width, height, pixels });
        return { header: formatFrame(pageId, options.format, w, h, bytes.byteLength, x, y), bytes };
      }
    }
    const bytes =
      options.format === "png" && options.colors === null ? png : encodePixels(pixels, width, height, options);
    this.baselines.set(pageId, { width, height, pixels });
    return { header: formatFrame(pageId, options.format, width, height, bytes.byteLength), bytes };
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
      try {
        await task();
      } catch (error) {
        if (this.closed) return;
        console.error("prp command failed", error instanceof Error ? error.message : "error");
        this.send(formatError("internal error"));
      } finally {
        this.busyPages.clear();
      }
    });
  }

  private notePageChanged(pageId: number): void {
    if (this.closed || this.busyPages.has(pageId) || this.updateInterval === null || !this.pages.has(pageId)) return;
    this.planUpdate(pageId);
  }

  private planUpdate(pageId: number): void {
    if (this.closed || this.updateInterval === null || this.updateTimers.has(pageId) || !this.pages.has(pageId)) return;
    const wait = Math.max(0, (this.lastUpdateAt.get(pageId) ?? 0) + this.updateInterval - Date.now());
    const timer = setTimeout(() => {
      this.enqueue(async () => {
        if (this.updateTimers.get(pageId) !== timer) return;
        this.updateTimers.delete(pageId);
        if (this.closed || this.updateInterval === null || !this.remote || !this.pages.has(pageId)) return;
        await this.emitSnapshot(pageId, true);
        this.lastUpdateAt.set(pageId, Date.now());
      });
    }, wait);
    this.updateTimers.set(pageId, timer);
  }

  private failHandshake(text: string): void {
    this.send(formatError(text));
    this.finish(1000, text);
  }

  private stopTimers(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.clearUpdateTimers();
  }

  private clearUpdateTimers(): void {
    for (const timer of this.updateTimers.values()) clearTimeout(timer);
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
    this.cancelInteractions();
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
    this.cancelInteractions();
    this.stopTimers();
    this.onClosed();
    this.downloads.revokeOwner(this);
    const uploadsClosed = this.uploads.revokeOwner(this);
    console.info(`prp session ${id.slice(0, 8)} park`);
    const drain = uploadsClosed
      .then(() => this.drainChain())
      .then(() => {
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

  private async releaseHeld(reason: string): Promise<void> {
    if (this.closed || this.suppressPark) return;
    // Bun can run the socket close handler before close() returns.
    this.suppressPark = true;
    console.info(`prp session ${this.sessionId.slice(0, 8)} release`);
    this.send(formatShutdown(reason));
    this.closed = true;
    this.registered = false;
    this.cancelInteractions();
    this.stopTimers();
    this.onClosed();
    this.downloads.revokeOwner(this);
    const uploadsClosed = this.uploads.revokeOwner(this);
    try {
      this.socket.close(1001, reason);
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
    if (this.resumeId && (this.phase === "hello" || this.phase === "offer")) {
      this.remoteClose = this.registry.discardFailedResume(this.resumeId, this.origin);
    }
    this.dropBrowser = true;
    this.suppressPark = true;
    this.closed = true;
    this.cancelInteractions();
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

  private async requestDialog(pageId: number, dialog: Dialog): Promise<void> {
    const type = dialog.type();
    const remote = this.remote;
    if (
      this.closed ||
      !remote ||
      !this.pages.has(pageId) ||
      this.dialogs.has(pageId) ||
      (type !== "alert" && type !== "confirm" && type !== "prompt")
    ) {
      return dialog.dismiss();
    }
    const duringLoad = remote.hasLoad(pageId);
    const id = this.nextDialogId++;
    const origin = new URL(remote.url(pageId)).origin;
    const value = await new Promise<string | null>((resolve) => {
      this.dialogs.set(pageId, { id, prompt: type === "prompt", resolve });
      this.send(formatDialog(pageId, id, type, origin, dialog.message()));
      if (type === "prompt") this.send(formatDialogDefault(pageId, id, dialog.defaultValue()));
    });
    if (value === null) await dialog.dismiss();
    else await dialog.accept(type === "prompt" ? value : undefined);
    // A timer can open a dialog when no command is taking a snapshot.
    if (!this.closed && !duringLoad && !remote.hasLoad(pageId)) {
      this.enqueue(() => this.emitSnapshot(pageId));
    }
  }

  private cancelInteractions(): void {
    this.cancelAuth();
    for (const id of this.dialogs.keys()) this.cancelDialog(id);
  }

  private cancelDialog(pageId: number): void {
    const pending = this.dialogs.get(pageId);
    if (!pending) return;
    this.dialogs.delete(pageId);
    if (!this.closed) this.send(formatDialogEnd(pageId, pending.id));
    pending.resolve(null);
  }

  private requestBasic(pageId: number, origin: string, realm: string): Promise<string | null> {
    if (this.closed || !this.auth || !this.pages.has(pageId)) return Promise.resolve(null);
    const key = `${pageId}\0${origin}\0${realm}`;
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
      const remote = this.remote;
      if (!remote || !this.pages.has(pageId)) return;
      this.busyPages.add(pageId);
      const signal = remote.beginLoad(pageId);
      try {
        await remote.waitForNewerNav(pageId, seen);
        if (this.closed || !this.remote || !this.pages.has(pageId)) return;
        if (!signal.aborted && remote.mainNavCount(pageId) > seen) await this.pauseAfterLoad(signal);
      } catch (error) {
        if (this.closed) return;
        if (!(signal.aborted || isNavigationStopped(error))) throw error;
      } finally {
        remote.finishLoad(pageId);
      }
      if (this.closed || !this.pages.has(pageId)) return;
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
