declare module "gifenc" {
  export type RGB = [number, number, number];

  export interface GifFrameOptions {
    palette?: RGB[];
    repeat?: number;
    delay?: number;
    colorDepth?: number;
    transparent?: boolean;
    transparentIndex?: number;
    dispose?: number;
  }

  export interface GifEncoder {
    writeFrame(index: Uint8Array, width: number, height: number, opts?: GifFrameOptions): void;
    finish(): void;
    bytes(): Uint8Array;
  }

  export function GIFEncoder(): GifEncoder;
}
