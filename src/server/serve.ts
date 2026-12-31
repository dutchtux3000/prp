import { isIP } from "node:net";
import { authResponse } from "./auth";
import { CONFIG_FILENAME, type ServerConfig } from "./config";
import { aboutResponse } from "./about-page";
import { configResponse } from "./config-page";
import { searchPrefix } from "./location";
import { BrowserPool } from "./browser";
import { browserClientSource } from "./client-bundle.ts" with { type: "macro" };
import { downloadResponse, DownloadRegistry } from "./downloads";
import { cancelUpload, uploadResponse, UploadRegistry } from "./uploads";
import { fileResponse } from "./files";
import { Outbound } from "./outbound";
import { DEFAULT_RESUME_TTL_MS, ResumeRegistry } from "./resume";
import { loadDelayMsFromEnv } from "./load-delay";
import { assertPinnedRuntime } from "./runtime";
import { articleMedia } from "./article-media";
import { stallHoldResponse } from "./stall";
import { PrpSession } from "./session";
import clientCss from "../client/client.css" with { type: "text" };
import clientHtml from "../client/index.html" with { type: "text" };
import scrollHtml from "./pages/scroll.html" with { type: "text" };
import anchorHtml from "./pages/anchor.html" with { type: "text" };
import downloadPage from "./pages/download.html" with { type: "text" };
import fixtureHtml from "./pages/fixture.html" with { type: "text" };
import dialogsHtml from "./pages/dialogs.html" with { type: "text" };
import settleHtml from "./pages/settle.html" with { type: "text" };
import formsHtml from "./pages/forms.html" with { type: "text" };
import pointerHtml from "./pages/pointer.html" with { type: "text" };
import dragHtml from "./pages/drag.html" with { type: "text" };
import pickersHtml from "./pages/pickers.html" with { type: "text" };
import testsHtml from "./pages/index.html" with { type: "text" };
import popupChildHtml from "./pages/popup-child.html" with { type: "text" };
import popupHtml from "./pages/popup.html" with { type: "text" };
import searchHtml from "./pages/search.html" with { type: "text" };
import updatesHtml from "./pages/updates.html" with { type: "text" };
import uploadHtml from "./pages/upload.html" with { type: "text" };
import uaHtml from "./pages/ua.html" with { type: "text" };
import articleHtml from "./pages/article.html" with { type: "text" };
import stallHtml from "./pages/stall.html" with { type: "text" };

export { slowDownloadState } from "./files";

export type ServerOptions = {
  port?: number;
  hostname?: string;
  handshakeTimeoutMs?: number;
  resumeTtlMs?: number;
  loadDelayMs?: number;
  selectionLimit?: number;
  searchEngine?: string;
  trustedProxy?: string;
  publicOrigin?: string;
  pool?: BrowserPool;
  /** Lay the page out at viewport/scale and scale the picture back. Default is CSS zoom. */
  renderZoom?: boolean;
  /** TOML file `/config` reads and writes. Defaults to `prp.toml` in the working directory. */
  configPath?: string;
};

export type RunningServer = {
  port: number;
  hostname: string;
  origin: string;
  pool: BrowserPool;
  stop: () => Promise<void>;
};

type SocketData = {
  outbound?: Outbound;
  session?: PrpSession;
};

// 0.0.0.0 and :: accept connections, but they are not page origins. The browser
// reaches this process through the loopback address on the same port.
function reachableHost(bindHost: string): string {
  if (bindHost === "0.0.0.0" || bindHost === "::") return "127.0.0.1";
  return bindHost;
}

// Bun types every HTML import as HTMLBundle, even with the text loader.
function htmlText(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("Expected HTML loaded as text");
  return value;
}

const assets = {
  html: htmlText(clientHtml),
  css: clientCss,
  js: browserClientSource(),
};

const pages: Record<string, string> = {
  "/tests": htmlText(testsHtml),
  "/tests/scroll": htmlText(scrollHtml),
  "/tests/anchor": htmlText(anchorHtml),
  "/tests/fixture": htmlText(fixtureHtml),
  "/tests/forms": htmlText(formsHtml),
  "/tests/pointer": htmlText(pointerHtml),
  "/tests/drag": htmlText(dragHtml),
  "/tests/pickers": htmlText(pickersHtml),
  "/tests/search": htmlText(searchHtml),
  "/tests/dialogs": htmlText(dialogsHtml),
  "/tests/settle": htmlText(settleHtml),
  "/tests/updates": htmlText(updatesHtml),
  "/tests/upload": htmlText(uploadHtml),
  "/tests/download": htmlText(downloadPage),
  "/tests/popup": htmlText(popupHtml),
  "/tests/popup-child": htmlText(popupChildHtml),
  "/tests/ua": htmlText(uaHtml),
  "/tests/article": htmlText(articleHtml),
};

function stallToken(raw: string | null): string {
  if (raw && /^[A-Za-z0-9_-]{1,64}$/.test(raw)) return raw;
  return "plain";
}

function html(body: string, contentType: string): Response {
  return new Response(body, {
    headers: {
      "content-type": contentType,
      "cache-control": "no-store",
    },
  });
}

function jpeg(body: Uint8Array<ArrayBuffer>): Response {
  return new Response(body, {
    headers: {
      "content-type": "image/jpeg",
      "cache-control": "no-store",
    },
  });
}

export async function startServer(options: ServerOptions = {}): Promise<RunningServer> {
  assertPinnedRuntime();
  const { trustedProxy, publicOrigin } = options;
  if (trustedProxy !== undefined || publicOrigin !== undefined) {
    if (!trustedProxy || !isIP(trustedProxy)) throw new Error("PRP_TRUSTED_PROXY must be a proxy IP address");
    if (
      !publicOrigin ||
      !URL.canParse(publicOrigin) ||
      !/^https?:\/\//.test(publicOrigin) ||
      new URL(publicOrigin).origin !== publicOrigin
    ) {
      throw new Error("PRP_PUBLIC_ORIGIN must be a canonical HTTP(S) origin without a trailing slash");
    }
  }
  const search = searchPrefix(options.searchEngine);
  const configPath = options.configPath ?? CONFIG_FILENAME;
  const runningConfig: ServerConfig = {
    searchEngine: search,
    zoom: options.renderZoom === true ? "render" : "css",
  };
  const selectionLimit = options.selectionLimit ?? Number(process.env.PRP_SELECTION_LIMIT ?? 1_048_576);
  if (!Number.isSafeInteger(selectionLimit) || selectionLimit < 1) throw new Error("Invalid selection byte limit");
  const pool = options.pool ?? new BrowserPool(options.renderZoom === true);
  const ownsPool = options.pool === undefined;
  if (ownsPool) await pool.start();
  const hostname = options.hostname ?? "127.0.0.1";
  const originHost = reachableHost(hostname);
  const handshakeTimeoutMs = options.handshakeTimeoutMs ?? 10_000;
  const loadDelayMs = options.loadDelayMs ?? loadDelayMsFromEnv();
  const sessions = new Set<PrpSession>();
  const downloads = new DownloadRegistry();
  const uploads = new UploadRegistry();
  const registry = new ResumeRegistry(options.resumeTtlMs ?? DEFAULT_RESUME_TTL_MS);

  const server = Bun.serve<SocketData>({
    hostname,
    port: options.port ?? 0,
    error(error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return new Response(null, { status: 499 });
      }
      console.error("prp request failed");
      return new Response("internal error", { status: 500 });
    },
    async fetch(req, server) {
      const url = new URL(req.url);
      if (url.pathname === "/prp") {
        if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
          return new Response("expected websocket", { status: 426 });
        }
        const originHeader = req.headers.get("origin");
        const expected = publicOrigin ?? `http://${url.host}`;
        if (
          (trustedProxy && server.requestIP(req)?.address !== trustedProxy) ||
          (originHeader !== null && originHeader !== expected)
        ) {
          return new Response("forbidden", { status: 403 });
        }
        const data: SocketData = {};
        const upgraded = server.upgrade(req, { data });
        if (!upgraded) return new Response("upgrade failed", { status: 400 });
        return undefined;
      }
      if (url.pathname === "/healthz") {
        return Response.json({ ok: pool.ready });
      }
      const transferId = /^\/transfers\/download\/([^/]+)$/.exec(url.pathname)?.[1];
      if (transferId !== undefined) {
        if (req.method !== "GET") return new Response("method not allowed", { status: 405 });
        const grant = downloads.take(transferId);
        if (!grant) return new Response("not found", { status: 404 });
        // Playwright may wait for Chromium to finish before sending any bytes.
        server.timeout(req, 0);
        console.info("prp download stream");
        return downloadResponse(grant, req, publicOrigin ?? listenerOrigin, (cancelRemote) =>
          downloads.stop(grant, cancelRemote),
        );
      }
      const uploadId = /^\/transfers\/upload\/([^/]+)$/.exec(url.pathname)?.[1];
      if (uploadId !== undefined) {
        if (req.method !== "POST" && req.method !== "DELETE") {
          return new Response("method not allowed", { status: 405 });
        }
        const grant = uploads.take(uploadId);
        if (!grant) return new Response("not found", { status: 404 });
        server.timeout(req, 0);
        console.info("prp upload stream");
        if (req.method === "DELETE") return cancelUpload(grant);
        return uploadResponse(grant, req);
      }
      if (url.pathname.startsWith("/files/slow/")) server.timeout(req, 0);
      const file = fileResponse(url, req);
      if (file) return file;
      if (url.pathname === "/config") return configResponse(req, configPath, runningConfig);
      if (url.pathname === "/about") {
        return aboutResponse(req, pool.userAgent(), (id) => {
          for (const session of sessions) {
            const facts = session.about();
            if (facts?.id === id) return facts;
          }
          return null;
        });
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        return new Response("method not allowed", { status: 405 });
      }
      if (url.pathname === "/") return html(assets.html, "text/html; charset=utf-8");
      if (url.pathname === "/assets/client.css") return html(assets.css, "text/css; charset=utf-8");
      if (url.pathname === "/assets/client.js") return html(assets.js, "text/javascript; charset=utf-8");
      const picture = articleMedia[url.pathname];
      if (picture) return jpeg(picture);
      if (url.pathname === "/tests/stall") {
        const token = stallToken(url.searchParams.get("token"));
        return html(stallHtml.replaceAll("__TOKEN__", token), "text/html; charset=utf-8");
      }
      const hold = /^\/tests\/stall\/hold\/([A-Za-z0-9_-]{1,64})$/.exec(url.pathname);
      if (hold?.[1]) {
        server.timeout(req, 0);
        return stallHoldResponse(hold[1], req.signal);
      }
      const page = pages[url.pathname];
      if (page) return html(page, "text/html; charset=utf-8");
      if (url.pathname === "/tests/auth") return authResponse(req);
      return new Response("not found", { status: 404 });
    },
    websocket: {
      data: {} as SocketData,
      idleTimeout: 120,
      maxPayloadLength: 1024 * 1024,
      open(ws) {
        const origin = publicOrigin ?? listenerOrigin;
        const outbound = new Outbound(ws);
        const session = new PrpSession(
          outbound,
          ws,
          pool,
          origin,
          handshakeTimeoutMs,
          downloads,
          uploads,
          registry,
          loadDelayMs,
          search,
          selectionLimit,
          () => {
            sessions.delete(session);
          },
        );
        ws.data.outbound = outbound;
        ws.data.session = session;
        sessions.add(session);
        session.start();
      },
      message(ws, message) {
        if (typeof message === "string") ws.data.session?.onMessage(message);
        else ws.data.session?.onMessage(new Uint8Array(message));
      },
      drain(ws) {
        ws.data.outbound?.onDrain();
      },
      close(ws, code, reason) {
        const text = typeof reason === "string" ? reason.replace(/[\r\n]+/g, " ").trim() : "";
        console.info(text ? `prp connection close ${code} ${text}` : `prp connection close ${code}`);
        const session = ws.data.session;
        ws.data.session = undefined;
        session?.dispose();
      },
      error(error) {
        console.error("prp socket error", error instanceof Error ? error.message : "error");
      },
    },
  });

  const port = server.port;
  if (port === undefined) {
    server.stop(true);
    if (ownsPool) await pool.stop();
    throw new Error("PRP requires a TCP listener");
  }
  const listenerOrigin: string = `http://${originHost}:${port}`;
  return {
    port,
    hostname,
    origin: listenerOrigin,
    pool,
    async stop() {
      await Promise.all([...sessions].map((session) => session.shutdown("server stopping")));
      await registry.closeAll();
      server.stop(true);
      if (ownsPool) await pool.stop();
    },
  };
}
