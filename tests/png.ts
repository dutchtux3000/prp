export { decodePng, type DecodedPng } from "../src/server/png";

export function rgba(
  image: { width: number; height: number; data: Uint8Array },
  x: number,
  y: number,
): [number, number, number, number] {
  const offset = (y * image.width + x) * 4;
  return [
    image.data[offset] ?? 0,
    image.data[offset + 1] ?? 0,
    image.data[offset + 2] ?? 0,
    image.data[offset + 3] ?? 0,
  ];
}
