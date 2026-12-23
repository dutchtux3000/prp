export const AUTH_USER = "ada";
export const AUTH_PASSWORD = "secret prp";
export const AUTH_REALM = `PRP Lab. User ${AUTH_USER}. Password ${AUTH_PASSWORD}`;

/** Realm from a Basic challenge, or null when the scheme is not Basic. */
export function basicRealm(header: string | undefined): string | null {
  if (!header) return null;
  const first = header.split("\n")[0] ?? "";
  const scheme = /^\s*([A-Za-z][A-Za-z0-9!#$%&'*+.^_`|~-]*)/.exec(first);
  if (scheme?.[1]?.toLowerCase() !== "basic") return null;
  const rest = first.slice(scheme[0].length);
  const quoted = /(?:^|,)\s*realm\s*=\s*"((?:\\.|[^"\\])*)"/i.exec(rest);
  if (quoted?.[1] !== undefined) return quoted[1].replace(/\\(.)/g, "$1").replace(/[\r\n]/g, "");
  const bare = /(?:^|,)\s*realm\s*=\s*([^\s,;]+)/i.exec(rest);
  if (bare?.[1] !== undefined) return bare[1].replace(/[\r\n]/g, "");
  return "";
}

/** `username:password` split on the first colon. An empty password is allowed. */
export function basicHeader(value: string): string {
  const split = value.indexOf(":");
  const user = split === -1 ? value : value.slice(0, split);
  const password = split === -1 ? "" : value.slice(split + 1);
  return `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function authPage(color: string): string {
  const user = escapeHtml(AUTH_USER);
  const password = escapeHtml(AUTH_PASSWORD);
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>PRP Auth</title>
    <style>
      html, body { margin: 0; padding: 0; background: #ffffff; color: #111; }
      html { scrollbar-width: none; }
      html::-webkit-scrollbar, body::-webkit-scrollbar { width: 0; height: 0; }
      #swatch { position: absolute; left: 0; top: 0; width: 80px; height: 80px; background: ${color}; }
      #account {
        position: absolute;
        left: 96px;
        top: 16px;
        margin: 0;
        font: 16px/24px sans-serif;
      }
    </style>
  </head>
  <body>
    <div id="swatch"></div>
    <p id="account">User ${user}<br>Password ${password}</p>
  </body>
</html>`;
}

function accepts(header: string | null): boolean {
  if (!header) return false;
  const match = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header);
  if (!match?.[1]) return false;
  const decoded = Buffer.from(match[1], "base64").toString("utf8");
  const split = decoded.indexOf(":");
  if (split < 0) return false;
  return decoded.slice(0, split) === AUTH_USER && decoded.slice(split + 1) === AUTH_PASSWORD;
}

export function authResponse(request: Request): Response {
  const url = new URL(request.url);
  if (url.searchParams.get("scheme") === "digest") {
    return new Response(authPage("#ff0000"), {
      status: 401,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "www-authenticate": `Digest realm="${AUTH_REALM}"`,
        "cache-control": "no-store",
      },
    });
  }
  if (accepts(request.headers.get("authorization"))) {
    return new Response(authPage("#0000ff"), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }
  return new Response(authPage("#ff0000"), {
    status: 401,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "www-authenticate": `Basic realm="${AUTH_REALM}", charset="UTF-8"`,
      "cache-control": "no-store",
    },
  });
}
