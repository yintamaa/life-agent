import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const hub = "http://127.0.0.1:7788";

export default defineConfig({
  plugins: [react()],
  // Escape Chinese UI strings in bundles so they survive charset conversion.
  esbuild: { charset: "ascii" },
  server: {
    port: 5173,
    proxy: {
      // Preserve the browser's Host for the Hub's local-only checks.
      "/pairing": { target: hub },
      "/api/device/info": { target: hub },
      "/api/pairing": { target: hub },
      "/api/this-node": { target: hub },
      "/api/nodes": { target: hub },
      "/api/assistant": { target: hub },
      "/api": { target: hub, changeOrigin: true },
    },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
