export type ColorCount = 2 | 16 | 216 | 256;
export type Dither = "n" | "d" | "p";

const BAYER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

const LEVELS: Record<
  Exclude<ColorCount, 2>,
  { r: number[]; g: number[]; b: number[]; rs: number; gs: number; bs: number }
> = {
  16: { r: [0, 85, 170, 255], g: [0, 255], b: [0, 255], rs: 85, gs: 255, bs: 255 },
  216: {
    r: [0, 51, 102, 153, 204, 255],
    g: [0, 51, 102, 153, 204, 255],
    b: [0, 51, 102, 153, 204, 255],
    rs: 51,
    gs: 51,
    bs: 51,
  },
  256: {
    r: [0, 36, 73, 109, 146, 182, 219, 255],
    g: [0, 36, 73, 109, 146, 182, 219, 255],
    b: [0, 85, 170, 255],
    rs: 255 / 7,
    gs: 255 / 7,
    bs: 85,
  },
};

function clamp(value: number): number {
  if (value < 0) return 0;
  if (value > 255) return 255;
  return value;
}

function nearest(levels: number[], value: number): number {
  let best = levels[0] ?? 0;
  let distance = Math.abs(value - best);
  for (const level of levels) {
    const next = Math.abs(value - level);
    if (next < distance) {
      best = level;
      distance = next;
    }
  }
  return best;
}

function quantize(
  red: number,
  green: number,
  blue: number,
  colors: ColorCount,
  bias = 0,
  biasG = 0,
  biasB = 0,
): [number, number, number] {
  if (colors === 2) {
    const luma = (299 * red + 587 * green + 114 * blue) / 1000 + bias;
    const value = Math.round(luma) < 128 ? 0 : 255;
    return [value, value, value];
  }
  const palette = LEVELS[colors];
  return [nearest(palette.r, red + bias), nearest(palette.g, green + biasG), nearest(palette.b, blue + biasB)];
}

function write(out: Uint8Array, rgba: Uint8Array, index: number, red: number, green: number, blue: number): void {
  const offset = index * 4;
  out[offset] = red;
  out[offset + 1] = green;
  out[offset + 2] = blue;
  out[offset + 3] = rgba[offset + 3] ?? 255;
}

/** Return a new RGBA buffer limited to the fixed palette. */
export function reduceColors(
  rgba: Uint8Array,
  width: number,
  height: number,
  colors: ColorCount,
  dither: Dither,
): Uint8Array {
  const out = new Uint8Array(rgba.length);
  if (dither === "d") return floyd(rgba, out, width, height, colors);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const offset = index * 4;
      let biasR = 0;
      let biasG = 0;
      let biasB = 0;
      if (dither === "p") {
        const spread = (BAYER[y & 3]?.[x & 3] ?? 0) / 16 - 0.5;
        if (colors === 2) biasR = spread * 255;
        else {
          const palette = LEVELS[colors];
          biasR = spread * palette.rs;
          biasG = spread * palette.gs;
          biasB = spread * palette.bs;
        }
      }
      const [red, green, blue] = quantize(
        clamp((rgba[offset] ?? 0) + (colors === 2 ? 0 : biasR)),
        clamp((rgba[offset + 1] ?? 0) + biasG),
        clamp((rgba[offset + 2] ?? 0) + biasB),
        colors,
        colors === 2 ? biasR : 0,
      );
      write(out, rgba, index, red, green, blue);
    }
  }
  return out;
}

function floyd(rgba: Uint8Array, out: Uint8Array, width: number, height: number, colors: ColorCount): Uint8Array {
  const samples = new Float64Array(width * height * 3);
  for (let index = 0; index < width * height; index += 1) {
    samples[index * 3] = rgba[index * 4] ?? 0;
    samples[index * 3 + 1] = rgba[index * 4 + 1] ?? 0;
    samples[index * 3 + 2] = rgba[index * 4 + 2] ?? 0;
  }
  const spread = (x: number, y: number, red: number, green: number, blue: number, weight: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const offset = (y * width + x) * 3;
    samples[offset] = (samples[offset] ?? 0) + red * weight;
    samples[offset + 1] = (samples[offset + 1] ?? 0) + green * weight;
    samples[offset + 2] = (samples[offset + 2] ?? 0) + blue * weight;
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const offset = index * 3;
      const red = samples[offset] ?? 0;
      const green = samples[offset + 1] ?? 0;
      const blue = samples[offset + 2] ?? 0;
      const [nextR, nextG, nextB] = quantize(clamp(red), clamp(green), clamp(blue), colors);
      write(out, rgba, index, nextR, nextG, nextB);
      spread(x + 1, y, red - nextR, green - nextG, blue - nextB, 7 / 16);
      spread(x - 1, y + 1, red - nextR, green - nextG, blue - nextB, 3 / 16);
      spread(x, y + 1, red - nextR, green - nextG, blue - nextB, 5 / 16);
      spread(x + 1, y + 1, red - nextR, green - nextG, blue - nextB, 1 / 16);
    }
  }
  return out;
}
