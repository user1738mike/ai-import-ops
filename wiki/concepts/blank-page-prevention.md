# Blank-page prevention

A blank page is the worst failure the terminal can produce: the clerk sees nothing,
no error, and no reason to try again. This page records why it happens and the
layers that now stand between a failure and an empty document.

## Why React produces one

React 18 unmounts the whole root when a render throws and no error boundary
catches it. The document that is left behind is `#root` with no children and a
white body. Nothing in the app can report it, because the app is gone.

The other half of the problem happens *before* React: a bundle that never
executes (a stale module graph, a module that throws while evaluating, a dead
preview pane) leaves the same empty document. There is no React code to catch
that, so the guard has to live in the HTML itself.

## The layers, outermost first

1. `frontend/index.html` — a static, inline-styled "Starting the operations
   terminal…" panel inside `#root`, plus a pre-bundle guard that turns it into an
   explanation on `error`/`unhandledrejection`, or after a 12 s watchdog. This is
   the only layer that works when the bundle is what failed. React clears it on
   its first commit.
2. `src/bootstrap.tsx` — `mountTerminal()` wraps the tree in `TerminalBoundary`,
   falls back to plain DOM if `createRoot` itself throws, and installs
   `installGlobalFailureWatch()` (module-eval throws, stray rejections, only while
   the root is empty) and `installBlankWatch()` (a root with zero child elements
   after 10 s — deliberately not a text check, so a spinner is never overwritten).
3. `TerminalBoundary` — a boundary above `<App />`, so a throw in the session
   check, a provider or the shell draws a card with the message, the copyable
   stack and Reload instead of unmounting into nothing. Inline styles only: a
   broken stylesheet must not be able to hide the explanation.
4. `RouteBoundary` — one card per screen, so a failed screen costs only that
   screen; `loadRoute()` retries a lazy import once before giving up, because a
   dev-server restart invalidates the chunk the tab is asking for.
5. `PdfViewerBoundary` — react-pdf is the most environment-sensitive dependency
   in the app; a `<Document>` that throws costs the source pane, never the audit
   column the clerk is working in.

## Stale bundles

The white page that started this page was a stale module graph: a tab holding an
optimised dependency bundle from a different `node_modules`, whose react-pdf
called `React.use` (React 19 only) under React 18, in a graph that predated every
boundary. `src/lib/stale-bundle.ts` recognises that class — `is not a function`,
chunk-fetch failures, `does not provide an export named` — and reloads once,
rationed to one attempt per 60 s with `sessionStorage` and an in-memory fallback
for sandboxed iframes. A reload loop would be worse than the white page, so the
second identical failure is explained instead of retried.

## Runtime compatibility

`pdf.js` 4.8 calls `Promise.withResolvers()` (31 call sites) on every document
load. That API arrived in Chrome 119, Safari 17.4 and Firefox 121, so an older
machine failed inside `<Document>` on the first PDF. `src/lib/runtime-polyfills.ts`
installs the specification's algorithm before mount, and only when the browser
lacks it.

## How this is tested without a browser

- `src/app.never-blank.test.tsx` — all 11 routes with the API fully down, plus
  signed-out and session-check-failed, assert the route renders something.
- `src/bootstrap.test.tsx` — a throwing tree must draw the failure card (the test
  fails if the boundary is removed); the DOM fallback, both watchers and the
  static panel in `index.html` are asserted.
- `src/components/pdf/source-pdf.test.tsx` — react-pdf's `Document` throws; the
  pane is lost, the workbench is not, and React's recovery component is
  `PdfViewerBoundary` rather than the root.
- `src/features/shipments/verify-page.test.tsx` — a viewer that throws rather
  than reporting is caught by the pane boundary with the audit column intact.
- `src/lib/stale-bundle.test.ts` — detection, the single reload, the anti-loop
  window and the no-storage fallback.

Deliberate limit: there is no browser automation in this sandbox, so the layers
are verified at the React level, through the real API in jsdom, and by asserting
the served document itself — not by screenshot.
