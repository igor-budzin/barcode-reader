/**
 * zxing-wasm setup for Node: loads the bundled `.wasm` from node_modules
 * instead of the default CDN, and exposes a `ReadFn` for `decodeImage`.
 *
 * Used by the Telegram bot and the sample test script. The browser uses
 * its own setup in `decoder.worker.ts`.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import type { ReadFn } from "./decode";

let prepared = false;

/** Loads the zxing wasm binary once. Safe to call more than once. */
export function prepareZXingNode(): void {
  if (prepared) return;
  const require = createRequire(import.meta.url);
  const wasm = readFileSync(require.resolve("zxing-wasm/reader/zxing_reader.wasm"));
  prepareZXingModule({
    overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) },
  });
  prepared = true;
}

/** `ReadFn` backed by zxing-wasm. Call `prepareZXingNode()` first. */
export const readBarcodesNode: ReadFn = (img, options) => readBarcodes(img as ImageData, options);
