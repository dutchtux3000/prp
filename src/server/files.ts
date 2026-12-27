export const HELLO_TEXT = "hello prp\n";

const SLOW_CHUNK = 1024;
const SLOW_LIMIT = 8 * 1024 * 1024;
const SLOW_INTERVAL_MS = 20;

type SlowState = {
  aborted: boolean;
  bytes: number;
};

const slowStates = new Map<string, SlowState>();

export function slowDownloadState(token: string): SlowState | undefined {
  return slowStates.get(token);
}

function attachment(filename: string): string {
  return `attachment; filename="${filename}"`;
}

function helloResponse(): Response {
  return new Response(HELLO_TEXT, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "content-disposition": attachment("hello.txt"),
      "cache-control": "no-store",
    },
  });
}

export function slowToken(url: URL): string | undefined {
  return /^\/files\/slow\/([A-Za-z0-9_-]{1,64})$/.exec(url.pathname)?.[1];
}

export function slowResponse(token: string, signal: AbortSignal, onStop?: () => void): Response {
  const state: SlowState = { aborted: false, bytes: 0 };
  slowStates.set(token, state);
  const stop = (aborted: boolean) => {
    state.aborted = aborted;
    signal.removeEventListener("abort", abort);
    onStop?.();
  };
  let abort: () => void;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      abort = () => {
        controller.error(signal.reason);
        stop(true);
      };
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    },
    async pull(controller) {
      if (state.bytes > 0) await Bun.sleep(SLOW_INTERVAL_MS);
      if (state.aborted) return;
      controller.enqueue(new Uint8Array(SLOW_CHUNK));
      state.bytes += SLOW_CHUNK;
      if (state.bytes >= SLOW_LIMIT) {
        controller.close();
        stop(false);
      }
    },
    cancel() {
      stop(true);
    },
  });
  return new Response(body, {
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": attachment("slow.bin"),
      "cache-control": "no-store",
    },
  });
}

export function fileResponse(url: URL, request: Request): Response | null {
  const slow = slowToken(url);
  const matched = url.pathname === "/files/hello.txt" || slow !== undefined;
  if (!matched) return null;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("method not allowed", { status: 405 });
  }
  if (url.pathname === "/files/hello.txt") return helloResponse();
  if (request.method === "HEAD" || !slow) return new Response(null, { status: 404 });
  return slowResponse(slow, request.signal);
}
