import { readWireLine } from "../src/protocol/line";
import { expect, test } from "bun:test";
import { InboundAssembler } from "../src/protocol/assemble";
import {
  formatDialog,
  formatDialogDefault,
  formatDialogReply,
  formatAuthReq,
  formatDownload,
  formatError,
  formatFrame,
  formatSize,
  formatTitle,
} from "../src/protocol/format";
import { parseClientLine, parseServerLine } from "../src/protocol/parse";
import { decodePng, rgba } from "./png";
import { testPng } from "../src/server/test-image";

test("parses the client offer and preserves free text", () => {
  expect(parseClientLine("NAV 2 red  & blue")).toEqual({ kind: "nav", pageId: 2, url: "red  & blue" });
  expect(parseClientLine("NAV 2  ")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("HELLO 1 1024 768")).toEqual({
    kind: "hello",
    version: 1,
    width: 1024,
    height: 768,
    scale: undefined,
    sessionId: undefined,
  });
  expect(parseClientLine("HELLO 1 320 240 1")).toMatchObject({ kind: "hello", scale: 1 });
  expect(parseClientLine("HELLO 1 320 240 resume-me")).toMatchObject({
    kind: "hello",
    sessionId: "resume-me",
    scale: undefined,
  });
  expect(parseClientLine("HELLO 1 320 240 2 resumed-1")).toMatchObject({
    kind: "hello",
    scale: 2,
    sessionId: "resumed-1",
  });
  expect(parseClientLine("FEATURES scroll multipage search")).toEqual({
    kind: "features",
    features: ["scroll", "multipage", "search"],
  });
  expect(parseClientLine("FORMATS png jpeg ab8")).toEqual({
    kind: "formats",
    formats: ["png", "jpeg", "ab8"],
  });
  expect(parseClientLine("PREFER format png")).toEqual({ kind: "prefer", key: "format", value: "png" });
  expect(parseClientLine("PREFER unknown-key 1")).toEqual({
    kind: "prefer",
    key: "unknown-key",
    value: "1",
  });
  expect(parseClientLine("READY extra")).toEqual({ kind: "ready" });
  expect(parseClientLine("TYPE 0 café au lait")).toEqual({ kind: "type", pageId: 0, text: "café au lait" });
  expect(parseClientLine("TYPE 0")).toEqual({ kind: "type", pageId: 0, text: "" });
  expect(parseClientLine("SEARCH 0 alpha beta")).toEqual({ kind: "search", pageId: 0, query: "alpha beta" });
  expect(parseClientLine("SEARCH 0")).toEqual({ kind: "search", pageId: 0, query: "" });
  expect(parseClientLine("AUTH 0 basic ada:secret prp")).toEqual({
    kind: "auth",
    pageId: 0,
    scheme: "basic",
    value: "ada:secret prp",
  });
  expect(parseClientLine("AUTH 0 basic")).toEqual({ kind: "auth", pageId: 0, scheme: "basic", value: "" });
  expect(parseClientLine("AUTH 0")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("RELOAD 0")).toEqual({ kind: "reload", pageId: 0 });
  expect(parseClientLine("RELOAD")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("STOP 0")).toEqual({ kind: "stop", pageId: 0 });
  expect(parseClientLine("STOP")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("STOP 0 extra")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("NEXT 0")).toEqual({ kind: "next", pageId: 0 });
  expect(parseClientLine("PREV 0")).toEqual({ kind: "prev", pageId: 0 });
  expect(parseClientLine("CLEAR 0")).toEqual({ kind: "clear", pageId: 0 });
  expect(parseClientLine("REFRESH 0")).toEqual({ kind: "refresh", pageId: 0, full: false });
  expect(parseClientLine("REFRESH 0 full")).toEqual({ kind: "refresh", pageId: 0, full: true });
  expect(parseClientLine("REFRESH 0 FULL")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("REFRESH 0 patch")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("REFRESH 0 full extra")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("SEARCH")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("NOTACOMMAND")).toEqual({ kind: "unknown", command: "NOTACOMMAND" });
  expect(parseClientLine("HELLO 1")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("CLICK 0 10 20 9")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("KEY 0 Enter")).toMatchObject({ kind: "invalid" });
});

test("parses pointer gestures, click count, and modifiers", () => {
  expect(parseClientLine("MOUSE 0 10 20")).toEqual({
    kind: "mouse",
    pageId: 0,
    x: 10,
    y: 20,
    modifiers: [],
  });
  expect(parseClientLine("MOUSE 0 10 20 shift ctrl alt meta")).toEqual({
    kind: "mouse",
    pageId: 0,
    x: 10,
    y: 20,
    modifiers: ["shift", "ctrl", "alt", "meta"],
  });
  expect(parseClientLine("MOUSE 0 10 20 ctrl shift")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("DOWN 0 10 20 1 2 shift")).toEqual({
    kind: "down",
    pageId: 0,
    x: 10,
    y: 20,
    button: 1,
    count: 2,
    modifiers: ["shift"],
  });
  expect(parseClientLine("UP 0 10 20 3 shift")).toEqual({
    kind: "up",
    pageId: 0,
    x: 10,
    y: 20,
    button: 3,
    count: 1,
    modifiers: ["shift"],
  });
  expect(parseClientLine("DOWN 0 10 20 shift")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("CLICK 0 10 20")).toEqual({
    kind: "click",
    pageId: 0,
    x: 10,
    y: 20,
    button: 1,
    count: 1,
    modifiers: [],
  });
  expect(parseClientLine("CLICK 0 10 20 2")).toEqual({
    kind: "click",
    pageId: 0,
    x: 10,
    y: 20,
    button: 2,
    count: 1,
    modifiers: [],
  });
  expect(parseClientLine("CLICK 0 10 20 1 2 shift")).toEqual({
    kind: "click",
    pageId: 0,
    x: 10,
    y: 20,
    button: 1,
    count: 2,
    modifiers: ["shift"],
  });
  expect(parseClientLine("CLICK 0 10 20 shift")).toEqual({
    kind: "click",
    pageId: 0,
    x: 10,
    y: 20,
    button: 1,
    count: 1,
    modifiers: ["shift"],
  });
  expect(parseClientLine("CLICK 0 10 20 1 ignored")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("KEY 0 a ctrl")).toEqual({ kind: "key", pageId: 0, name: "a", modifiers: ["ctrl"] });
  expect(parseClientLine("KEY 0 shift ctrl")).toEqual({
    kind: "key",
    pageId: 0,
    name: "shift",
    modifiers: ["ctrl"],
  });
  expect(parseClientLine("KEY 0 shift shift")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("TEST png")).toEqual({ kind: "test", format: "png" });
  expect(parseClientLine("TEST jpeg 640 480")).toEqual({ kind: "test", format: "jpeg", width: 640, height: 480 });
  expect(parseClientLine("TEST png 640")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("TEST png 0 480 extra")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("TEST")).toMatchObject({ kind: "invalid" });
  expect(parseClientLine("KEY 0 enter shift")).toEqual({
    kind: "key",
    pageId: 0,
    name: "enter",
    modifiers: ["shift"],
  });
});

test("parses server text, including spaced title and error text", () => {
  expect(parseServerLine("MATCH 0 2 5")).toEqual({ kind: "match", pageId: 0, index: 2, total: 5 });
  expect(parseServerLine("NOMATCH 0")).toEqual({ kind: "nomatch", pageId: 0 });
  expect(parseServerLine("CHANGED 0")).toEqual({ kind: "changed", pageId: 0 });
  expect(parseServerLine("UPLOAD 0 abcd /transfers/upload/abcd")).toEqual({
    kind: "upload",
    pageId: 0,
    id: "abcd",
    url: "/transfers/upload/abcd",
  });
  expect(parseServerLine("AUTHREQ 0 basic PRP Lab")).toEqual({
    kind: "authreq",
    pageId: 0,
    scheme: "basic",
    realm: "PRP Lab",
  });
  expect(formatAuthReq(0, "basic", "PRP Lab").trim()).toBe("AUTHREQ 0 basic PRP Lab");
  expect(parseServerLine("AUTHREQ 0")).toMatchObject({ kind: "invalid" });
  expect(parseServerLine("FRAME 0 png 80 80 4 0 0")).toEqual({
    kind: "frame",
    pageId: 0,
    format: "png",
    width: 80,
    height: 80,
    length: 4,
    x: 0,
    y: 0,
  });
  expect(formatFrame(0, "png", 80, 80, 4, 0, 0).trim()).toBe("FRAME 0 png 80 80 4 0 0");
  expect(parseServerLine("MATCH 0 0 1")).toMatchObject({ kind: "invalid" });
  expect(parseServerLine("TITLE 0 PRP Fixture")).toEqual({ kind: "title", pageId: 0, text: "PRP Fixture" });
  expect(parseServerLine("TITLE 0")).toEqual({ kind: "title", pageId: 0, text: "" });
  expect(parseServerLine("ERROR unsupported version")).toEqual({
    kind: "error",
    text: "unsupported version",
  });
  expect(parseServerLine("ERROR 0 navigation failed")).toEqual({
    kind: "error",
    pageId: 0,
    text: "navigation failed",
  });
  expect(parseServerLine("SHUTDOWN server stopping")).toEqual({
    kind: "shutdown",
    reason: "server stopping",
  });
  expect(parseServerLine(formatTitle(0, "A title").trim())).toEqual({
    kind: "title",
    pageId: 0,
    text: "A title",
  });
  expect(parseServerLine(formatError("unsupported version").trim())).toEqual({
    kind: "error",
    text: "unsupported version",
  });
  const download = formatDownload(0, "ab".repeat(16), "hello.txt", 0, "/transfers/download/" + "ab".repeat(16));
  expect(parseServerLine(download.trim())).toEqual({
    kind: "download",
    pageId: 0,
    id: "ab".repeat(16),
    filename: "hello.txt",
    size: 0,
    url: "/transfers/download/" + "ab".repeat(16),
  });
});

test("parses SIZE with an optional scroll position", () => {
  expect(parseServerLine("SIZE 0 320 800 1")).toEqual({
    kind: "size",
    pageId: 0,
    contentWidth: 320,
    contentHeight: 800,
    scrollable: 1,
  });
  expect(parseServerLine("SIZE 0 320 800 1 9")).toEqual({
    kind: "size",
    pageId: 0,
    contentWidth: 320,
    contentHeight: 800,
    scrollable: 1,
  });
  expect(parseServerLine("SIZE 0 320 800 1 0 400 extra")).toEqual({
    kind: "size",
    pageId: 0,
    contentWidth: 320,
    contentHeight: 800,
    scrollable: 1,
    scrollX: 0,
    scrollY: 400,
  });
  expect(parseServerLine(formatSize(0, 320, 800, 1, 0, 400).trim())).toEqual({
    kind: "size",
    pageId: 0,
    contentWidth: 320,
    contentHeight: 800,
    scrollable: 1,
    scrollX: 0,
    scrollY: 400,
  });
  expect(formatSize(0, 320, 800, 1, 0, 400).trim()).toBe("SIZE 0 320 800 1 0 400");
  expect(parseServerLine("SIZE 0 320 800 1 0 nope")).toMatchObject({ kind: "invalid" });
  expect(parseServerLine("SIZE 0 320 800")).toMatchObject({ kind: "invalid" });
});

test("pairs a frame with its binary payload and rejects a short payload", () => {
  const assembler = new InboundAssembler();
  const png = testPng();
  const header = formatFrame(0, "png", 1, 1, png.byteLength);
  expect(assembler.pushText(header)).toEqual([]);
  const frames = assembler.pushBinary(png);
  expect(frames).toHaveLength(1);
  expect(frames[0]).toMatchObject({ type: "frame", width: 1, height: 1, partial: false });
  if (frames[0]?.type !== "frame") throw new Error("expected a frame");
  expect(rgba(decodePng(frames[0].bytes), 0, 0)).toEqual([255, 0, 0, 127]);

  const patched = new InboundAssembler();
  expect(patched.pushText(formatFrame(0, "png", 1, 1, png.byteLength, 4, 6))).toEqual([]);
  expect(patched.pushBinary(png)[0]).toMatchObject({ type: "frame", partial: true, x: 4, y: 6, width: 1, height: 1 });

  const broken = new InboundAssembler();
  broken.pushText(formatFrame(0, "png", 320, 240, 8));
  expect(broken.pushBinary(new Uint8Array([1, 2, 3]))).toEqual([
    { type: "protocol-error", reason: "binary length mismatch" },
  ]);
  expect(broken.pushBinary(png)[0]).toMatchObject({ type: "protocol-error" });
});

test("collects a map and reports a short batch", () => {
  const assembler = new InboundAssembler();
  expect(assembler.pushText("MAP 0 2\n")).toEqual([]);
  expect(assembler.pushText("AREA 0 0 150 80 120 30 a https://www.iana.org/domains/example\n")).toEqual([]);
  const done = assembler.pushText("AREA 0 1 10 10 40 20 button\n");
  expect(done).toEqual([
    {
      type: "map",
      pageId: 0,
      areas: [
        {
          id: 0,
          x: 150,
          y: 80,
          w: 120,
          h: 30,
          type: "a",
          href: "https://www.iana.org/domains/example",
        },
        { id: 1, x: 10, y: 10, w: 40, h: 20, type: "button", href: undefined },
      ],
    },
  ]);

  const incomplete = new InboundAssembler();
  incomplete.pushText("MAP 0 1\n");
  const events = incomplete.pushText("TITLE 0 Interrupted\n");
  expect(events.map((event) => event.type)).toEqual(["protocol-error", "message"]);
});

test("rejects a control message with an embedded line break", () => {
  const assembler = new InboundAssembler();
  expect(assembler.pushText("TITLE 0 one\nTITLE 0 two\n")[0]).toMatchObject({
    type: "protocol-error",
  });
});

test("accepts a single line with compatible endings and rejects embedded breaks", () => {
  for (const ending of ["\n", "\r\n", "\r", ""]) {
    expect(readWireLine("PING" + ending)).toEqual({ ok: true, line: "PING" });
  }
  for (const separator of ["\n", "\r\n", "\r"]) {
    expect(readWireLine("PING" + separator + "QUIT").ok).toBe(false);
  }
});

test("dialog text preserves spaces, line breaks, Unicode and literal escapes", () => {
  const text = "  café \\n\r\nQUIT\n\\  ";
  const request = formatDialog(2, 7, "prompt", "https://example.org", text);
  expect(readWireLine(request).ok).toBe(true);
  expect(parseServerLine(request.slice(0, -1))).toEqual({
    kind: "dialog",
    pageId: 2,
    dialogId: 7,
    dialogType: "prompt",
    origin: "https://example.org",
    message: text,
  });
  expect(parseServerLine(formatDialogDefault(2, 7, text).slice(0, -1))).toEqual({
    kind: "dialogdefault",
    pageId: 2,
    dialogId: 7,
    value: text,
  });
  expect(parseClientLine(formatDialogReply(2, 7, "ok", text).slice(0, -1))).toEqual({
    kind: "dialogreply",
    pageId: 2,
    dialogId: 7,
    action: "ok",
    value: text,
  });
  expect(formatDialogDefault(2, 7, "")).toBe("DIALOGDEFAULT 2 7\n");
  for (const tail of ["2 7 cancel extra", "2 7 ok \\x", "2 7 yes", "2 -1 ok", "2 7 ok \\"]) {
    expect(parseClientLine("DIALOGREPLY " + tail).kind).toBe("invalid");
  }
});

test("SCROLL requires a viewport point or the absolute sentinel", () => {
  expect(parseClientLine("SCROLL 0 12 34 -1 -1")).toEqual({
    kind: "scroll",
    pageId: 0,
    x: 12,
    y: 34,
    mouseX: -1,
    mouseY: -1,
  });
  expect(parseClientLine("SCROLL 1 -12 -34 0 0")).toEqual({
    kind: "scroll",
    pageId: 1,
    x: -12,
    y: -34,
    mouseX: 0,
    mouseY: 0,
  });
  for (const suffix of ["", " 1", " -1 0", " 0 -1", " -2 -2", " x 1"]) {
    expect(parseClientLine("SCROLL 0 0 80" + suffix)).toMatchObject({ kind: "invalid" });
  }
});
