import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    port: 5173,
    proxy: {
      "/ws": {
        target: "http://localhost:8787",
        ws: true,
      },
      "/rooms": {
        target: "http://localhost:8787",
      },
      "/assets": {
        target: "http://localhost:8787",
      },
      "/healthz": {
        target: "http://localhost:8787",
      },
    },
  },
  build: {
    target: "es2022",
  },
  optimizeDeps: {
    exclude: ["@swarm/core"],
  },
});
