import { encode } from "jpeg-js";
import type { ColorCount, Dither } from "./palette";
import { reduceColors } from "./palette";
import { decodePng, encodePng, pngSize } from "./png";
import { testPng } from "./test-image";

export type FrameFormat = "png" | "jpeg";

export type FrameOptions = {
  format: FrameFormat;
  quality: number;
  colors: ColorCount | null;
  dither: Dither;
};

let jpegProbe: Uint8Array | null = null;

export function jpegQuality(value: string | undefined): number {
  if (value === undefined || !/^[0-9]+$/.test(value)) return 75;
  const quality = Number(value);
  if (!Number.isInteger(quality) || quality < 1 || quality > 100) return 75;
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
  if (!jpegProbe) jpegProbe = encodeJpeg(new Uint8Array([255, 0, 0, 255]), 1, 1, 90);
  return { bytes: jpegProbe, width: 1, height: 1 };
}

/** Keep an untouched PNG screenshot. Otherwise quantize, then encode PNG or JPEG. */
export function transcodePng(png: Uint8Array, options: FrameOptions): { format: FrameFormat; bytes: Uint8Array; width: number; height: number } {
  if (options.format === "png" && options.colors === null) {
    const size = pngSize(png);
    return { format: "png", bytes: png, width: size.width, height: size.height };
  }
  const image = decodePng(png);
  const pixels = options.colors === null ? image.data : reduceColors(image.data, image.width, image.height, options.colors, options.dither);
  if (options.format === "jpeg") {
    return {
      format: "jpeg",
      bytes: encodeJpeg(pixels, image.width, image.height, options.quality),
      width: image.width,
      height: image.height,
    };
  }
  return { format: "png", bytes: encodePng(image.width, image.height, pixels), width: image.width, height: image.height };
}
