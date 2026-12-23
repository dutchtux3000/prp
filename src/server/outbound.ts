export interface ByteSocket {
  send(data: string | Uint8Array): number;
  close(code?: number, reason?: string): void;
}

/**
 * Ordered writer for one Bun WebSocket.
 * `send` returns -1 when the payload was queued and the socket is under backpressure.
 * A returned 0 means the payload was dropped.
 * Header and binary image pairs are queued together so another message cannot land between them.
 */
export class Outbound {
  private queue: Array<string | Uint8Array> = [];
  private blocked = false;
  private failed = false;

  constructor(private readonly socket: ByteSocket) {}

  send(line: string): void {
    if (this.failed) return;
    this.queue.push(line);
    this.flush();
  }

  pair(header: string, body: Uint8Array): void {
    if (this.failed) return;
    this.queue.push(header, body);
    this.flush();
  }

  onDrain(): void {
    this.blocked = false;
    this.flush();
  }

  private flush(): void {
    if (this.blocked || this.failed) return;
    while (this.queue.length > 0) {
      const chunk = this.queue[0];
      if (chunk === undefined) return;
      let result: number;
      try {
        result = this.socket.send(chunk);
      } catch {
        this.fail();
        return;
      }
      if (result === -1) {
        this.queue.shift();
        this.blocked = true;
        return;
      }
      if (result === 0) {
        this.fail();
        return;
      }
      this.queue.shift();
    }
  }

  private fail(): void {
    if (this.failed) return;
    this.failed = true;
    this.queue.length = 0;
    try {
      this.socket.close(1011, "send failed");
    } catch {
      // The peer is already gone.
    }
  }
}
