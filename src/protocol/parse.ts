import { isToken, parseDecimal, parseIntToken, parseUint, splitTokens } from "./line";
import type { ClientMessage, Modifier, ServerMessage } from "./messages";

function invalid(command: string, reason: string): ClientMessage {
  return { kind: "invalid", command, reason };
}

function invalidServer(command: string, reason: string): ServerMessage {
  return { kind: "invalid", command, reason };
}

function commandOf(line: string): { command: string; rest: string } {
  const space = line.indexOf(" ");
  if (space === -1) return { command: line, rest: "" };
  return { command: line.slice(0, space), rest: line.slice(space + 1) };
}

function dialogFields(rest: string) {
  const page = commandOf(rest);
  const dialog = commandOf(page.rest);
  const pageId = parseUint(page.command);
  const dialogId = parseUint(dialog.command);
  if (pageId === null || dialogId === null) return null;
  return { pageId, dialogId, tail: dialog.rest };
}

function parseDialogText(text: string): string | null {
  let valid = true;
  const result = text.replace(/\\([\s\S]|$)/g, (_, code) => {
    if (code === "n") return "\n";
    if (code === "r") return "\r";
    if (code !== "\\") valid = false;
    return code;
  });
  return valid ? result : null;
}

function pageIdOf(token: string): number | null {
  return parseUint(token);
}

function bit(token: string): number | null {
  if (token !== "0" && token !== "1") return null;
  return Number(token);
}

/**
 * Client lines. `READY` ends the offer. The server does not answer until it arrives.
 * A numeric fourth `HELLO` argument is scale. A non-numeric fourth argument is
 * a session id. When both are present, scale comes first.
 */
export function parseClientLine(line: string): ClientMessage {
  if (line.length === 0) return { kind: "ignore" };
  const { command, rest } = commandOf(line);
  switch (command) {
    case "HELLO":
      return parseHello(rest);
    case "FEATURES":
      return parseNameList("features", rest);
    case "FORMATS":
      return parseNameList("formats", rest);
    case "PREFER":
      return parsePrefer(rest);
    case "READY":
      return { kind: "ready" };
    case "NEWPAGE":
      return { kind: "newpage" };
    case "LIST":
      return { kind: "list" };
    case "CLOSE":
      return parsePageOnly("close", rest);
    case "NAV":
      return parseNav(rest);
    case "BACK":
      return parsePageOnly("back", rest);
    case "FORWARD":
      return parsePageOnly("forward", rest);
    case "RELOAD":
      return parsePageOnly("reload", rest);
    case "STOP":
      return parseStop(rest);
    case "VIEW":
      return parseView(rest);
    case "SCROLL":
      return parseScroll(rest);
    case "MOUSE":
      return parseMouse(rest);
    case "DOWN":
      return parseButton("DOWN", "down", rest);
    case "UP":
      return parseButton("UP", "up", rest);
    case "CLICK":
      return parseClick(rest);
    case "TYPE":
      return parseType(rest);
    case "KEY":
      return parseKey(rest);
    case "GETSELECTION":
      return parsePageOnly("getselection", rest);
    case "CLEARSELECTION":
      return parsePageOnly("clearselection", rest);
    case "SELECTALL": {
      const tokens = splitTokens(rest);
      const pageId = pageIdOf(tokens?.[0] ?? "");
      if (!tokens || pageId === null || (tokens[1] !== undefined && tokens[1] !== "document")) {
        return invalid("SELECTALL", "invalid SELECTALL");
      }
      return { kind: "selectall", pageId, document: tokens[1] === "document" };
    }
    case "SEARCH":
      return parseSearch(rest);
    case "NEXT":
      return parsePageOnly("next", rest);
    case "PREV":
      return parsePageOnly("prev", rest);
    case "CLEAR":
      return parsePageOnly("clear", rest);
    case "REFRESH":
      return parseRefresh(rest);
    case "DIALOGREPLY": {
      const fields = dialogFields(rest);
      if (fields) {
        const { pageId, dialogId, tail } = fields;
        const { command: action, rest: text } = commandOf(tail);
        const value = parseDialogText(text);
        if (value !== null && (action === "ok" || (action === "cancel" && tail === "cancel"))) {
          return { kind: "dialogreply", pageId, dialogId, action, value };
        }
      }
      return invalid(command, "invalid DIALOGREPLY");
    }
    case "AUTH":
      return parseAuth(rest);
    case "TEST":
      return parseClientTest(rest);
    case "PING":
      return { kind: "ping" };
    case "PONG":
      return { kind: "pong" };
    case "QUIT":
      return { kind: "quit" };
    default:
      return { kind: "unknown", command };
  }
}

function parseHello(rest: string): ClientMessage {
  const tokens = splitTokens(rest);
  if (tokens === null || tokens.length < 3) return invalid("HELLO", "invalid HELLO");
  const version = parseUint(tokens[0] ?? "");
  const width = parseUint(tokens[1] ?? "");
  const height = parseUint(tokens[2] ?? "");
  if (version === null || width === null || height === null) return invalid("HELLO", "invalid HELLO");
  let scale: number | undefined;
  let sessionId: string | undefined;
  if (tokens.length === 4) {
    const asScale = parseDecimal(tokens[3] ?? "");
    if (asScale !== null) scale = asScale;
    else if (isToken(tokens[3] ?? "")) sessionId = tokens[3];
    else return invalid("HELLO", "invalid HELLO");
  } else if (tokens.length >= 5) {
    const asScale = parseDecimal(tokens[3] ?? "");
    if (asScale === null || !isToken(tokens[4] ?? "")) return invalid("HELLO", "invalid HELLO");
    scale = asScale;
    sessionId = tokens[4];
  }
  return { kind: "hello", version, width, height, scale, sessionId };
}

function parseNameList(kind: "features" | "formats", rest: string): ClientMessage {
  const tokens = splitTokens(rest);
  if (tokens === null || tokens.some((token) => !isToken(token))) {
    return invalid(kind === "features" ? "FEATURES" : "FORMATS", `invalid ${kind}`);
  }
  return kind === "features" ? { kind, features: tokens } : { kind, formats: tokens };
}

function parsePrefer(rest: string): ClientMessage {
  const tokens = splitTokens(rest);
  if (tokens === null || tokens.length < 2 || !isToken(tokens[0] ?? "") || !/^\S+$/.test(tokens[1] ?? "")) {
    return invalid("PREFER", "invalid PREFER");
  }
  return { kind: "prefer", key: tokens[0] ?? "", value: tokens[1] ?? "" };
}

function parseRefresh(rest: string): ClientMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  if (tokens === null || pageId === null || tokens.length > 2) return invalid("REFRESH", "invalid REFRESH");
  const mode = tokens[1];
  if (mode !== undefined && mode !== "full") return invalid("REFRESH", "invalid REFRESH");
  return { kind: "refresh", pageId, full: mode === "full" };
}

function parseStop(rest: string): ClientMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  if (tokens === null || pageId === null || tokens.length !== 1) return invalid("STOP", "invalid STOP");
  return { kind: "stop", pageId };
}

function parsePageOnly(
  kind: "close" | "back" | "forward" | "reload" | "next" | "prev" | "clear" | "getselection" | "clearselection",
  rest: string,
): ClientMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  if (tokens === null || pageId === null) return invalid(kind.toUpperCase(), `invalid ${kind.toUpperCase()}`);
  return { kind, pageId };
}

function parseSearch(rest: string): ClientMessage {
  const space = rest.indexOf(" ");
  const pageToken = space === -1 ? rest : rest.slice(0, space);
  const pageId = pageIdOf(pageToken);
  if (pageId === null || pageToken.length === 0) return invalid("SEARCH", "invalid SEARCH");
  return { kind: "search", pageId, query: space === -1 ? "" : rest.slice(space + 1) };
}

function parseAuth(rest: string): ClientMessage {
  const parsed = parseSchemeTail(rest);
  if (!parsed) return invalid("AUTH", "invalid AUTH");
  return { kind: "auth", pageId: parsed.pageId, scheme: parsed.scheme, value: parsed.text };
}

function parseSchemeTail(rest: string): { pageId: number; scheme: string; text: string } | null {
  const pageSpace = rest.indexOf(" ");
  const pageToken = pageSpace === -1 ? rest : rest.slice(0, pageSpace);
  const pageId = pageIdOf(pageToken);
  if (pageId === null || pageToken.length === 0) return null;
  const afterPage = pageSpace === -1 ? "" : rest.slice(pageSpace + 1);
  const schemeSpace = afterPage.indexOf(" ");
  const scheme = schemeSpace === -1 ? afterPage : afterPage.slice(0, schemeSpace);
  if (!isToken(scheme)) return null;
  return { pageId, scheme, text: schemeSpace === -1 ? "" : afterPage.slice(schemeSpace + 1) };
}

function parseNav(rest: string): ClientMessage {
  const space = rest.indexOf(" ");
  const pageId = pageIdOf(rest.slice(0, space));
  const url = rest.slice(space + 1).trim();
  if (space < 1 || pageId === null || !url) return invalid("NAV", "invalid NAV");
  return { kind: "nav", pageId, url };
}

function parseView(rest: string): ClientMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  const width = parseUint(tokens?.[1] ?? "");
  const height = parseUint(tokens?.[2] ?? "");
  if (tokens === null || pageId === null || width === null || height === null) {
    return invalid("VIEW", "invalid VIEW");
  }
  if (tokens.length >= 4) {
    const scale = parseDecimal(tokens[3] ?? "");
    if (scale === null) return invalid("VIEW", "invalid VIEW");
    return { kind: "view", pageId, width, height, scale };
  }
  return { kind: "view", pageId, width, height };
}

const MODIFIERS = ["shift", "ctrl", "alt", "meta"] as const;

function parseModifiers(tokens: string[]): Modifier[] | null {
  let previous = -1;
  const modifiers: Modifier[] = [];
  for (const token of tokens) {
    const index = MODIFIERS.indexOf(token as Modifier);
    if (index <= previous) return null;
    previous = index;
    const name = MODIFIERS[index];
    if (!name) return null;
    modifiers.push(name);
  }
  return modifiers;
}

function buttonToken(token: string): number | null {
  const button = parseUint(token);
  if (button !== 1 && button !== 2 && button !== 3) return null;
  return button;
}

function countToken(token: string): number | null {
  const count = parseUint(token);
  if (count !== 1 && count !== 2 && count !== 3) return null;
  return count;
}

function parseScroll(rest: string): ClientMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  const x = parseIntToken(tokens?.[1] ?? "");
  const y = parseIntToken(tokens?.[2] ?? "");
  const mouseX = parseIntToken(tokens?.[3] ?? "");
  const mouseY = parseIntToken(tokens?.[4] ?? "");
  if (
    pageId === null ||
    x === null ||
    y === null ||
    mouseX === null ||
    mouseY === null ||
    !((mouseX === -1 && mouseY === -1) || (mouseX >= 0 && mouseY >= 0))
  ) {
    return invalid("SCROLL", "invalid SCROLL");
  }
  return { kind: "scroll", pageId, x, y, mouseX, mouseY };
}

function parseMouse(rest: string): ClientMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  const x = parseIntToken(tokens?.[1] ?? "");
  const y = parseIntToken(tokens?.[2] ?? "");
  if (tokens === null || tokens.length < 3 || pageId === null || x === null || y === null) {
    return invalid("MOUSE", "invalid MOUSE");
  }
  const modifiers = parseModifiers(tokens.slice(3));
  if (modifiers === null) return invalid("MOUSE", "invalid MOUSE");
  return { kind: "mouse", pageId, x, y, modifiers };
}

function parseButton(command: "DOWN" | "UP", kind: "down" | "up", rest: string): ClientMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  const x = parseIntToken(tokens?.[1] ?? "");
  const y = parseIntToken(tokens?.[2] ?? "");
  const button = buttonToken(tokens?.[3] ?? "");
  if (tokens === null || tokens.length < 4 || pageId === null || x === null || y === null || button === null) {
    return invalid(command, `invalid ${command}`);
  }
  let index = 4;
  let count = 1;
  if (tokens.length > 4) {
    const parsed = countToken(tokens[4] ?? "");
    if (parsed !== null) {
      count = parsed;
      index = 5;
    }
  }
  const modifiers = parseModifiers(tokens.slice(index));
  if (modifiers === null) return invalid(command, `invalid ${command}`);
  return { kind, pageId, x, y, button, count, modifiers };
}

function parseClick(rest: string): ClientMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  const x = parseIntToken(tokens?.[1] ?? "");
  const y = parseIntToken(tokens?.[2] ?? "");
  if (tokens === null || tokens.length < 3 || pageId === null || x === null || y === null) {
    return invalid("CLICK", "invalid CLICK");
  }
  let index = 3;
  let button = 1;
  let count = 1;
  if (tokens.length > 3) {
    const parsedButton = buttonToken(tokens[3] ?? "");
    if (parsedButton !== null) {
      button = parsedButton;
      index = 4;
      if (tokens.length > 4) {
        const parsedCount = countToken(tokens[4] ?? "");
        if (parsedCount !== null) {
          count = parsedCount;
          index = 5;
        }
      }
    }
  }
  const modifiers = parseModifiers(tokens.slice(index));
  if (modifiers === null) return invalid("CLICK", "invalid CLICK");
  return { kind: "click", pageId, x, y, button, count, modifiers };
}

function parseType(rest: string): ClientMessage {
  const space = rest.indexOf(" ");
  const pageToken = space === -1 ? rest : rest.slice(0, space);
  const pageId = pageIdOf(pageToken);
  if (pageId === null || pageToken.length === 0) return invalid("TYPE", "invalid TYPE");
  const text = space === -1 ? "" : rest.slice(space + 1);
  return { kind: "type", pageId, text };
}

function parseKey(rest: string): ClientMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  const name = tokens?.[1] ?? "";
  if (tokens === null || tokens.length < 2 || pageId === null || !/^[a-z0-9]+$/.test(name)) {
    return invalid("KEY", "invalid KEY");
  }
  const modifiers = parseModifiers(tokens.slice(2));
  if (modifiers === null || modifiers.some((modifier) => modifier === name)) return invalid("KEY", "invalid KEY");
  return { kind: "key", pageId, name, modifiers };
}

function parseClientTest(rest: string): ClientMessage {
  const tokens = splitTokens(rest);
  const format = tokens?.[0] ?? "";
  if (tokens === null || tokens.length === 0 || !isToken(format)) return invalid("TEST", "invalid TEST");
  if (tokens.length === 1) return { kind: "test", format };
  const width = parseUint(tokens[1] ?? "");
  const height = parseUint(tokens[2] ?? "");
  if (tokens.length !== 3 || width === null || height === null) return invalid("TEST", "invalid TEST");
  return { kind: "test", format, width, height };
}

/**
 * Server lines. A leading integer on `ERROR` is the page id, so session-level
 * error text must not start with an integer token.
 */
export function parseServerLine(line: string): ServerMessage {
  if (line.length === 0) return { kind: "ignore" };
  const { command, rest } = commandOf(line);
  switch (command) {
    case "SESSION":
      return parseSession(rest);
    case "FEATURES":
      return parseServerNames("features", rest);
    case "FORMATS":
      return parseServerNames("formats", rest);
    case "PAGE":
      return parsePage(rest);
    case "PAGES":
      return parsePages(rest);
    case "STATUS":
      return parseStatus(rest);
    case "TITLE":
      return parseTitle(rest);
    case "HISTORY":
      return parseHistory(rest);
    case "SIZE":
      return parseSize(rest);
    case "FRAME":
      return parseFrame(rest);
    case "MAP":
      return parseMap(rest);
    case "AREA":
      return parseArea(rest);
    case "TEST":
      return parseServerTest(rest);
    case "MATCH":
      return parseMatch(rest);
    case "NOMATCH":
      return parseNoMatch(rest);
    case "CHANGED":
      return parseChanged(rest);
    case "SELECTION":
    case "TEXT": {
      const tokens = splitTokens(rest);
      const pageId = pageIdOf(tokens?.[0] ?? "");
      const length = parseUint(tokens?.[1] ?? "");
      if (pageId === null || length === null) return invalidServer(command, `invalid ${command}`);
      return { kind: command === "TEXT" ? "text" : "selection", pageId, length };
    }
    case "FOCUS":
      return parseFocus(rest);
    case "DOWNLOAD":
      return parseDownload(rest);
    case "UPLOAD":
      return parseUpload(rest);
    case "DIALOG":
    case "DIALOGDEFAULT":
    case "DIALOGEND": {
      const fields = dialogFields(rest);
      if (!fields) return invalidServer(command, "invalid " + command);
      const { pageId, dialogId, tail } = fields;
      if (command === "DIALOGEND" && !tail) return { kind: "dialogend", pageId, dialogId };
      if (command === "DIALOGDEFAULT") {
        const value = parseDialogText(tail);
        if (value !== null) return { kind: "dialogdefault", pageId, dialogId, value };
      }
      if (command === "DIALOG") {
        const { command: dialogType, rest: body } = commandOf(tail);
        const { command: origin, rest: text } = commandOf(body);
        const message = parseDialogText(text);
        if (
          origin &&
          message !== null &&
          (dialogType === "alert" || dialogType === "confirm" || dialogType === "prompt")
        ) {
          return { kind: "dialog", pageId, dialogId, dialogType, origin, message };
        }
      }
      return invalidServer(command, "invalid " + command);
    }
    case "AUTHREQ":
      return parseAuthReq(rest);
    case "PING":
      return { kind: "ping" };
    case "PONG":
      return { kind: "pong" };
    case "SHUTDOWN":
      return { kind: "shutdown", reason: rest };
    case "ERROR":
      return parseError(rest);
    default:
      return { kind: "unknown", command };
  }
}

function parseSession(rest: string): ServerMessage {
  const tokens = splitTokens(rest);
  const sessionId = tokens?.[0] ?? "";
  if (tokens === null || !isToken(sessionId)) return invalidServer("SESSION", "invalid SESSION");
  return { kind: "session", sessionId };
}

function parseServerNames(kind: "features" | "formats", rest: string): ServerMessage {
  const tokens = splitTokens(rest);
  if (tokens === null || tokens.some((token) => !isToken(token))) {
    return invalidServer(kind === "features" ? "FEATURES" : "FORMATS", `invalid ${kind}`);
  }
  return kind === "features" ? { kind, features: tokens } : { kind, formats: tokens };
}

function parsePage(rest: string): ServerMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  const url = tokens?.[1] ?? "";
  if (tokens === null || pageId === null || url.length === 0) return invalidServer("PAGE", "invalid PAGE");
  return { kind: "page", pageId, url };
}

function parsePages(rest: string): ServerMessage {
  const tokens = splitTokens(rest);
  const count = parseUint(tokens?.[0] ?? "");
  if (tokens === null || count === null) return invalidServer("PAGES", "invalid PAGES");
  return { kind: "pages", count };
}

function parseStatus(rest: string): ServerMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  const loading = bit(tokens?.[1] ?? "");
  const url = tokens?.[2] ?? "";
  if (tokens === null || pageId === null || loading === null || url.length === 0) {
    return invalidServer("STATUS", "invalid STATUS");
  }
  return { kind: "status", pageId, loading, url };
}

function parseTitle(rest: string): ServerMessage {
  const space = rest.indexOf(" ");
  const pageToken = space === -1 ? rest : rest.slice(0, space);
  const pageId = pageIdOf(pageToken);
  if (pageId === null) return invalidServer("TITLE", "invalid TITLE");
  return { kind: "title", pageId, text: space === -1 ? "" : rest.slice(space + 1) };
}

function parseHistory(rest: string): ServerMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  const canBack = bit(tokens?.[1] ?? "");
  const canForward = bit(tokens?.[2] ?? "");
  if (tokens === null || pageId === null || canBack === null || canForward === null) {
    return invalidServer("HISTORY", "invalid HISTORY");
  }
  return { kind: "history", pageId, canBack, canForward };
}

function parseSize(rest: string): ServerMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  const contentWidth = parseUint(tokens?.[1] ?? "");
  const contentHeight = parseUint(tokens?.[2] ?? "");
  const scrollable = bit(tokens?.[3] ?? "");
  if (
    tokens === null ||
    tokens.length < 4 ||
    pageId === null ||
    contentWidth === null ||
    contentHeight === null ||
    scrollable === null
  ) {
    return invalidServer("SIZE", "invalid SIZE");
  }
  // A lone extra field stays ignorable. The scroll offsets are a pair.
  if (tokens.length < 6) return { kind: "size", pageId, contentWidth, contentHeight, scrollable };
  const scrollX = parseUint(tokens[4] ?? "");
  const scrollY = parseUint(tokens[5] ?? "");
  if (scrollX === null || scrollY === null) return invalidServer("SIZE", "invalid SIZE");
  return { kind: "size", pageId, contentWidth, contentHeight, scrollable, scrollX, scrollY };
}

function parseFrame(rest: string): ServerMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  const format = tokens?.[1] ?? "";
  const width = parseUint(tokens?.[2] ?? "");
  const height = parseUint(tokens?.[3] ?? "");
  const length = parseUint(tokens?.[4] ?? "");
  if (tokens === null || pageId === null || !isToken(format) || width === null || height === null || length === null) {
    return invalidServer("FRAME", "invalid FRAME");
  }
  if (tokens.length >= 6) {
    const x = parseUint(tokens[5] ?? "");
    const y = parseUint(tokens[6] ?? "");
    if (x === null || y === null) return invalidServer("FRAME", "invalid FRAME");
    return { kind: "frame", pageId, format, width, height, length, x, y };
  }
  return { kind: "frame", pageId, format, width, height, length };
}

function parseMap(rest: string): ServerMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  const count = parseUint(tokens?.[1] ?? "");
  if (tokens === null || pageId === null || count === null) return invalidServer("MAP", "invalid MAP");
  return { kind: "map", pageId, count };
}

function parseArea(rest: string): ServerMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  const id = parseUint(tokens?.[1] ?? "");
  const x = parseIntToken(tokens?.[2] ?? "");
  const y = parseIntToken(tokens?.[3] ?? "");
  const w = parseUint(tokens?.[4] ?? "");
  const h = parseUint(tokens?.[5] ?? "");
  const type = tokens?.[6] ?? "";
  if (
    tokens === null ||
    pageId === null ||
    id === null ||
    x === null ||
    y === null ||
    w === null ||
    h === null ||
    w < 1 ||
    h < 1 ||
    !isToken(type)
  ) {
    return invalidServer("AREA", "invalid AREA");
  }
  const href = tokens[7];
  if (href !== undefined && !isToken(href) && !/^https?:\/\/\S+$/.test(href)) {
    return invalidServer("AREA", "invalid AREA");
  }
  return { kind: "area", pageId, id, x, y, w, h, type, href };
}

function parseServerTest(rest: string): ServerMessage {
  const tokens = splitTokens(rest);
  const format = tokens?.[0] ?? "";
  const width = parseUint(tokens?.[1] ?? "");
  const height = parseUint(tokens?.[2] ?? "");
  const length = parseUint(tokens?.[3] ?? "");
  if (tokens === null || !isToken(format) || width === null || height === null || length === null) {
    return invalidServer("TEST", "invalid TEST");
  }
  return { kind: "test", format, width, height, length };
}

function parseMatch(rest: string): ServerMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  const index = parseUint(tokens?.[1] ?? "");
  const total = parseUint(tokens?.[2] ?? "");
  if (
    tokens === null ||
    pageId === null ||
    index === null ||
    total === null ||
    index < 1 ||
    total < 1 ||
    index > total
  ) {
    return invalidServer("MATCH", "invalid MATCH");
  }
  return { kind: "match", pageId, index, total };
}

function parseNoMatch(rest: string): ServerMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  if (tokens === null || pageId === null) return invalidServer("NOMATCH", "invalid NOMATCH");
  return { kind: "nomatch", pageId };
}

function parseChanged(rest: string): ServerMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  if (tokens === null || pageId === null) return invalidServer("CHANGED", "invalid CHANGED");
  return { kind: "changed", pageId };
}

function parseFocus(rest: string): ServerMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  const target = tokens?.[1] ?? "";
  if (tokens === null || pageId === null) return invalidServer("FOCUS", "invalid FOCUS");
  if (target === "none") return { kind: "focus", pageId, areaId: "none" };
  const areaId = parseUint(target);
  if (areaId === null) return invalidServer("FOCUS", "invalid FOCUS");
  return { kind: "focus", pageId, areaId };
}

function parseDownload(rest: string): ServerMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  const id = tokens?.[1] ?? "";
  const filename = tokens?.[2] ?? "";
  const size = parseUint(tokens?.[3] ?? "");
  const url = tokens?.[4] ?? "";
  if (
    tokens === null ||
    pageId === null ||
    !isToken(id) ||
    filename.length === 0 ||
    filename.includes(" ") ||
    size === null ||
    url.length === 0
  ) {
    return invalidServer("DOWNLOAD", "invalid DOWNLOAD");
  }
  return { kind: "download", pageId, id, filename, size, url };
}

function parseUpload(rest: string): ServerMessage {
  const tokens = splitTokens(rest);
  const pageId = pageIdOf(tokens?.[0] ?? "");
  const id = tokens?.[1] ?? "";
  const url = tokens?.[2] ?? "";
  if (tokens === null || pageId === null || !isToken(id) || url.length === 0 || url.includes(" ")) {
    return invalidServer("UPLOAD", "invalid UPLOAD");
  }
  return { kind: "upload", pageId, id, url };
}

function parseAuthReq(rest: string): ServerMessage {
  const parsed = parseSchemeTail(rest);
  if (!parsed) return invalidServer("AUTHREQ", "invalid AUTHREQ");
  return { kind: "authreq", pageId: parsed.pageId, scheme: parsed.scheme, realm: parsed.text };
}

function parseError(rest: string): ServerMessage {
  if (rest.length === 0) return { kind: "error", text: "" };
  const space = rest.indexOf(" ");
  const first = space === -1 ? rest : rest.slice(0, space);
  const pageId = parseUint(first);
  if (pageId !== null) {
    return { kind: "error", pageId, text: space === -1 ? "" : rest.slice(space + 1) };
  }
  return { kind: "error", text: rest };
}
