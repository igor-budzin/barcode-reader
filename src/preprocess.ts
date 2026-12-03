/**
 * Pure pixel operations on RGBA image buffers. No DOM dependencies, so the
 * same code runs in the browser worker and in the Node sample test.
 */

export interface Img {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export function createImg(width: number, height: number): Img {
  return { data: new Uint8ClampedArray(width * height * 4), width, height };
}

/** Luminance (BT.601) per pixel. */
export function luminance(img: Img): Uint8Array {
  const { data, width, height } = img;
  const out = new Uint8Array(width * height);
  for (let i = 0, p = 0; p < out.length; i += 4, p++) {
    out[p] = (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
  }
  return out;
}

function fromGray(gray: Uint8Array | Uint8ClampedArray, width: number, height: number): Img {
  const img = createImg(width, height);
  const d = img.data;
  for (let p = 0, i = 0; p < gray.length; p++, i += 4) {
    const v = gray[p];
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  return img;
}

/**
 * Grayscale + auto-levels: maps the [lowPct, highPct] luminance percentiles
 * to [0, 255]. Helps with dim photos and washed-out glare.
 */
export function enhanceContrast(img: Img, lowPct = 1, highPct = 99): Img {
  const gray = luminance(img);
  const hist = new Uint32Array(256);
  for (const v of gray) hist[v]++;
  const total = gray.length;
  const lowCount = (total * lowPct) / 100;
  const highCount = (total * highPct) / 100;
  let lo = 0;
  let hi = 255;
  for (let acc = 0, v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= lowCount) {
      lo = v;
      break;
    }
  }
  for (let acc = 0, v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= highCount) {
      hi = v;
      break;
    }
  }
  const range = Math.max(1, hi - lo);
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = ((v - lo) * 255) / range;
  const out = new Uint8ClampedArray(gray.length);
  for (let p = 0; p < gray.length; p++) out[p] = lut[gray[p]];
  return fromGray(out, img.width, img.height);
}

/** Unsharp mask on luminance using a 3x3 box blur. */
export function sharpen(img: Img, amount = 1): Img {
  const { width: w, height: h } = img;
  const gray = luminance(img);
  const out = new Uint8ClampedArray(gray.length);
  for (let y = 0; y < h; y++) {
    const y0 = y > 0 ? y - 1 : y;
    const y1 = y < h - 1 ? y + 1 : y;
    for (let x = 0; x < w; x++) {
      const x0 = x > 0 ? x - 1 : x;
      const x1 = x < w - 1 ? x + 1 : x;
      const sum =
        gray[y0 * w + x0] + gray[y0 * w + x] + gray[y0 * w + x1] +
        gray[y * w + x0] + gray[y * w + x] + gray[y * w + x1] +
        gray[y1 * w + x0] + gray[y1 * w + x] + gray[y1 * w + x1];
      const v = gray[y * w + x];
      out[y * w + x] = v + amount * (v - sum / 9);
    }
  }
  return fromGray(out, w, h);
}

/** Bilinear resize by a uniform scale factor. */
export function resize(img: Img, scale: number): Img {
  const { width: sw, height: sh, data: src } = img;
  const dw = Math.max(1, Math.round(sw * scale));
  const dh = Math.max(1, Math.round(sh * scale));
  const out = createImg(dw, dh);
  const dst = out.data;
  const rx = sw / dw;
  const ry = sh / dh;
  for (let y = 0; y < dh; y++) {
    const fy = Math.max(0, (y + 0.5) * ry - 0.5);
    const y0 = Math.min(sh - 1, Math.floor(fy));
    const y1 = Math.min(sh - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < dw; x++) {
      const fx = Math.max(0, (x + 0.5) * rx - 0.5);
      const x0 = Math.min(sw - 1, Math.floor(fx));
      const x1 = Math.min(sw - 1, x0 + 1);
      const wx = fx - x0;
      const i00 = (y0 * sw + x0) * 4;
      const i01 = (y0 * sw + x1) * 4;
      const i10 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      const o = (y * dw + x) * 4;
      for (let c = 0; c < 4; c++) {
        const top = src[i00 + c] + (src[i01 + c] - src[i00 + c]) * wx;
        const bot = src[i10 + c] + (src[i11 + c] - src[i10 + c]) * wx;
        dst[o + c] = top + (bot - top) * wy;
      }
    }
  }
  return out;
}

export function crop(img: Img, x: number, y: number, w: number, h: number): Img {
  const out = createImg(w, h);
  for (let row = 0; row < h; row++) {
    const start = ((y + row) * img.width + x) * 4;
    out.data.set(img.data.subarray(start, start + w * 4), row * w * 4);
  }
  return out;
}
