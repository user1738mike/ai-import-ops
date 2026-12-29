import { fileURLToPath, URL } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const environment = loadEnv(mode, process.cwd(), "VITE_");
  // A fresh id per dev-server start (and per production build). The client puts
  // it on <html data-build> and logs it, so "is this tab running the current
  // code?" is answered from a console paste instead of a guess.
  const buildId = process.env.BUILD_ID ?? new Date().toISOString();

  return {
    // Replaced in the source in dev and inlined at build time; `import.meta.env`
    // is the one form Vite rewrites identically in both.
    define: { "import.meta.env.VITE_BUILD_ID": JSON.stringify(buildId) },
    plugins: [react()],
    resolve: {
      // shadcn's generator writes "@/..." imports; the app itself stays relative.
      alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    server: {
      // Bind to all interfaces so the sandbox preview host can reach the server.
      host: "0.0.0.0",
      // A tab holding a cached document keeps requesting the dependency URLs that
      // document was built for, and Vite's optimised deps are long-cached by
      // browsers and preview proxies. That is how a workbench tab ended up running
      // react-pdf 11 (which calls React 19's `use`) against React 18, blanking the
      // page. `no-store` makes a fossil document impossible to serve from a cache.
      headers: { "Cache-Control": "no-store" },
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
    // `vite preview` serves the built bundle — one origin, no HMR socket, which
    // is the sturdier thing to hand a preview proxy. Same rules as dev: bind all
    // interfaces, accept the sandbox host, never let a proxy cache the document,
    // and forward the API so the bundle's relative /api calls still resolve.
    preview: {
      host: "0.0.0.0",
      port: 4173,
      strictPort: true,
      allowedHosts: true as const,
      headers: { "Cache-Control": "no-store" },
      proxy: {
        "/api": {
          target: environment.VITE_API_PROXY_TARGET || "http://127.0.0.1:8000",
          changeOrigin: true,
        },
      },
    },
  };
});
