import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 3000,
    proxy: {
      "/api": {
        target: "http://localhost:4000",
        ws: true
      }
    }
  },
  build: {
    outDir: "dist",
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/@livekit/components-react")) {
            return "livekit-components";
          }
          if (id.includes("node_modules/livekit-client")) {
            return "livekit-client";
          }
          if (id.includes("node_modules/@livekit")) {
            return "livekit";
          }
          if (id.includes("node_modules/react") || id.includes("node_modules/react-dom")) {
            return "react";
          }
        }
      }
    }
  }
});
