import { decodePng, encodePng } from "./png";

/** Largest browser edge. A tiny zoom on a full viewport would otherwise allocate a huge frame. */
const MAX_RENDER_EDGE = 8192;

/**
 * `PRP_RENDER_ZOOM=1` lays the page out at `viewport / scale` and scales the
 * screenshot back to the viewport. Unset keeps CSS zoom. The wire is unchanged:
 * the frame stays one pixel per viewport pixel.
 *
 * Scale 1 renders at the requested size. Scale 0.5 renders at twice that size
 * and returns the original frame, so the page looks half as large. Scale 2
 * renders at half size and returns the original frame, so the page looks twice
 * as large.
 */
export function renderZoomFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PRP_RENDER_ZOOM?.trim() === "1";
}

export function renderViewport(width: number, height: number, scale: number): { width: number; height: number } {
  const zoom = scale > 0 ? scale : 1;
  return {
    width: clampEdge(Math.round(width / zoom)),
    height: clampEdge(Math.round(height / zoom)),
  };
}

function clampEdge(value: number): number {
  if (!Number.isFinite(value) || value < 1) return 1;
  return Math.min(MAX_RENDER_EDGE, value);
}

/** Map one viewport pixel into the browser viewport. */
export function mapToRender(value: number, view: number, render: number): number {
  if (view === render || view <= 0 || render <= 0) return value;
  const mapped = (value * render) / view;
  if (mapped <= 0) return 0;
  if (mapped >= render) return Math.max(0, render - 0.01);
  return mapped;
}

/** Map a length, such as a scroll offset or content size, between the two grids. */
export function mapLength(value: number, from: number, to: number): number {
  if (from === to || from <= 0) return value;
  return Math.max(0, Math.round((value * to) / from));
}

/** Map a box edge so the far edge uses the same rounding as the near edge. */
export function mapSpan(start: number, length: number, from: number, to: number): { start: number; length: number } {
  if (from === to || from <= 0) return { start, length };
  let near = Math.round((start * to) / from);
  let far = Math.round(((start + length) * to) / from);
  if (near < 0) near = 0;
  if (far > to) far = to;
  if (far < near) far = near;
  return { start: near, length: far - near };
}

/** Average source pixels into `width` by `height`. Integer ratios keep a solid color exact. */
export function scaleRgba(
  source: Uint8Array,
  sourceWidth: number,
  sourceHeight: number,
  width: number,
  height: number,
): Uint8Array {
  if (width < 1 || height < 1 || sourceWidth < 1 || sourceHeight < 1) throw new Error("png image is incomplete");
  if (source.length < sourceWidth * sourceHeight * 4) throw new Error("png image is incomplete");
  if (sourceWidth === width && sourceHeight === height) return source;
  const out = new Uint8Array(width * height * 4);
  const scaleX = sourceWidth / width;
  const scaleY = sourceHeight / height;
  for (let y = 0; y < height; y += 1) {
    const y0 = y * scaleY;
    const y1 = (y + 1) * scaleY;
    const yStart = Math.floor(y0);
    const yEnd = Math.min(sourceHeight, Math.ceil(y1 - 1e-9));
    for (let x = 0; x < width; x += 1) {
      const x0 = x * scaleX;
      const x1 = (x + 1) * scaleX;
      const xStart = Math.floor(x0);
      const xEnd = Math.min(sourceWidth, Math.ceil(x1 - 1e-9));
      let red = 0;
      let green = 0;
      let blue = 0;
      let alpha = 0;
      let weight = 0;
      for (let sy = yStart; sy < yEnd; sy += 1) {
        const yCoverage = Math.min(y1, sy + 1) - Math.max(y0, sy);
        if (yCoverage <= 0) continue;
        const row = sy * sourceWidth;
        for (let sx = xStart; sx < xEnd; sx += 1) {
          const xCoverage = Math.min(x1, sx + 1) - Math.max(x0, sx);
          if (xCoverage <= 0) continue;
          const cover = xCoverage * yCoverage;
          const index = (row + sx) * 4;
          red += (source[index] ?? 0) * cover;
          green += (source[index + 1] ?? 0) * cover;
          blue += (source[index + 2] ?? 0) * cover;
          alpha += (source[index + 3] ?? 0) * cover;
          weight += cover;
        }
      }
      const dest = (y * width + x) * 4;
      if (weight <= 0) continue;
      out[dest] = Math.round(red / weight);
      out[dest + 1] = Math.round(green / weight);
      out[dest + 2] = Math.round(blue / weight);
      out[dest + 3] = Math.round(alpha / weight);
    }
  }
  return out;
}

/** Scale a screenshot to the viewport. The same bytes are returned when the size already matches. */
export function scalePng(bytes: Uint8Array, width: number, height: number): Uint8Array {
  const decoded = decodePng(bytes);
  if (decoded.width === width && decoded.height === height) return bytes;
  return encodePng(width, height, scaleRgba(decoded.data, decoded.width, decoded.height, width, height));
}
