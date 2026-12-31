export const MAX_CLIENT_LINE = 65_536;

export type WireLine = { ok: true; line: string } | { ok: false; reason: string };

/** One PRP control message is a single LF-terminated line. */
export function readWireLine(input: string): WireLine {
  let line = input;
  if (line.endsWith("\n")) line = line.slice(0, -1);
  if (line.endsWith("\r")) line = line.slice(0, -1);
  if (line.includes("\n") || line.includes("\r")) {
    return { ok: false, reason: "control message contains a line break" };
  }
  return { ok: true, line };
}

export function parseUint(token: string): number | null {
  if (!/^(0|[1-9]\d*)$/.test(token)) return null;
  const value = Number(token);
  if (!Number.isSafeInteger(value)) return null;
  return value;
}

export function parseIntToken(token: string): number | null {
  if (!/^-?(0|[1-9]\d*)$/.test(token)) return null;
  const value = Number(token);
  if (!Number.isSafeInteger(value)) return null;
  return value;
}

export function parseDecimal(token: string): number | null {
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(token)) return null;
  const value = Number(token);
  if (!Number.isFinite(value)) return null;
  return value;
}

export function splitTokens(rest: string): string[] | null {
  if (rest.length === 0) return [];
  const tokens = rest.split(" ");
  if (tokens.some((token) => token.length === 0)) return null;
  return tokens;
}

export function isToken(value: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(value);
}
