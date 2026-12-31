import { readWireLine } from "./line";
import type { Area, InboundEvent, ServerMessage } from "./messages";
import { parseServerLine } from "./parse";

type Pending =
  | { kind: "text"; message: Extract<ServerMessage, { kind: "text" }> }
  | { kind: "frame"; message: Extract<ServerMessage, { kind: "frame" }> }
  | { kind: "test"; message: Extract<ServerMessage, { kind: "test" }> };

/**
 * Pairs each nonempty `TEXT`, `FRAME` or `TEST` header with the next binary message and collects
 * a `MAP` until its declared number of `AREA` lines has arrived.
 */
export class InboundAssembler {
  private pending: Pending | null = null;
  private map: { pageId: number; count: number; areas: Area[] } | null = null;

  pushText(input: string): InboundEvent[] {
    const wire = readWireLine(input);
    if (!wire.ok) return [{ type: "protocol-error", reason: wire.reason }];
    if (wire.line.length === 0) return [];

    const events: InboundEvent[] = [];
    if (this.pending) {
      this.pending = null;
      events.push({ type: "protocol-error", reason: "expected binary payload" });
    }

    const message = parseServerLine(wire.line);
    if (this.map && message.kind !== "area") {
      this.map = null;
      events.push({ type: "protocol-error", reason: "incomplete MAP" });
    }

    if (message.kind === "frame") {
      this.pending = { kind: "frame", message };
      return events;
    }
    if (message.kind === "test") {
      this.pending = { kind: "test", message };
      return events;
    }
    if (message.kind === "text") {
      if (message.length === 0) events.push({ type: "text", pageId: message.pageId, text: "" });
      else this.pending = { kind: "text", message };
      return events;
    }
    if (message.kind === "map") {
      if (message.count === 0) {
        events.push({ type: "map", pageId: message.pageId, areas: [] });
        return events;
      }
      this.map = { pageId: message.pageId, count: message.count, areas: [] };
      return events;
    }
    if (message.kind === "area") {
      if (!this.map || message.pageId !== this.map.pageId) {
        events.push({ type: "protocol-error", reason: "AREA outside MAP" });
        return events;
      }
      this.map.areas.push({
        id: message.id,
        x: message.x,
        y: message.y,
        w: message.w,
        h: message.h,
        type: message.type,
        href: message.href,
      });
      if (this.map.areas.length === this.map.count) {
        const done = this.map;
        this.map = null;
        events.push({ type: "map", pageId: done.pageId, areas: done.areas });
      }
      return events;
    }

    events.push({ type: "message", message });
    return events;
  }

  pushBinary(bytes: Uint8Array): InboundEvent[] {
    if (!this.pending) return [{ type: "protocol-error", reason: "unexpected binary payload" }];
    const pending = this.pending;
    this.pending = null;
    if (bytes.byteLength !== pending.message.length) {
      return [{ type: "protocol-error", reason: "binary length mismatch" }];
    }
    if (pending.kind === "text") {
      try {
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        return [{ type: "text", pageId: pending.message.pageId, text }];
      } catch {
        return [{ type: "protocol-error", reason: "invalid UTF-8 selection" }];
      }
    }
    const copy = new Uint8Array(bytes);
    if (pending.kind === "frame") {
      const header = pending.message;
      return [
        {
          type: "frame",
          pageId: header.pageId,
          format: header.format,
          width: header.width,
          height: header.height,
          partial: header.x !== undefined && header.y !== undefined,
          x: header.x,
          y: header.y,
          bytes: copy,
        },
      ];
    }
    return [
      {
        type: "test",
        format: pending.message.format,
        width: pending.message.width,
        height: pending.message.height,
        bytes: copy,
      },
    ];
  }
}
