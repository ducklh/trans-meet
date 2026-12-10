import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  configFile: false,
  build: {
    emptyOutDir: true,
    outDir: resolve(__dirname, "../src/main/resources/static/js"),
    rollupOptions: {
      input: resolve(__dirname, "../src/main/frontend/main.js"),
      output: {
        entryFileNames: "workspace.js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]"
      }
    }
  }
});
