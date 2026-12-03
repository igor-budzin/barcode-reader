/**
 * "Scanline" pass for small or blurry 1D barcodes that zxing cannot read
 * from the photo directly.
 *
 *  1. Locate 1D barcode regions: areas with strong gradients that all point
 *     the same way (high structure-tensor coherence), grouped into oriented
 *     rectangles.
 *  2. For each region, sample a luminance profile across the bars from the
 *     full-resolution image, averaging along the bars. Averaging removes
 *     noise and JPEG artifacts that defeat per-row decoding.
 *  3. Sharpen + locally threshold the profile, render it as a clean synthetic
 *     barcode image and let zxing decode that.
 */
import type { ReaderOptions } from "zxing-wasm/reader";
import { createImg, luminance, type Img } from "./preprocess";
import type { Found, Point, ReadFn } from "./decode";

const CELL = 8;
const LINEAR_OPTIONS: ReaderOptions = {
  formats: ["AllLinear"],
  tryHarder: true,
  tryRotate: false,
  tryInvert: true,
  tryDownscale: false,
  maxNumberOfSymbols: 1,
};
/** Formats without a mandatory checksum: need two agreeing reads. */
const WEAK_FORMATS = new Set(["Code39", "Code39Std", "Code39Ext", "Codabar", "ITF", "ITF14"]);

export interface Region {
  /** Unit vector across the bars (reading direction). */
  u: Point;
  /** Unit vector along the bars. */
  v: Point;
  /** Center and half-extents in original-image pixels. */
  cx: number;
  cy: number;
  halfU: number;
  halfV: number;
}

/**
 * @param work   Image used to locate regions (may be downscaled).
 * @param scale  work pixels per original pixel.
 * @param original  Full-resolution image used for sampling.
 */
export async function scanlinePass(
  work: Img,
  scale: number,
  original: Img,
  read: ReadFn,
): Promise<Found[]> {
  const regions = locateRegions(work).map((r) => toOriginal(r, scale));
  if (!regions.length) return [];
  const gray = luminance(original);
  const out: Found[] = [];
  for (const region of regions) {
    const found = await decodeRegion(region, gray, original.width, original.height, read);
    if (found) out.push(found);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. Localization
// ---------------------------------------------------------------------------

export function locateRegions(img: Img): Region[] {
  const { width: w, height: h } = img;
  const g = luminance(img);
  const cw = Math.floor(w / CELL);
  const ch = Math.floor(h / CELL);
  if (cw < 3 || ch < 3) return [];

  // Structure tensor summed per cell.
  const sxx = new Float64Array(cw * ch);
  const syy = new Float64Array(cw * ch);
  const sxy = new Float64Array(cw * ch);
  for (let y = 1; y < ch * CELL - 1 && y < h - 1; y++) {
    const cy = Math.floor(y / CELL) * cw;
    for (let x = 1; x < cw * CELL - 1 && x < w - 1; x++) {
      const i = y * w + x;
      const gx =
        g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1];
      const gy =
        g[i + w - 1] + 2 * g[i + w] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - w] - g[i - w + 1];
      const c = cy + Math.floor(x / CELL);
      sxx[c] += gx * gx;
      syy[c] += gy * gy;
      sxy[c] += gx * gy;
    }
  }

  // 3x3 cell smoothing, then energy / coherence / orientation per cell.
  const energy = new Float64Array(cw * ch);
  const coherence = new Float64Array(cw * ch);
  const angle = new Float64Array(cw * ch); // gradient direction, [0, PI)
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      let a = 0, b = 0, c = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = cy + dy;
        if (yy < 0 || yy >= ch) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = cx + dx;
          if (xx < 0 || xx >= cw) continue;
          const k = yy * cw + xx;
          a += sxx[k];
          b += syy[k];
          c += sxy[k];
          n++;
        }
      }
      const k = cy * cw + cx;
      const tr = a + b;
      energy[k] = tr / (n * CELL * CELL);
      coherence[k] = tr > 0 ? Math.sqrt((a - b) * (a - b) + 4 * c * c) / tr : 0;
      let th = 0.5 * Math.atan2(2 * c, a - b);
      if (th < 0) th += Math.PI;
      angle[k] = th;
    }
  }

  const sorted = Float64Array.from(energy).sort();
  const p99 = sorted[Math.floor(sorted.length * 0.99)];
  const minEnergy = Math.max(400, 0.08 * p99);
  const isCandidate = (k: number) => energy[k] >= minEnergy && coherence[k] >= 0.75;

  // Connected components of candidate cells with similar orientation.
  const visited = new Uint8Array(cw * ch);
  const regions: Region[] = [];
  const maxAngleDiff = (12 * Math.PI) / 180;
  for (let start = 0; start < cw * ch; start++) {
    if (visited[start] || !isCandidate(start)) continue;
    const cells: number[] = [];
    const stack = [start];
    visited[start] = 1;
    while (stack.length) {
      const k = stack.pop()!;
      cells.push(k);
      const cx = k % cw;
      const cy = (k - cx) / cw;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
        const nk = ny * cw + nx;
        if (visited[nk] || !isCandidate(nk)) continue;
        if (angleDiff(angle[k], angle[nk]) > maxAngleDiff) continue;
        visited[nk] = 1;
        stack.push(nk);
      }
    }
    const region = componentToRegion(cells, cw, energy, angle);
    if (region) regions.push(region);
  }
  return regions
    .sort((a, b) => b.halfU * b.halfV - a.halfU * a.halfV)
    .slice(0, 12);
}

function angleDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % Math.PI;
  return Math.min(d, Math.PI - d);
}

function componentToRegion(
  cells: number[],
  cw: number,
  energy: Float64Array,
  angle: Float64Array,
): Region | null {
  if (cells.length < 4) return null;
  // Energy-weighted mean of doubled angles.
  let sc = 0, ss = 0;
  for (const k of cells) {
    sc += energy[k] * Math.cos(2 * angle[k]);
    ss += energy[k] * Math.sin(2 * angle[k]);
  }
  const theta = 0.5 * Math.atan2(ss, sc);
  const u = { x: Math.cos(theta), y: Math.sin(theta) };
  const v = { x: -u.y, y: u.x };
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const k of cells) {
    const x = ((k % cw) + 0.5) * CELL;
    const y = (Math.floor(k / cw) + 0.5) * CELL;
    const pu = x * u.x + y * u.y;
    const pv = x * v.x + y * v.y;
    minU = Math.min(minU, pu); maxU = Math.max(maxU, pu);
    minV = Math.min(minV, pv); maxV = Math.max(maxV, pv);
  }
  minU -= CELL / 2; maxU += CELL / 2; minV -= CELL / 2; maxV += CELL / 2;
  const lenU = maxU - minU;
  const lenV = maxV - minV;
  if (lenU < 40 || lenV < 6) return null;
  const mu = (minU + maxU) / 2;
  const mv = (minV + maxV) / 2;
  return {
    u, v,
    cx: mu * u.x + mv * v.x,
    cy: mu * u.y + mv * v.y,
    halfU: lenU / 2,
    halfV: lenV / 2,
  };
}

function toOriginal(r: Region, scale: number): Region {
  return { ...r, cx: r.cx / scale, cy: r.cy / scale, halfU: r.halfU / scale, halfV: r.halfV / scale };
}

// ---------------------------------------------------------------------------
// 2. Profile sampling
// ---------------------------------------------------------------------------

function bilinear(gray: Uint8Array, w: number, h: number, x: number, y: number): number {
  if (x < 0) x = 0; else if (x > w - 1) x = w - 1;
  if (y < 0) y = 0; else if (y > h - 1) y = h - 1;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  const fx = x - x0, fy = y - y0;
  const a = gray[y0 * w + x0] + (gray[y0 * w + x1] - gray[y0 * w + x0]) * fx;
  const b = gray[y1 * w + x0] + (gray[y1 * w + x1] - gray[y1 * w + x0]) * fx;
  return a + (b - a) * fy;
}

/** Average luminance along v for each step along u, over the band [v0, v1]. */
function sampleProfile(
  gray: Uint8Array, w: number, h: number,
  r: Region, theta: number, u0: number, u1: number, v0: number, v1: number,
): Float32Array {
  const u = { x: Math.cos(theta), y: Math.sin(theta) };
  const v = { x: -u.y, y: u.x };
  const n = Math.max(1, Math.round(u1 - u0));
  const p = new Float32Array(n);
  const vSteps = Math.max(1, Math.round(v1 - v0));
  for (let i = 0; i < n; i++) {
    const pu = u0 + i;
    let s = 0;
    for (let j = 0; j <= vSteps; j++) {
      const pv = v0 + ((v1 - v0) * j) / vSteps;
      s += bilinear(gray, w, h, r.cx + u.x * pu + v.x * pv, r.cy + u.y * pu + v.y * pv);
    }
    p[i] = s / (vSteps + 1);
  }
  return p;
}

/** Sum of squared first differences: highest when bars are sampled exactly parallel. */
function sharpness(p: Float32Array): number {
  let s = 0;
  for (let i = 1; i < p.length; i++) s += (p[i] - p[i - 1]) ** 2;
  return s;
}

// ---------------------------------------------------------------------------
// 3. Clean-up and synthetic rendering
// ---------------------------------------------------------------------------

function sharpen1d(p: Float32Array, k: number, r: number): Float32Array {
  if (k === 0) return p;
  const o = new Float32Array(p.length);
  for (let i = 0; i < p.length; i++) {
    let s = 0, c = 0;
    for (let j = Math.max(0, i - r); j <= Math.min(p.length - 1, i + r); j++) { s += p[j]; c++; }
    o[i] = p[i] + k * (p[i] - s / c);
  }
  return o;
}

/**
 * Upsample the profile by `scale`, threshold against a local mean (window
 * half-width `win` profile pixels) and render a white-padded barcode image.
 * Areas with little local contrast become white (quiet zone).
 */
function renderProfile(p: Float32Array, scale: number, win: number): Img {
  const n = p.length * scale;
  const vals = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const f = i / scale;
    const a = Math.floor(f);
    const b = Math.min(p.length - 1, a + 1);
    vals[i] = p[a] + (p[b] - p[a]) * (f - a);
  }
  const sorted = Float32Array.from(p).sort();
  const range = sorted[Math.floor(sorted.length * 0.95)] - sorted[Math.floor(sorted.length * 0.05)];
  const minContrast = range * 0.2;

  // Prefix sums for the local mean; local min/max via naive scan over the window.
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + vals[i];
  const half = Math.max(2, Math.round(win * scale));
  const bits = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - half);
    const b = Math.min(n, i + half + 1);
    const mean = (prefix[b] - prefix[a]) / (b - a);
    let lo = Infinity, hi = -Infinity;
    for (let j = a; j < b; j += scale) { if (vals[j] < lo) lo = vals[j]; if (vals[j] > hi) hi = vals[j]; }
    bits[i] = hi - lo >= minContrast && vals[i] < mean ? 1 : 0;
  }

  const pad = 20 * scale;
  const width = n + pad * 2;
  const height = 24;
  const img = createImg(width, height);
  const row = new Uint8ClampedArray(width * 4);
  for (let x = 0; x < width; x++) {
    const i = x - pad;
    const v = i >= 0 && i < n && bits[i] ? 0 : 255;
    row[x * 4] = row[x * 4 + 1] = row[x * 4 + 2] = v;
    row[x * 4 + 3] = 255;
  }
  for (let y = 0; y < height; y++) img.data.set(row, y * width * 4);
  return img;
}

// ---------------------------------------------------------------------------
// Region decoding
// ---------------------------------------------------------------------------

async function decodeRegion(
  r: Region, gray: Uint8Array, w: number, h: number, read: ReadFn,
): Promise<Found | null> {
  const baseTheta = Math.atan2(r.u.y, r.u.x);
  const margin = Math.max(12, r.halfU * 0.12);
  const u0 = -r.halfU - margin;
  const u1 = r.halfU + margin;
  const len = u1 - u0;
  // Keep synthetic images around 3000-6000 px wide.
  const scale = Math.max(1, Math.min(4, Math.round(4000 / len)));

  // Bands along the bars: full height, the middle, and each half. Partial
  // bands help when the region merged with neighbours or bars are damaged.
  const hv = r.halfV;
  const bands: [number, number][] = [
    [-hv, hv], [-hv * 0.5, hv * 0.5], [-hv, 0], [0, hv],
  ];
  const votes = new Map<string, { format: string; text: string; count: number }>();

  for (const [v0, v1] of bands) {
    if (v1 - v0 < 2) continue;
    // Pick the two sharpest angles within ±4°.
    const candidates: { theta: number; s: number; p: Float32Array }[] = [];
    for (let d = -4; d <= 4; d += 0.5) {
      const theta = baseTheta + (d * Math.PI) / 180;
      const p = sampleProfile(gray, w, h, r, theta, u0, u1, v0, v1);
      candidates.push({ theta, s: sharpness(p), p });
    }
    candidates.sort((a, b) => b.s - a.s);
    for (const { p } of candidates.slice(0, 2)) {
      for (const [k, rad] of [[1, 1], [2, 2], [0, 1]] as const) {
        const sp = sharpen1d(p, k, rad);
        for (const win of [len / 30, len / 60]) {
          const img = renderProfile(sp, scale, Math.max(3, win));
          const res = (await read(img, LINEAR_OPTIONS)).filter((x) => x.isValid && x.text);
          if (!res.length) continue;
          const { format, text } = res[0];
          const key = `${format}\u0000${text}`;
          const vote = votes.get(key) ?? { format, text, count: 0 };
          vote.count++;
          votes.set(key, vote);
          if (!WEAK_FORMATS.has(format) || vote.count >= 2) return toFoundRegion(r, format, text);
        }
      }
    }
  }
  return null;
}

function toFoundRegion(r: Region, format: string, text: string): Found {
  const corner = (su: number, sv: number): Point => ({
    x: r.cx + r.u.x * su * r.halfU + r.v.x * sv * r.halfV,
    y: r.cy + r.u.y * su * r.halfU + r.v.y * sv * r.halfV,
  });
  return {
    format,
    text,
    corners: [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)],
    pass: "scanline",
  };
}
