import { expect, test } from "bun:test";
import { resolveNavigation, searchPrefix } from "../src/server/location";

const origin = "http://127.0.0.1:4173";

test("navigation distinguishes words, hosts and relative paths", () => {
  expect(resolveNavigation("  hello world  ", origin)).toBe("https://duckduckgo.com/search?q=hello%20world");
  expect(resolveNavigation("a", origin)).toBe("https://duckduckgo.com/search?q=a");
  expect(resolveNavigation("example.com help", origin)).toBe("https://duckduckgo.com/search?q=example.com%20help");
  expect(resolveNavigation("example.com:8443/a?b=c#d", origin)).toBe("https://example.com:8443/a?b=c#d");
  expect(resolveNavigation("localhost:8080", origin)).toBe("http://localhost:8080/");
  expect(resolveNavigation("[::1]:8000", origin)).toBe("http://[::1]:8000/");
  expect(resolveNavigation("tests/fixture", origin)).toBe(origin + "/tests/fixture");
  expect(resolveNavigation("user:pass@example.org", origin)).toBeNull();
  expect(resolveNavigation("   ", origin)).toBeNull();
});

test("search accepts an endpoint or a custom query parameter", () => {
  expect(searchPrefix("https://example.org/find")).toBe("https://example.org/find?q=");
  expect(searchPrefix("https://example.org/find?lang=en&text=")).toBe("https://example.org/find?lang=en&text=");
  expect(() => searchPrefix("file:///tmp")).toThrow("PRP_SEARCH_ENGINE");
});
