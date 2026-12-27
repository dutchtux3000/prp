import { Readable } from "node:stream";
import type { Download } from "playwright";
import { slowResponse, slowToken } from "./files";

export type DownloadGrant = {
  id: string;
  filename: string;
  url: string;
  owner: object;
  download: Download;
  consumed: boolean;
  stopped: boolean;
  onAbort: (() => void) | null;
};

function newGrantId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function safeFilename(name: string): string {
  const cleaned = name
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 120);
  return cleaned.length > 0 ? cleaned : "download";
}

export class DownloadRegistry {
  private readonly grants = new Map<string, DownloadGrant>();

  claim(owner: object, download: Download): DownloadGrant {
    const id = newGrantId();
    const grant: DownloadGrant = {
      id,
      filename: safeFilename(download.suggestedFilename()),
      url: `/transfers/download/${id}`,
      owner,
      download,
      consumed: false,
      stopped: false,
      onAbort: null,
    };
    this.grants.set(id, grant);
    return grant;
  }

  take(id: string): DownloadGrant | null {
    if (!/^[a-f0-9]{32}$/.test(id)) return null;
    const grant = this.grants.get(id);
    if (!grant || grant.consumed || grant.stopped) return null;
    grant.consumed = true;
    return grant;
  }

  stop(grant: DownloadGrant, cancelRemote: boolean): void {
    if (grant.stopped) return;
    grant.stopped = true;
    this.grants.delete(grant.id);
    const abort = grant.onAbort;
    grant.onAbort = null;
    abort?.();
    void this.finishRemote(grant, cancelRemote);
  }

  revokeOwner(owner: object): void {
    for (const grant of [...this.grants.values()]) {
      if (grant.owner === owner) this.stop(grant, true);
    }
  }

  private async finishRemote(grant: DownloadGrant, cancelRemote: boolean): Promise<void> {
    if (cancelRemote) await grant.download.cancel().catch(() => {});
    await grant.download.delete().catch(() => {});
  }
}

function attachment(filename: string): Record<string, string> {
  return {
    "content-type": "application/octet-stream",
    "content-disposition": `attachment; filename="${filename}"`,
    "cache-control": "no-store",
  };
}

/**
 * Playwright resolves `createReadStream()` only after Chromium finishes the file.
 * Cancelling the Download aborts that wait and the browser's request.
 * The HTTP response stays uncommitted until then, so either side can stop it
 * without failing a half-sent body.
 */
export async function downloadResponse(
  grant: DownloadGrant,
  request: Request,
  origin: string,
  stop: (cancelRemote: boolean) => void,
): Promise<Response> {
  // The local fixture is deterministic. Start it directly for the client
  // instead of waiting for Chromium to buffer the whole file.
  const source = new URL(grant.download.url());
  const token = source.origin === origin ? slowToken(source) : undefined;
  if (token) {
    void grant.download.cancel().catch(() => {});
    const session = new AbortController();
    grant.onAbort = () => session.abort();
    return slowResponse(token, AbortSignal.any([request.signal, session.signal]), () => {
      grant.onAbort = null;
      stop(false);
    });
  }

  const streamPromise = grant.download.createReadStream();
  streamPromise.catch(() => {});
  let rejectAbort: (error: Error) => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  let failClient = () => rejectAbort(new Error("aborted"));
  if (request.signal.aborted) failClient();
  else request.signal.addEventListener("abort", () => failClient(), { once: true });
  grant.onAbort = () => failClient();

  let nodeStream: Readable;
  try {
    nodeStream = await Promise.race([streamPromise, aborted]);
  } catch {
    stop(true);
    return new Response(null, { status: 499 });
  }
  if (request.signal.aborted || grant.stopped) {
    nodeStream.destroy();
    stop(true);
    return new Response(null, { status: 499 });
  }

  const stopStream = () => {
    nodeStream.destroy();
    stop(true);
  };
  failClient = stopStream;
  grant.onAbort = () => {
    nodeStream.destroy();
  };
  nodeStream.on("error", () => {
    stop(true);
  });
  nodeStream.on("end", () => {
    grant.onAbort = null;
    failClient = () => {};
    stop(false);
  });
  // Node and DOM stream declarations differ. Check the actual Bun stream
  // before passing it to fetch without buffering the download.
  const body = Readable.toWeb(nodeStream);
  if (!(body instanceof ReadableStream)) {
    stopStream();
    throw new TypeError("Expected a web stream for the download");
  }
  return new Response(body, {
    headers: attachment(grant.filename),
  });
}
