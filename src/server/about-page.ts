import { CompiledViewEngine, createCompiledViewArtifact } from "@warblerjs/view";
import templateSource from "./views/about.html" with { type: "text" };
import { PROTOCOL_VERSION } from "../protocol/version";
import { PROTOCOL_FEATURES } from "./levels";
import { flashwrightVersion } from "./runtime";

/** Names the browser context so `/about` can tell which session loaded it. */
export const SESSION_COOKIE = "prp_session";

export type AboutSession = {
  id: string;
  features: readonly string[];
};

// Bun types every HTML import as HTMLBundle, even with the text loader.
function htmlText(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("Expected HTML loaded as text");
  return value;
}

// Compiled once at load. Tailwind and Sass stay off; this page is plain HTML.
const aboutView = new CompiledViewEngine(
  createCompiledViewArtifact({
    templates: { about: htmlText(templateSource) },
  }),
);

function sessionCookie(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const split = trimmed.indexOf("=");
    if (split <= 0 || trimmed.slice(0, split) !== SESSION_COOKIE) continue;
    const value = trimmed.slice(split + 1);
    return /^[0-9a-f]{32}$/.test(value) ? value : null;
  }
  return null;
}

function featureText(features: readonly string[]): string {
  return features.length === 0 ? "none" : features.join(" ");
}

function renderAbout(userAgent: string, session: AboutSession | null): string {
  const used = session ? [...session.features] : [];
  const usedSet = new Set(used);
  const unused = PROTOCOL_FEATURES.filter((feature) => !usedSet.has(feature));
  return aboutView.render("about", {
    bun: Bun.version,
    flashwright: flashwrightVersion(),
    userAgent,
    session: session?.id ?? "none",
    protocol: PROTOCOL_VERSION,
    used: featureText(used),
    unused: featureText(unused),
  });
}

export function aboutResponse(
  req: Request,
  userAgent: string,
  lookup: (id: string) => AboutSession | null,
): Response {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return new Response("method not allowed", { status: 405 });
  }
  const id = sessionCookie(req.headers.get("cookie"));
  const session = id ? lookup(id) : null;
  return new Response(renderAbout(userAgent, session), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
