import { readFileSync } from "node:fs";
import canalPath from "./pages/media/canal.jpg" with { type: "file" };
import lockPath from "./pages/media/lock.jpg" with { type: "file" };
import ropewalkPath from "./pages/media/ropewalk.jpg" with { type: "file" };

function jpeg(path: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(readFileSync(path));
}

/** Figures for `/tests/article`. Paths are bundled with the server. */
export const articleMedia: Record<string, Uint8Array<ArrayBuffer>> = {
  "/tests/article/canal.jpg": jpeg(canalPath),
  "/tests/article/lock.jpg": jpeg(lockPath),
  "/tests/article/ropewalk.jpg": jpeg(ropewalkPath),
};
