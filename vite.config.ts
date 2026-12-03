import { defineConfig } from "vite";

export default defineConfig({
  // Relative asset paths, so the build can be hosted under any sub-path.
  base: "./",
  worker: { format: "es" },
  // zxing-wasm locates its .wasm file itself; pre-bundling breaks that.
  optimizeDeps: { exclude: ["zxing-wasm"] },
  build: { target: "es2022" },
});
