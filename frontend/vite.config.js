import path from "node:path";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  // En desarrollo, /api se redirige al backend FastAPI.
  const target = env.VITE_DEV_API_PROXY || "http://localhost:8001";
  return {
    plugins: [react(), tailwindcss()],
    resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
    server: {
      host: "0.0.0.0",
      port: 3000,
      proxy: { "/api": { target, changeOrigin: true } },
    },
    preview: { host: "0.0.0.0", port: 3000, proxy: { "/api": { target, changeOrigin: true } } },
    build: { outDir: "build", sourcemap: false, chunkSizeWarningLimit: 800 },
  };
});
