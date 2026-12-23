/** 1×1 opaque PNG used for `TEST png`. */
const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export function testPng(): Uint8Array {
  return Buffer.from(PNG_1X1, "base64");
}
