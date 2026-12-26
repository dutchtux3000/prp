import type { FileChooser } from "playwright";
import { safeFilename } from "./downloads";

export const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;

export type UploadPayload = {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
};

type UploadFailure = "aborted" | "too large";

class UploadError extends Error {
  constructor(readonly reason: UploadFailure) {
    super(reason);
  }
}

export class UploadGrant {
  consumed = false;
  private settled = false;
  private abort: AbortController | null = null;
  private pending: Promise<boolean> | null = null;

  constructor(
    readonly id: string,
    readonly url: string,
    readonly owner: object,
    readonly pageId: number,
    private readonly chooser: FileChooser,
    private readonly onDone: () => void,
    private readonly drop: () => void,
  ) {}

  get closed(): boolean {
    return this.settled;
  }

  attach(controller: AbortController): void {
    this.abort = controller;
    if (this.settled) controller.abort();
  }

  finish(file: UploadPayload | null): Promise<boolean> {
    if (this.pending) return this.pending.then(() => false);
    this.settled = true;
    this.drop();
    if (!file) this.abort?.abort();
    this.pending = this.apply(file);
    return this.pending;
  }

  private async apply(file: UploadPayload | null): Promise<boolean> {
    try {
      if (file) {
        await this.chooser.setFiles({
          name: file.name,
          mimeType: file.mimeType,
          buffer: Buffer.from(file.bytes),
        });
      } else {
        await this.chooser.setFiles([]);
      }
    } catch {
      // Dismissing an already gone chooser is harmless. Assigning a file failed.
      return file === null;
    }
    this.onDone();
    return true;
  }
}

function newGrantId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function filenameFromDisposition(header: string | null): string {
  if (!header) return "upload";
  const quoted = /filename="([^"]*)"/.exec(header);
  const plain = /filename=([^;\s]+)/.exec(header);
  return safeFilename((quoted?.[1] ?? plain?.[1]) || "upload");
}

export function mediaType(header: string | null): string {
  const value = header?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (value.length === 0 || value.length > 127 || !/^[\w.+-]+\/[\w.+-]+$/.test(value)) {
    return "application/octet-stream";
  }
  return value;
}

export class UploadRegistry {
  private readonly grants = new Map<string, UploadGrant>();

  claim(owner: object, pageId: number, chooser: FileChooser, onDone: () => void): UploadGrant {
    for (const grant of [...this.grants.values()]) {
      if (grant.owner === owner && grant.pageId === pageId) void grant.finish(null);
    }
    const id = newGrantId();
    const grant = new UploadGrant(id, `/transfers/upload/${id}`, owner, pageId, chooser, onDone, () => {
      this.grants.delete(id);
    });
    this.grants.set(id, grant);
    return grant;
  }

  take(id: string): UploadGrant | null {
    if (!/^[a-f0-9]{32}$/.test(id)) return null;
    const grant = this.grants.get(id);
    if (!grant || grant.consumed || grant.closed) return null;
    grant.consumed = true;
    return grant;
  }

  revokeOwner(owner: object): Promise<void> {
    const pending: Array<Promise<boolean>> = [];
    for (const grant of [...this.grants.values()]) {
      if (grant.owner === owner) pending.push(grant.finish(null));
    }
    return Promise.all(pending).then(() => {});
  }

  revokePage(owner: object, pageId: number): void {
    for (const grant of [...this.grants.values()]) {
      if (grant.owner === owner && grant.pageId === pageId) void grant.finish(null);
    }
  }
}

async function readBody(request: Request, signal: AbortSignal): Promise<Uint8Array> {
  const body = request.body;
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  if (signal.aborted) {
    onAbort();
    throw new UploadError("aborted");
  }
  signal.addEventListener("abort", onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      total += step.value.byteLength;
      if (total > MAX_UPLOAD_BYTES) throw new UploadError("too large");
      chunks.push(step.value);
    }
  } catch (error) {
    if (error instanceof UploadError) throw error;
    throw new UploadError("aborted");
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function declaredTooLarge(request: Request): boolean {
  const declared = request.headers.get("content-length");
  return declared !== null && /^[0-9]+$/.test(declared) && Number(declared) > MAX_UPLOAD_BYTES;
}

export async function uploadResponse(grant: UploadGrant, request: Request): Promise<Response> {
  if (declaredTooLarge(request)) {
    await grant.finish(null);
    return new Response("upload is too large", { status: 413 });
  }
  const controller = new AbortController();
  grant.attach(controller);
  if (request.signal.aborted) controller.abort();
  else request.signal.addEventListener("abort", () => controller.abort(), { once: true });
  try {
    const bytes = await readBody(request, controller.signal);
    // Cancelling a pending read can report EOF with a partial body.
    if (controller.signal.aborted) throw new UploadError("aborted");
    const applied = await grant.finish({
      name: filenameFromDisposition(request.headers.get("content-disposition")),
      mimeType: mediaType(request.headers.get("content-type")),
      bytes,
    });
    if (!applied) return new Response(null, { status: controller.signal.aborted ? 499 : 500 });
    return new Response(null, { status: 204 });
  } catch (error) {
    const tooLarge = error instanceof UploadError && error.reason === "too large";
    await grant.finish(null);
    if (tooLarge) return new Response("upload is too large", { status: 413 });
    return new Response(null, { status: 499 });
  }
}

export async function cancelUpload(grant: UploadGrant): Promise<Response> {
  await grant.finish(null);
  return new Response(null, { status: 204 });
}
