import { InboundAssembler } from "../src/protocol/assemble";
import type { InboundEvent } from "../src/protocol/messages";

export class PrpClient {
  readonly events: InboundEvent[] = [];
  closed: { code: number; reason: string } | null = null;
  private readonly assembler = new InboundAssembler();
  private readonly waiters = new Set<() => void>();
  private readonly socket: WebSocket;

  constructor(url: string) {
    this.socket = new WebSocket(url);
    this.socket.addEventListener("message", (event) => {
      void this.consume(event);
    });
    this.socket.addEventListener("close", (event) => {
      this.closed = { code: event.code, reason: event.reason };
      this.wake();
    });
  }

  async open(): Promise<void> {
    if (this.socket.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      this.socket.addEventListener("open", () => resolve(), { once: true });
      this.socket.addEventListener("error", () => reject(new Error("websocket failed")), { once: true });
    });
  }

  send(line: string): void {
    this.socket.send(line.endsWith("\n") ? line : `${line}\n`);
  }

  close(): void {
    this.socket.close();
  }

  async waitFor(predicate: () => boolean, timeoutMs = 20_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      if (this.closed) {
        throw new Error(`socket closed ${this.closed.code} ${this.closed.reason}`);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("timed out waiting for PRP");
      await new Promise<void>((resolve) => {
        const done = () => {
          this.waiters.delete(done);
          resolve();
        };
        this.waiters.add(done);
        setTimeout(done, Math.min(remaining, 200));
      });
    }
  }

  private async consume(event: MessageEvent): Promise<void> {
    const data: unknown = event.data;
    if (typeof data === "string") {
      this.events.push(...this.assembler.pushText(data));
    } else if (data instanceof ArrayBuffer) {
      this.events.push(...this.assembler.pushBinary(new Uint8Array(data)));
    } else if (ArrayBuffer.isView(data)) {
      this.events.push(
        ...this.assembler.pushBinary(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)),
      );
    } else if (data instanceof Blob) {
      this.events.push(...this.assembler.pushBinary(new Uint8Array(await data.arrayBuffer())));
    }
    this.wake();
  }

  private wake(): void {
    for (const waiter of this.waiters) waiter();
  }
}
