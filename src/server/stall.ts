export type StallHold = {
  started: boolean;
  aborted: boolean;
};

const holds = new Map<string, StallHold>();

export function stallHoldState(token: string): StallHold | undefined {
  const state = holds.get(token);
  return state ? { started: state.started, aborted: state.aborted } : undefined;
}

// The body never finishes. Chromium's document load waits on this script until STOP aborts it.
export function stallHoldResponse(token: string, signal: AbortSignal): Response {
  const state: StallHold = { started: true, aborted: false };
  holds.set(token, state);
  let settled = false;
  const finish = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (settled) return;
    settled = true;
    state.aborted = true;
    try {
      controller.close();
    } catch {
      // The client already went away.
    }
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      if (signal.aborted) finish(controller);
      else signal.addEventListener("abort", () => finish(controller), { once: true });
    },
    cancel() {
      if (settled) return;
      settled = true;
      state.aborted = true;
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
