import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const environment = loadEnv(mode, process.cwd(), "VITE_");

  return {
    plugins: [react()],
    server: {
      // Bind to all interfaces so the sandbox preview host can reach the server.
      host: "0.0.0.0",
      port: 5173,
      strictPort: true,
      allowedHosts: true as const,
      proxy: {
        "/api": {
          target: environment.VITE_API_PROXY_TARGET || "http://127.0.0.1:8000",
          changeOrigin: true,
        },
      },
    },
  };
});
