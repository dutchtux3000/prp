import { GIFEncoder } from "gifenc";
import type { ColorCount, Dither } from "./palette";
import { reduceColors } from "./palette";

/** One still GIF. `gifenc` writes the file. `colors` omitted keeps exact colors up to 256, then the fixed 256 palette. */
export function encodeGif(
  rgba: Uint8Array,
  width: number,
  height: number,
  colors: ColorCount | null,
  dither: Dither,
): Uint8Array {
  return encodeGifPixels(gifPixels(rgba, width, height, colors, dither), width, height);
}

/** Pixels already reduced to at most 256 colors across the viewport. */
export function encodeGifPixels(source: Uint8Array, width: number, height: number): Uint8Array {
  const count = width * height;
  const indexOf = new Map<number, number>();
  const palette: [number, number, number][] = [];
  const indices = new Uint8Array(count);
  for (let index = 0; index < count; index += 1) {
    const offset = index * 4;
    const red = source[offset] ?? 0;
    const green = source[offset + 1] ?? 0;
    const blue = source[offset + 2] ?? 0;
    const key = (red << 16) | (green << 8) | blue;
    let color = indexOf.get(key);
    if (color === undefined) {
      color = palette.length;
      indexOf.set(key, color);
      palette.push([red, green, blue]);
    }
    indices[index] = color;
  }
  const gif = GIFEncoder();
  gif.writeFrame(indices, width, height, {
    palette,
    repeat: -1,
    delay: 0,
    colorDepth: codeDepth(palette.length),
  });
  gif.finish();
  return gif.bytes();
}

export function decodeGif(bytes: Uint8Array): { width: number; height: number; data: Uint8Array } {
  if (bytes.length < 13 || String.fromCharCode(...bytes.subarray(0, 6)) !== "GIF89a") throw new Error("bad gif");
  const packed = bytes[10] ?? 0;
  if ((packed & 0x80) === 0) throw new Error("gif is missing a color table");
  const tableSize = 2 << (packed & 0x07);
  let cursor = 13;
  const palette = bytes.subarray(cursor, cursor + tableSize * 3);
  cursor += tableSize * 3;
  while ((bytes[cursor] ?? 0) === 0x21) {
    cursor += 2;
    cursor = skipSubBlocks(bytes, cursor);
  }
  if ((bytes[cursor] ?? 0) !== 0x2c) throw new Error("gif is missing an image");
  cursor += 1;
  const imageWidth = read16(bytes, cursor + 4);
  const imageHeight = read16(bytes, cursor + 6);
  cursor += 9;
  const minCodeSize = bytes[cursor] ?? 0;
  cursor += 1;
  const compressed: number[] = [];
  while (cursor < bytes.length) {
    const size = bytes[cursor] ?? 0;
    cursor += 1;
    if (size === 0) break;
    compressed.push(...bytes.subarray(cursor, cursor + size));
    cursor += size;
  }
  const indices = lzwDecode(Uint8Array.from(compressed), minCodeSize, imageWidth * imageHeight);
  const data = new Uint8Array(imageWidth * imageHeight * 4);
  for (let index = 0; index < indices.length; index += 1) {
    const color = indices[index] ?? 0;
    const offset = color * 3;
    const pixel = index * 4;
    data[pixel] = palette[offset] ?? 0;
    data[pixel + 1] = palette[offset + 1] ?? 0;
    data[pixel + 2] = palette[offset + 2] ?? 0;
    data[pixel + 3] = 255;
  }
  return { width: imageWidth, height: imageHeight, data };
}

export function gifPixels(
  rgba: Uint8Array,
  width: number,
  height: number,
  colors: ColorCount | null,
  dither: Dither,
): Uint8Array {
  if (colors !== null) return reduceColors(rgba, width, height, colors, dither);
  if (uniqueColors(rgba) <= 256) return rgba;
  return reduceColors(rgba, width, height, 256, "n");
}

function uniqueColors(rgba: Uint8Array): number {
  const seen = new Set<number>();
  for (let offset = 0; offset < rgba.length; offset += 4) {
    seen.add(((rgba[offset] ?? 0) << 16) | ((rgba[offset + 1] ?? 0) << 8) | (rgba[offset + 2] ?? 0));
    if (seen.size > 256) return seen.size;
  }
  return seen.size;
}

function codeDepth(colorCount: number): number {
  let bits = 1;
  while (1 << bits < Math.max(colorCount, 2)) bits += 1;
  return Math.max(bits, 2);
}

function lzwDecode(bytes: Uint8Array, minCodeSize: number, count: number): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = eoiCode + 1;
  const table: number[][] = [];
  const reset = (): void => {
    table.length = 0;
    for (let index = 0; index < clearCode; index += 1) table.push([index]);
    codeSize = minCodeSize + 1;
    nextCode = eoiCode + 1;
  };
  reset();
  let bitPos = 0;
  const read = (): number => {
    let code = 0;
    for (let bit = 0; bit < codeSize; bit += 1) {
      const byte = bytes[bitPos >> 3] ?? 0;
      if ((byte >> (bitPos & 7)) & 1) code |= 1 << bit;
      bitPos += 1;
    }
    return code;
  };
  const out = new Uint8Array(count);
  let written = 0;
  let previous: number[] | null = null;
  while (written < count) {
    const code = read();
    if (code === clearCode) {
      reset();
      previous = null;
      continue;
    }
    if (code === eoiCode) break;
    let entry = table[code];
    if (!entry) {
      if (!previous || code !== nextCode) throw new Error("bad gif lzw");
      entry = previous.concat(previous[0] ?? 0);
    }
    for (const value of entry) {
      if (written < count) out[written] = value;
      written += 1;
    }
    if (previous && nextCode < 4096) {
      table[nextCode] = previous.concat(entry[0] ?? 0);
      nextCode += 1;
      if (nextCode === 1 << codeSize && codeSize < 12) codeSize += 1;
    }
    previous = entry;
  }
  if (written < count) throw new Error("gif lzw ended early");
  return out;
}

function skipSubBlocks(bytes: Uint8Array, cursor: number): number {
  while (cursor < bytes.length) {
    const size = bytes[cursor] ?? 0;
    cursor += 1;
    if (size === 0) return cursor;
    cursor += size;
  }
  throw new Error("gif is missing an image");
}

function read16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}
