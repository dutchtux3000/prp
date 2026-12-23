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

function slowResponse(token: string, signal: AbortSignal): Response {
  const state: SlowState = { aborted: false, bytes: 0 };
  slowStates.set(token, state);
  let sent = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  const stop = (aborted: boolean) => {
    if (timer) clearInterval(timer);
    timer = null;
    if (aborted) state.aborted = true;
  };
  signal.addEventListener("abort", () => stop(true), { once: true });
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      timer = setInterval(() => {
        if (signal.aborted) {
          stop(true);
          try {
            controller.close();
          } catch {
            // The consumer is already gone.
          }
          return;
        }
        controller.enqueue(new Uint8Array(SLOW_CHUNK));
        sent += SLOW_CHUNK;
        state.bytes = sent;
        if (sent >= SLOW_LIMIT) {
          stop(false);
          controller.close();
        }
      }, SLOW_INTERVAL_MS);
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
  const slow = /^\/files\/slow\/([A-Za-z0-9_-]{1,64})$/.exec(url.pathname);
  const matched = url.pathname === "/files/hello.txt" || slow !== null;
  if (!matched) return null;
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("method not allowed", { status: 405 });
  }
  if (url.pathname === "/files/hello.txt") return helloResponse();
  if (request.method === "HEAD" || !slow?.[1]) return new Response(null, { status: 404 });
  return slowResponse(slow[1], request.signal);
}
