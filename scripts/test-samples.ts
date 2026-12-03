/**
 * Decodes every image in imgs/ (or the paths given as arguments) with the
 * same multi-pass logic the browser uses, and prints the results.
 *
 *   npm run test:samples [-- path/to/image.jpg ...]
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import jpeg from "jpeg-js";
import { decodeImage } from "../src/decode";
import type { Img } from "../src/preprocess";
import { prepareZXingNode, readBarcodesNode } from "../src/zxing-node";

prepareZXingNode();

const imgDir = resolve(import.meta.dirname, "..", "imgs");
const args = process.argv.slice(2);
const files = args.length
  ? args.map((a) => resolve(a))
  : readdirSync(imgDir)
      .filter((f) => /\.jpe?g$/i.test(f))
      .map((f) => join(imgDir, f));

const deep = !process.env.QUICK;

for (const file of files) {
  const raw = jpeg.decode(readFileSync(file), { useTArray: true, formatAsRGBA: true });
  const img: Img = {
    data: new Uint8ClampedArray(raw.data.buffer, raw.data.byteOffset, raw.data.byteLength),
    width: raw.width,
    height: raw.height,
  };
  const start = performance.now();
  const { results, passes } = await decodeImage(img, readBarcodesNode, { deep });
  const ms = Math.round(performance.now() - start);
  console.log(`\n${file}  (${img.width}x${img.height}, ${ms} ms)`);
  console.log("  passes: " + passes.map((p) => `${p.name}+${p.found} ${p.ms}ms`).join(", "));
  if (!results.length) console.log("  NOTHING FOUND");
  for (const r of results) console.log(`  [${r.format}] ${r.text}   (via ${r.pass})`);
}
