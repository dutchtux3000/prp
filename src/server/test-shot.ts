import type { BrowserPool } from "./browser";

export const TEST_ARTICLE_PATH = "/tests/article";
export const TEST_IMAGE_WIDTH = 640;
export const TEST_IMAGE_HEIGHT = 480;

const shots = new Map<string, Promise<Uint8Array>>();

/**
 * Screenshot the article at one size. The page is not a session page.
 * Repeated asks for the same origin and size share one capture.
 */
export function captureTestArticle(
  pool: BrowserPool,
  origin: string,
  width: number,
  height: number,
): Promise<Uint8Array> {
  const key = `${origin} ${width}x${height}`;
  const cached = shots.get(key);
  if (cached) return cached;
  const pending = pool.captureUrl(`${origin}${TEST_ARTICLE_PATH}`, width, height).catch((error: unknown) => {
    shots.delete(key);
    throw error;
  });
  shots.set(key, pending);
  return pending;
}
