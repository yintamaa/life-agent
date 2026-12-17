import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // Escape Chinese UI strings in bundles so they survive charset conversion.
  esbuild: { charset: "ascii" },
  server: {
    port: 5173,
    proxy: { "/api": { target: "http://127.0.0.1:7788", changeOrigin: true } },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
