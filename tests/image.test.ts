import { expect, test } from "bun:test";
import { decode } from "jpeg-js";
import { colorCount, ditherMode, encodeJpeg, jpegQuality, probeImage, transcodePng } from "../src/server/codec";
import { decodeGif, encodeGif } from "../src/server/gif";
import { reduceColors } from "../src/server/palette";
import { decodePng, encodePng } from "../src/server/png";
import { rgba } from "./png";

function solid(width: number, height: number, color: [number, number, number, number]): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let index = 0; index < width * height; index += 1) data.set(color, index * 4);
  return data;
}

function decodeJpeg(bytes: Uint8Array) {
  const image = decode(bytes, { useTArray: true, formatAsRGBA: true });
  return { width: image.width, height: image.height, data: image.data };
}

test("round-trips an RGB png and leaves an untouched png screenshot alone", () => {
  const source = solid(2, 1, [255, 136, 0, 200]);
  source.set([0, 255, 0, 10], 4);
  const encoded = encodePng(2, 1, source);
  const decoded = decodePng(encoded);
  expect(decoded.width).toBe(2);
  expect(decoded.height).toBe(1);
  expect(rgba(decoded, 0, 0)).toEqual([255, 136, 0, 255]);
  expect(rgba(decoded, 1, 0)).toEqual([0, 255, 0, 255]);

  const probe = probeImage("png");
  const same = transcodePng(probe.bytes, { format: "png", quality: 75, colors: null, dither: "n" });
  expect(same.bytes).toBe(probe.bytes);
  expect(same.width).toBe(1);
  expect(same.height).toBe(1);
  expect(rgba(decodePng(same.bytes), 0, 0)).toEqual([255, 0, 0, 127]);
});

test("quantizes to the fixed palettes", () => {
  const wide = new Uint8Array(8);
  wide.set([255, 136, 0, 255], 0);
  wide.set([255, 0, 0, 255], 4);
  const reduced = reduceColors(wide, 2, 1, 216, "n");
  expect([...reduced.subarray(0, 4)]).toEqual([255, 153, 0, 255]);
  expect([...reduced.subarray(4, 8)]).toEqual([255, 0, 0, 255]);

  const gray = solid(1, 1, [100, 100, 100, 255]);
  expect([...reduceColors(gray, 1, 1, 16, "n").subarray(0, 3)]).toEqual([85, 0, 0]);
  expect([...reduceColors(gray, 1, 1, 256, "n").subarray(0, 3)]).toEqual([109, 109, 85]);

  const swatches = new Uint8Array([
    255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255,
  ]);
  const mono = reduceColors(swatches, 4, 1, 2, "n");
  expect([...mono.subarray(0, 3)]).toEqual([0, 0, 0]);
  expect([...mono.subarray(4, 7)]).toEqual([255, 255, 255]);
  expect([...mono.subarray(8, 11)]).toEqual([0, 0, 0]);
  expect([...mono.subarray(12, 15)]).toEqual([255, 255, 255]);

  const png = transcodePng(encodePng(2, 1, wide), { format: "png", quality: 75, colors: 216, dither: "n" });
  expect(png.format).toBe("png");
  expect(rgba(decodePng(png.bytes), 0, 0)).toEqual([255, 153, 0, 255]);
  expect(rgba(decodePng(png.bytes), 1, 0)).toEqual([255, 0, 0, 255]);
});

test("dithers only inside the palette and changes a flat non-palette color", () => {
  const flat = solid(8, 8, [128, 128, 128, 255]);
  const nearest = reduceColors(flat, 8, 8, 216, "n");
  const floyd = reduceColors(flat, 8, 8, 216, "d");
  const ordered = reduceColors(flat, 8, 8, 216, "p");
  const levels = new Set([0, 51, 102, 153, 204, 255]);
  for (const image of [nearest, floyd, ordered]) {
    for (let index = 0; index < image.length; index += 4) {
      expect(levels.has(image[index] ?? -1)).toBe(true);
      expect(levels.has(image[index + 1] ?? -1)).toBe(true);
      expect(levels.has(image[index + 2] ?? -1)).toBe(true);
    }
  }
  expect(ordered.some((value, index) => value !== nearest[index])).toBe(true);
  expect(floyd.some((value, index) => value !== nearest[index])).toBe(true);

  const red = reduceColors(solid(4, 4, [255, 0, 0, 255]), 4, 4, 216, "d");
  expect(red.every((value, index) => value === [255, 0, 0, 255][index % 4])).toBe(true);
});

test("encodes jpeg and ignores preference values outside the rules", () => {
  const jpeg = encodeJpeg(solid(2, 2, [255, 0, 0, 255]), 2, 2, 90);
  expect(jpeg[0]).toBe(0xff);
  expect(jpeg[1]).toBe(0xd8);
  const decoded = decodeJpeg(jpeg);
  expect(decoded.width).toBe(2);
  expect(decoded.height).toBe(2);
  const pixel = rgba(decoded, 0, 0);
  expect(pixel[0]).toBeGreaterThan(220);
  expect(pixel[1]).toBeLessThan(30);
  expect(pixel[2]).toBeLessThan(30);

  const transcoded = transcodePng(encodePng(2, 2, solid(2, 2, [255, 0, 0, 255])), {
    format: "jpeg",
    quality: 90,
    colors: null,
    dither: "n",
  });
  expect(transcoded.format).toBe("jpeg");
  expect(transcoded.bytes[0]).toBe(0xff);
  expect(transcoded.width).toBe(2);
  expect(transcoded.height).toBe(2);

  const probe = probeImage("jpeg");
  expect(probe.width).toBe(1);
  expect(probe.height).toBe(1);
  expect(probe.bytes[0]).toBe(0xff);
  expect(probe.bytes).toBe(probeImage("jpeg").bytes);

  expect(jpegQuality(undefined)).toBe(75);
  expect(jpegQuality("0")).toBe(75);
  expect(jpegQuality("101")).toBe(75);
  expect(jpegQuality("nope")).toBe(75);
  expect(jpegQuality("80")).toBe(80);
});

test("encodes a still gif and keeps exact colors under 256", () => {
  const gif = encodeGif(solid(2, 2, [255, 0, 0, 255]), 2, 2, null, "n");
  expect(String.fromCharCode(...gif.subarray(0, 6))).toBe("GIF89a");
  const decoded = decodeGif(gif);
  expect(decoded.width).toBe(2);
  expect(decoded.height).toBe(2);
  expect(rgba(decoded, 0, 0)).toEqual([255, 0, 0, 255]);
  expect(rgba(decoded, 1, 1)).toEqual([255, 0, 0, 255]);

  const mixed = new Uint8Array(4 * 4 * 4);
  for (let index = 0; index < 16; index += 1) {
    mixed[index * 4] = (index * 17) & 255;
    mixed[index * 4 + 1] = (index * 29) & 255;
    mixed[index * 4 + 2] = (index * 43) & 255;
    mixed[index * 4 + 3] = 255;
  }
  const round = decodeGif(encodeGif(mixed, 4, 4, null, "n"));
  expect([...round.data]).toEqual([...mixed]);

  const wide = new Uint8Array(90 * 40 * 4);
  for (let index = 0; index < 90 * 40; index += 1) {
    const value = (index * 13) & 255;
    wide[index * 4] = value;
    wide[index * 4 + 1] = (value * 3) & 255;
    wide[index * 4 + 2] = (value * 7) & 255;
    wide[index * 4 + 3] = 255;
  }
  const exact = decodeGif(encodeGif(wide, 90, 40, null, "n"));
  expect(exact.width).toBe(90);
  expect(exact.height).toBe(40);
  expect([...exact.data]).toEqual([...wide]);

  const many = new Uint8Array(90 * 40 * 4);
  for (let y = 0; y < 40; y += 1) {
    for (let x = 0; x < 90; x += 1) {
      const offset = (y * 90 + x) * 4;
      many[offset] = x;
      many[offset + 1] = y;
      many[offset + 2] = (x + y) & 255;
      many[offset + 3] = 255;
    }
  }
  const crowded = decodeGif(encodeGif(many, 90, 40, null, "n"));
  expect([...crowded.data]).toEqual([...reduceColors(many, 90, 40, 256, "n")]);

  const mono = decodeGif(encodeGif(solid(3, 1, [10, 10, 10, 255]), 3, 1, 2, "n"));
  expect(rgba(mono, 0, 0)).toEqual([0, 0, 0, 255]);

  const transcoded = transcodePng(encodePng(2, 2, solid(2, 2, [255, 0, 0, 255])), {
    format: "gif",
    quality: 75,
    colors: null,
    dither: "n",
  });
  expect(transcoded.format).toBe("gif");
  expect(rgba(decodeGif(transcoded.bytes), 0, 0)).toEqual([255, 0, 0, 255]);

  const probe = probeImage("gif");
  expect(probe.width).toBe(1);
  expect(probe.height).toBe(1);
  expect(String.fromCharCode(...probe.bytes.subarray(0, 6))).toBe("GIF89a");
  expect(probe.bytes).toBe(probeImage("gif").bytes);
  expect(rgba(decodeGif(probe.bytes), 0, 0)).toEqual([255, 0, 0, 255]);
  expect(colorCount(undefined)).toBeNull();
  expect(colorCount("3")).toBeNull();
  expect(colorCount("216")).toBe(216);
  expect(ditherMode(undefined)).toBe("n");
  expect(ditherMode("q")).toBe("n");
  expect(ditherMode("d")).toBe("d");
  expect(ditherMode("p")).toBe("p");
});

test("rounds luminance before the monochrome threshold", () => {
  const values = new Uint8Array([128, 128, 128, 255, 127, 128, 128, 255, 128, 127, 128, 255]);
  expect([...reduceColors(values, 3, 1, 2, "n")]).toEqual([
    255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255,
  ]);
});
