/// <reference lib="webworker" />
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import wasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url";
import { decodeImage, type DecodeOutput, type PassReport } from "./decode";
import type { Img } from "./preprocess";

// Serve the .wasm file from our own origin instead of the default CDN.
prepareZXingModule({
  overrides: {
    locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasmUrl : prefix + path),
  },
});

export interface DecodeRequest {
  id: number;
  bitmap: ImageBitmap;
  deep: boolean;
}

export type DecodeResponse =
  | { id: number; type: "pass"; report: PassReport }
  | ({ id: number; type: "done"; width: number; height: number } & DecodeOutput)
  | { id: number; type: "error"; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (msg: DecodeResponse) => scope.postMessage(msg);

scope.onmessage = async (event: MessageEvent<DecodeRequest>) => {
  const { id, bitmap, deep } = event.data;
  try {
    const img = toImg(bitmap);
    const output = await decodeImage(img, (i, options) => readBarcodes(i as ImageData, options), {
      deep,
      onPass: (report) => post({ id, type: "pass", report }),
    });
    post({ id, type: "done", width: img.width, height: img.height, ...output });
  } catch (err) {
    post({ id, type: "error", message: err instanceof Error ? err.message : String(err) });
  } finally {
    bitmap.close();
  }
};

function toImg(bitmap: ImageBitmap): Img {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("OffscreenCanvas 2D context is not available");
  ctx.drawImage(bitmap, 0, 0);
  const { data, width, height } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  return { data, width, height };
}
