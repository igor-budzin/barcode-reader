/**
 * Multi-pass barcode decoding. Environment-agnostic: the caller injects the
 * zxing `readBarcodes` function, so this runs in the browser worker and in Node.
 */
import type { ReaderOptions, ReadResult } from "zxing-wasm/reader";
import { crop, enhanceContrast, resize, sharpen, type Img } from "./preprocess";
import { scanlinePass } from "./scanline";

export type ReadFn = (img: Img, options: ReaderOptions) => Promise<ReadResult[]>;

export interface Point {
  x: number;
  y: number;
}

export interface Found {
  format: string;
  text: string;
  /** Corners in the original image's pixel coordinates. */
  corners: [Point, Point, Point, Point];
  /** Name of the pass that first found it. */
  pass: string;
}

export interface PassReport {
  name: string;
  found: number;
  ms: number;
}

export interface DecodeOutput {
  results: Found[];
  passes: PassReport[];
}

export interface DecodeSettings {
  /** Run every pass and merge, instead of stopping at the first pass with hits. */
  deep: boolean;
  onPass?: (report: PassReport) => void;
}

/** Maps a point in a transformed image back to original coordinates. */
interface Transform {
  scale: number;
  offsetX: number;
  offsetY: number;
}

interface Pass {
  name: string;
  run: () => Promise<Found[]>;
}

const MAX_SIDE = 2000;

const BASE_OPTIONS: ReaderOptions = {
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  maxNumberOfSymbols: 16,
};

/** Upscaled images must not be downscaled back by zxing. */
const UPSCALED_OPTIONS: ReaderOptions = { ...BASE_OPTIONS, tryDownscale: false };

export async function decodeImage(
  original: Img,
  read: ReadFn,
  settings: DecodeSettings,
): Promise<DecodeOutput> {
  const longest = Math.max(original.width, original.height);
  const baseScale = longest > MAX_SIDE ? MAX_SIDE / longest : 1;
  const base = baseScale === 1 ? original : resize(original, baseScale);
  const baseT: Transform = { scale: baseScale, offsetX: 0, offsetY: 0 };

  // Built lazily: the later passes cost CPU and are skipped when an
  // earlier pass already succeeded in quick mode.
  let enhancedCache: Img | undefined;
  const enhanced = () => (enhancedCache ??= sharpen(enhanceContrast(base), 1));

  const runOn = async (img: Img, t: Transform, opts: ReaderOptions, pass: string) =>
    toFound(await read(img, opts), t, pass);

  const upscaleFactor = (img: Img) => {
    const side = Math.max(img.width, img.height);
    return Math.min(3, MAX_SIDE / side);
  };

  const passes: Pass[] = [
    { name: "default", run: () => runOn(base, baseT, BASE_OPTIONS, "default") },
    {
      name: "global-histogram",
      run: () => runOn(base, baseT, { ...BASE_OPTIONS, binarizer: "GlobalHistogram" }, "global-histogram"),
    },
    {
      name: "fixed-threshold",
      run: () => runOn(base, baseT, { ...BASE_OPTIONS, binarizer: "FixedThreshold" }, "fixed-threshold"),
    },
    { name: "enhanced", run: () => runOn(enhanced(), baseT, BASE_OPTIONS, "enhanced") },
    { name: "scanline", run: () => scanlinePass(base, baseScale, original, read) },
    {
      name: "upscaled",
      run: async () => {
        const f = upscaleFactor(base);
        if (f < 1.25) return [];
        const img = resize(enhanced(), f);
        const t: Transform = { scale: baseScale * f, offsetX: 0, offsetY: 0 };
        const out: Found[] = [];
        for (const binarizer of ["LocalAverage", "GlobalHistogram"] as const) {
          out.push(...(await runOn(img, t, { ...UPSCALED_OPTIONS, binarizer, tryDenoise: true }, "upscaled")));
        }
        return out;
      },
    },
    {
      name: "tiles",
      run: async () => {
        const src = enhanced();
        const out: Found[] = [];
        for (const tile of tiles(src.width, src.height, 2, 0.25)) {
          const piece = crop(src, tile.x, tile.y, tile.w, tile.h);
          const f = upscaleFactor(piece);
          const img = f >= 1.25 ? resize(piece, f) : piece;
          const scale = f >= 1.25 ? f : 1;
          const t: Transform = {
            scale: baseScale * scale,
            offsetX: tile.x / baseScale,
            offsetY: tile.y / baseScale,
          };
          for (const binarizer of ["LocalAverage", "GlobalHistogram"] as const) {
            out.push(...(await runOn(img, t, { ...UPSCALED_OPTIONS, binarizer }, "tiles")));
          }
        }
        return out;
      },
    },
  ];

  const merged = new Map<string, Found>();
  const reports: PassReport[] = [];
  for (const pass of passes) {
    const start = performance.now();
    const found = await pass.run();
    let added = 0;
    for (const f of found) {
      const key = `${f.format}\u0000${f.text}`;
      if (!merged.has(key)) {
        merged.set(key, f);
        added++;
      }
    }
    const report = { name: pass.name, found: added, ms: Math.round(performance.now() - start) };
    reports.push(report);
    settings.onPass?.(report);
    if (!settings.deep && merged.size > 0) break;
  }

  return { results: [...merged.values()], passes: reports };
}

function toFound(results: ReadResult[], t: Transform, pass: string): Found[] {
  const map = (p: Point): Point => ({
    x: p.x / t.scale + t.offsetX,
    y: p.y / t.scale + t.offsetY,
  });
  return results
    .filter((r) => r.isValid && r.text.length > 0)
    .map((r) => ({
      format: r.format,
      text: r.text,
      corners: [
        map(r.position.topLeft),
        map(r.position.topRight),
        map(r.position.bottomRight),
        map(r.position.bottomLeft),
      ],
      pass,
    }));
}

/** n x n grid of overlapping tiles covering the image. */
function tiles(width: number, height: number, n: number, overlap: number) {
  const tw = Math.min(width, Math.ceil((width / n) * (1 + overlap)));
  const th = Math.min(height, Math.ceil((height / n) * (1 + overlap)));
  const out: { x: number; y: number; w: number; h: number }[] = [];
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const x = n === 1 ? 0 : Math.round(((width - tw) * col) / (n - 1));
      const y = n === 1 ? 0 : Math.round(((height - th) * row) / (n - 1));
      out.push({ x, y, w: tw, h: th });
    }
  }
  return out;
}
