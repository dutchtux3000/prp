export type Modifier = "shift" | "ctrl" | "alt" | "meta";

export type ClientMessage =
  | { kind: "ignore" }
  | { kind: "invalid"; command: string; reason: string }
  | { kind: "unknown"; command: string }
  | {
      kind: "hello";
      version: number;
      width: number;
      height: number;
      scale?: number;
      sessionId?: string;
    }
  | { kind: "features"; features: string[] }
  | { kind: "formats"; formats: string[] }
  | { kind: "prefer"; key: string; value: string }
  | { kind: "ready" }
  | { kind: "newpage" }
  | { kind: "list" }
  | { kind: "close"; pageId: number }
  | { kind: "nav"; pageId: number; url: string }
  | { kind: "back"; pageId: number }
  | { kind: "forward"; pageId: number }
  | { kind: "reload"; pageId: number }
  | { kind: "stop"; pageId: number }
  | { kind: "view"; pageId: number; width: number; height: number; scale?: number }
  | { kind: "scroll"; pageId: number; x: number; y: number; mouseX: number; mouseY: number }
  | { kind: "mouse"; pageId: number; x: number; y: number; modifiers: Modifier[] }
  | {
      kind: "down";
      pageId: number;
      x: number;
      y: number;
      button: number;
      count: number;
      modifiers: Modifier[];
    }
  | {
      kind: "up";
      pageId: number;
      x: number;
      y: number;
      button: number;
      count: number;
      modifiers: Modifier[];
    }
  | {
      kind: "click";
      pageId: number;
      x: number;
      y: number;
      button: number;
      count: number;
      modifiers: Modifier[];
    }
  | { kind: "type"; pageId: number; text: string }
  | { kind: "key"; pageId: number; name: string; modifiers: Modifier[] }
  | { kind: "getselection"; pageId: number }
  | { kind: "clearselection"; pageId: number }
  | { kind: "selectall"; pageId: number; document: boolean }
  | { kind: "search"; pageId: number; query: string }
  | { kind: "next"; pageId: number }
  | { kind: "prev"; pageId: number }
  | { kind: "clear"; pageId: number }
  | { kind: "refresh"; pageId: number; full: boolean }
  | { kind: "dialogreply"; pageId: number; dialogId: number; action: "ok" | "cancel"; value: string }
  | { kind: "auth"; pageId: number; scheme: string; value: string }
  | { kind: "test"; format: string; width?: number; height?: number }
  | { kind: "ping" }
  | { kind: "pong" }
  | { kind: "quit" };

export type Area = {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  type: string;
  href?: string;
};

export type ServerMessage =
  | { kind: "ignore" }
  | { kind: "invalid"; command: string; reason: string }
  | { kind: "unknown"; command: string }
  | { kind: "session"; sessionId: string }
  | { kind: "features"; features: string[] }
  | { kind: "formats"; formats: string[] }
  | { kind: "page"; pageId: number; url: string }
  | { kind: "pages"; count: number }
  | { kind: "status"; pageId: number; loading: number; url: string }
  | { kind: "title"; pageId: number; text: string }
  | { kind: "history"; pageId: number; canBack: number; canForward: number }
  | {
      kind: "size";
      pageId: number;
      contentWidth: number;
      contentHeight: number;
      scrollable: number;
      scrollX?: number;
      scrollY?: number;
    }
  | {
      kind: "frame";
      pageId: number;
      format: string;
      width: number;
      height: number;
      length: number;
      x?: number;
      y?: number;
    }
  | { kind: "map"; pageId: number; count: number }
  | {
      kind: "area";
      pageId: number;
      id: number;
      x: number;
      y: number;
      w: number;
      h: number;
      type: string;
      href?: string;
    }
  | { kind: "test"; format: string; width: number; height: number; length: number }
  | { kind: "match"; pageId: number; index: number; total: number }
  | { kind: "nomatch"; pageId: number }
  | { kind: "changed"; pageId: number }
  | { kind: "selection"; pageId: number; length: number }
  | { kind: "text"; pageId: number; length: number }
  | { kind: "focus"; pageId: number; areaId: number | "none" }
  | {
      kind: "download";
      pageId: number;
      id: string;
      filename: string;
      size: number;
      url: string;
    }
  | { kind: "upload"; pageId: number; id: string; url: string }
  | {
      kind: "dialog";
      pageId: number;
      dialogId: number;
      dialogType: "alert" | "confirm" | "prompt";
      origin: string;
      message: string;
    }
  | { kind: "dialogdefault"; pageId: number; dialogId: number; value: string }
  | { kind: "dialogend"; pageId: number; dialogId: number }
  | { kind: "authreq"; pageId: number; scheme: string; realm: string }
  | { kind: "ping" }
  | { kind: "pong" }
  | { kind: "shutdown"; reason: string }
  | { kind: "error"; pageId?: number; text: string };

export type InboundEvent =
  | { type: "message"; message: ServerMessage }
  | {
      type: "frame";
      pageId: number;
      format: string;
      width: number;
      height: number;
      partial: boolean;
      x?: number;
      y?: number;
      bytes: Uint8Array<ArrayBuffer>;
    }
  | { type: "text"; pageId: number; text: string }
  | { type: "test"; format: string; width: number; height: number; bytes: Uint8Array<ArrayBuffer> }
  | { type: "map"; pageId: number; areas: Area[] }
  | { type: "protocol-error"; reason: string };
