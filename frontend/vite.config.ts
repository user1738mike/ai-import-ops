import { fileURLToPath, URL } from "node:url";

import react from "@vitejs/plugin-react";
import type { ProxyOptions } from "vite";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const environment = loadEnv(mode, process.cwd(), "VITE_");
  const apiProxyTarget = environment.VITE_API_PROXY_TARGET || "http://127.0.0.1:8000";
  // The browser talks to Vite (same-origin, relative /api), so it sends the
  // Vite origin — localhost on any port, a preview host, whatever started
  // this server — and Django's CSRF origin check rightly rejects origins it
  // does not trust. That made sign-in fail with a 403 whenever Vite ran on
  // an unlisted port (e.g. 5174 when 5173 was taken). Present Django with
  // its own origin instead: `changeOrigin` already rewrites Host, and the
  // plugin below rewrites Origin on /api requests before Vite's proxy
  // middleware forwards them. (Setting the header on the proxy options —
  // `headers`, or a `configure` hook — does not work: Vite's config
  // resolution strips everything except target/changeOrigin from proxy
  // entries, verified live against the resolved config. A plugin hook is
  // not merged that way, and configureServer runs before the proxy
  // middleware is installed, so the mutation lands first.) The CSRF token
  // check still applies on every write, and this only exists in the
  // dev/preview server — a deployed build serves /api from Django's own
  // origin.
  const apiProxy: ProxyOptions = {
    target: apiProxyTarget,
    changeOrigin: true,
  };
  const apiOrigin = new URL(apiProxyTarget).origin;
  const rewriteApiOrigin = (req: { url?: string; headers: { origin?: string } }) => {
    if (req.url?.startsWith("/api")) {
      req.headers.origin = apiOrigin;
    }
  };
  // A fresh id per dev-server start (and per production build). The client puts
  // it on <html data-build> and logs it, so "is this tab running the current
  // code?" is answered from a console paste instead of a guess.
  const buildId = process.env.BUILD_ID ?? new Date().toISOString();

  return {
    // Replaced in the source in dev and inlined at build time; `import.meta.env`
    // is the one form Vite rewrites identically in both.
    define: { "import.meta.env.VITE_BUILD_ID": JSON.stringify(buildId) },
    plugins: [
      react(),
      {
        name: "rewrite-api-origin",
        configureServer(server) {
          server.middlewares.use((req, _res, next) => {
            rewriteApiOrigin(req);
            next();
          });
        },
        configurePreviewServer(server) {
          server.middlewares.use((req, _res, next) => {
            rewriteApiOrigin(req);
            next();
          });
        },
      },
    ],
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
      proxy: { "/api": apiProxy },
    },
  };
});
