/**
 * Turns downloaded image bytes into the RGBA `Img` the decoder works on.
 *
 * Uses sharp (libvips): fast native JPEG/PNG/WebP/TIFF/GIF decoding, and
 * `rotate()` applies the EXIF orientation of phone photos, like the browser
 * does for the web UI.
 */
import sharp, { type OutputInfo } from "sharp";
import type { Img } from "../src/preprocess";

/** The bytes are not an image sharp can decode. */
export class UnsupportedImageError extends Error {
  readonly _tag = "UnsupportedImageError";
  constructor(options?: ErrorOptions) {
    super("Unsupported or corrupt image", options);
    this.name = "UnsupportedImageError";
  }
}

/**
 * Longest side kept at full resolution. Covers 12 MP phone photos
 * (4032×3024) untouched, which matters because the scanline pass samples
 * the original pixels. Larger images (48 MP modes, scans) are scaled down
 * so RGBA buffers stay well under the service's memory.
 */
export const MAX_IMAGE_SIDE = 4096;

/** Rejects decompression bombs before decoding. */
const MAX_INPUT_PIXELS = 100_000_000;

export async function toImg(bytes: Uint8Array): Promise<Img> {
  let output: { data: Buffer; info: OutputInfo };
  try {
    output = await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize({ width: MAX_IMAGE_SIDE, height: MAX_IMAGE_SIDE, fit: "inside", withoutEnlargement: true })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
  } catch (cause) {
    throw new UnsupportedImageError({ cause });
  }
  const { data, info } = output;
  if (info.channels !== 4) throw new UnsupportedImageError();
  return {
    data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength),
    width: info.width,
    height: info.height,
  };
}
