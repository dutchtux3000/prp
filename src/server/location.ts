export const DEFAULT_SEARCH_ENGINE = "https://duckduckgo.com/search?q=";

function webUrl(url: URL | null): string | null {
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  if (url.username || url.password) return null;
  return url.href;
}

// Accept a search endpoint or a query prefix ending in the engine's parameter name and '='.
export function searchPrefix(engine = process.env.PRP_SEARCH_ENGINE): string {
  const url = URL.parse(engine?.trim() || DEFAULT_SEARCH_ENGINE);
  if (!url || !webUrl(url) || url.href.includes("#")) {
    throw new Error("PRP_SEARCH_ENGINE must be an HTTP(S) URL without credentials or a fragment");
  }
  if (url.search.endsWith("=")) return url.href;
  url.searchParams.delete("q");
  url.searchParams.set("q", "");
  return url.href;
}

export function resolveNavigation(raw: string, origin: string, search = DEFAULT_SEARCH_ENGINE): string | null {
  const text = raw.trim();
  if (!text || /[\r\n]/.test(text)) return null;
  if (text === "about:blank") return text;
  if (/^https?:/i.test(text)) return webUrl(URL.parse(text));
  if (/^(?:\/|\.\.?\/|[?#])/.test(text)) return webUrl(URL.parse(text, origin));

  // A port can look like a scheme separator in an address such as localhost:8080.
  const authority = text.split(/[/?#]/, 1)[0];
  const host = authority.replace(/:\d+$/, "");
  if (!/\s/.test(authority) && (host.includes(".") || host.startsWith("[") || /^localhost$/i.test(host))) {
    const scheme = /^(localhost|127(?:\.\d+){3}|\[::1\])$/i.test(host) ? "http" : "https";
    return webUrl(URL.parse(scheme + "://" + text));
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(text)) return null;
  if (!/\s/.test(text) && text.includes("/")) return webUrl(URL.parse(text, origin));
  return search + encodeURIComponent(text);
}
