const SEARCH_ADDRESS = "https://duckduckgo.com/search?q=";

/**
 * The address a location field asks for.
 * An `http` or `https` URL, `about:blank`, or a path that starts with `/` is used as written.
 * Any other text of two or more characters becomes a search address.
 * A single character, a blank field, or an `http` or `https` URL that contains a space is rejected.
 */
export function locationTarget(raw: string): string | null {
  const text = raw.trim();
  if (text.length === 0 || text.includes("\n")) return null;
  const lower = text.toLowerCase();
  if (lower.startsWith("http://") || lower.startsWith("https://")) {
    if (text.includes(" ")) return null;
    return text;
  }
  if (text === "about:blank" || text.startsWith("/")) {
    if (text.includes(" ")) return null;
    return text;
  }
  if (text.length < 2) return null;
  return `${SEARCH_ADDRESS}${encodeURIComponent(text)}`;
}
