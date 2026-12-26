import { encode } from "jpeg-js";
import { encodeGif, encodeGifPixels, gifPixels } from "./gif";
import type { ColorCount, Dither } from "./palette";
import { reduceColors } from "./palette";
import { decodePng, encodePng, pngSize } from "./png";
import { testPng } from "./test-image";

export const IMPLEMENTED_FORMATS = ["png", "jpeg", "gif"] as const;

export type FrameFormat = (typeof IMPLEMENTED_FORMATS)[number];

export type FrameOptions = {
  format: FrameFormat;
  quality: number;
  colors: ColorCount | null;
  dither: Dither;
};

let jpegProbe: Uint8Array | null = null;
let gifProbe: Uint8Array | null = null;

export function jpegQuality(value: string | undefined, fallback = 75): number {
  if (value === undefined || !/^[0-9]+$/.test(value)) return fallback;
  const quality = Number(value);
  if (!Number.isInteger(quality) || quality < 1 || quality > 100) return fallback;
  return quality;
}

export function colorCount(value: string | undefined): ColorCount | null {
  if (value === "2" || value === "16" || value === "216" || value === "256") return Number(value) as ColorCount;
  return null;
}

export function ditherMode(value: string | undefined): Dither {
  if (value === "d" || value === "p" || value === "n") return value;
  return "n";
}

export function encodeJpeg(rgba: Uint8Array, width: number, height: number, quality: number): Uint8Array {
  const encoded = encode({ data: rgba, width, height }, quality);
  return new Uint8Array(encoded.data);
}

export function probeImage(format: FrameFormat): { bytes: Uint8Array; width: number; height: number } {
  if (format === "png") {
    const bytes = testPng();
    const size = pngSize(bytes);
    return { bytes, width: size.width, height: size.height };
  }
  if (format === "gif") {
    if (!gifProbe) gifProbe = encodeGif(new Uint8Array([255, 0, 0, 255]), 1, 1, null, "n");
    return { bytes: gifProbe, width: 1, height: 1 };
  }
  if (!jpegProbe) jpegProbe = encodeJpeg(new Uint8Array([255, 0, 0, 255]), 1, 1, 90);
  return { bytes: jpegProbe, width: 1, height: 1 };
}

export function isFrameFormat(value: string | undefined): value is FrameFormat {
  return value === "png" || value === "jpeg" || value === "gif";
}

/** Keep an untouched PNG screenshot. Otherwise quantize, then encode PNG, JPEG, or GIF. */
export function transcodePng(
  png: Uint8Array,
  options: FrameOptions,
): { format: FrameFormat; bytes: Uint8Array; width: number; height: number } {
  if (options.format === "png" && options.colors === null) {
    const size = pngSize(png);
    return { format: "png", bytes: png, width: size.width, height: size.height };
  }
  const { data, width, height } = decodePng(png);
  const pixels = framePixels(data, width, height, options);
  return { format: options.format, bytes: encodePixels(pixels, width, height, options), width, height };
}

// Reduce the whole viewport before diffing. Ordered dithering uses viewport
// coordinates and Floyd–Steinberg can propagate a change beyond its source.
export function framePixels(data: Uint8Array, width: number, height: number, options: FrameOptions): Uint8Array {
  if (options.format === "gif") return gifPixels(data, width, height, options.colors, options.dither);
  return options.colors === null ? data : reduceColors(data, width, height, options.colors, options.dither);
}

export function encodePixels(pixels: Uint8Array, width: number, height: number, options: FrameOptions): Uint8Array {
  if (options.format === "gif") return encodeGifPixels(pixels, width, height);
  if (options.format === "jpeg") return encodeJpeg(pixels, width, height, options.quality);
  return encodePng(width, height, pixels);
}
