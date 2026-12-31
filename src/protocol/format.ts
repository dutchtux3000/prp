import type { Area } from "./messages";

function line(command: string, args: Array<string | number> = []): string {
  if (args.length === 0) return `${command}\n`;
  return `${command} ${args.join(" ")}\n`;
}

export function formatSession(sessionId: string): string {
  return line("SESSION", [sessionId]);
}

export function formatFeatures(features: string[]): string {
  return line("FEATURES", features);
}

export function formatFormats(formats: string[]): string {
  return line("FORMATS", formats);
}

export function formatPage(pageId: number, url: string): string {
  return line("PAGE", [pageId, url]);
}

export function formatPages(count: number): string {
  return line("PAGES", [count]);
}

export function formatStatus(pageId: number, loading: number, url: string): string {
  return line("STATUS", [pageId, loading, url]);
}

export function formatTitle(pageId: number, text: string): string {
  return text.length > 0 ? `TITLE ${pageId} ${text}\n` : `TITLE ${pageId}\n`;
}

export function formatHistory(pageId: number, canBack: number, canForward: number): string {
  return line("HISTORY", [pageId, canBack, canForward]);
}

export function formatSize(
  pageId: number,
  contentWidth: number,
  contentHeight: number,
  scrollable: number,
  scrollX: number,
  scrollY: number,
): string {
  return line("SIZE", [pageId, contentWidth, contentHeight, scrollable, scrollX, scrollY]);
}

export function formatFrame(
  pageId: number,
  format: string,
  width: number,
  height: number,
  length: number,
  x?: number,
  y?: number,
): string {
  const args: Array<string | number> = [pageId, format, width, height, length];
  if (x !== undefined && y !== undefined) args.push(x, y);
  return line("FRAME", args);
}

export function formatMap(pageId: number, count: number): string {
  return line("MAP", [pageId, count]);
}

export function formatArea(pageId: number, area: Area): string {
  const args: Array<string | number> = [pageId, area.id, area.x, area.y, area.w, area.h, area.type];
  if (area.href) args.push(area.href);
  return line("AREA", args);
}

export function formatTest(format: string, width: number, height: number, length: number): string {
  return line("TEST", [format, width, height, length]);
}

export function formatMatch(pageId: number, index: number, total: number): string {
  return line("MATCH", [pageId, index, total]);
}

export function formatNoMatch(pageId: number): string {
  return line("NOMATCH", [pageId]);
}

export function formatChanged(pageId: number): string {
  return line("CHANGED", [pageId]);
}

export function formatSelection(pageId: number, length: number): string {
  return line("SELECTION", [pageId, length]);
}

export function formatText(pageId: number, length: number): string {
  return line("TEXT", [pageId, length]);
}

export function formatFocus(pageId: number, areaId: number | "none"): string {
  return line("FOCUS", [pageId, areaId]);
}

export function formatDownload(pageId: number, id: string, filename: string, size: number, url: string): string {
  return line("DOWNLOAD", [pageId, id, filename, size, url]);
}

export function formatUpload(pageId: number, id: string, url: string): string {
  return line("UPLOAD", [pageId, id, url]);
}

function dialogText(value: string): string {
  return value ? " " + value.replaceAll("\\", "\\\\").replaceAll("\r", "\\r").replaceAll("\n", "\\n") : "";
}

export function formatDialog(
  pageId: number,
  dialogId: number,
  type: "alert" | "confirm" | "prompt",
  origin: string,
  message: string,
): string {
  return line("DIALOG", [pageId, dialogId, type, origin + dialogText(message)]);
}

export function formatDialogDefault(pageId: number, dialogId: number, value: string): string {
  return line("DIALOGDEFAULT", [pageId, dialogId + dialogText(value)]);
}

export function formatDialogReply(pageId: number, dialogId: number, action: "ok" | "cancel", value = ""): string {
  return line("DIALOGREPLY", [pageId, dialogId, action + dialogText(value)]);
}

export function formatDialogEnd(pageId: number, dialogId: number): string {
  return line("DIALOGEND", [pageId, dialogId]);
}

export function formatAuthReq(pageId: number, scheme: string, realm: string): string {
  return line("AUTHREQ", [pageId, scheme, realm]);
}

export function formatPing(): string {
  return line("PING");
}

export function formatPong(): string {
  return line("PONG");
}

export function formatShutdown(reason: string): string {
  return reason.length > 0 ? `SHUTDOWN ${reason}\n` : "SHUTDOWN\n";
}

export function formatError(text: string, pageId?: number): string {
  if (pageId === undefined) return `ERROR ${text}\n`;
  return text.length > 0 ? `ERROR ${pageId} ${text}\n` : `ERROR ${pageId}\n`;
}
