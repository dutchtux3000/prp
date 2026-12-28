/** 1×1 opaque PNG used by the codec probe helper. The `TEST` command renders `/tests/article` instead. */
const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export function testPng(): Uint8Array {
  return Buffer.from(PNG_1X1, "base64");
}
