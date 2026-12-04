import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Build straight into the FastAPI package so one service serves UI + API (same origin, no CORS,
// no API keys in the bundle). In dev, Vite proxies API calls to uvicorn on :8000.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { outDir: "../app/static", emptyOutDir: true },
  server: {
    proxy: {
      "/api": "http://localhost:8000",
      "/healthz": "http://localhost:8000",
    },
  },
});
