/**
 * Detection and self-healing for a *stale bundle*.
 *
 * What produced the white page: the tab was running an optimised dependency
 * bundle built from a different `node_modules` than the one on disk. Its
 * react-pdf called `React.use` — an API that does not exist before React 19 —
 * so the very first render of `<Document>` threw
 * `TypeError: (0, import_react3.use) is not a function`. That throw happened in a
 * chunk graph that predated every error boundary, so React 18 unmounted the
 * root and the document went white.
 *
 * Nothing in the current install calls `React.use` any more, which is exactly
 * the point: a long-lived tab keeps whatever module graph it happened to load,
 * while the dev server moves on. The cure is not to explain that better — it is
 * to notice and reload, once, and only fall back to explaining if the reload
 * does not take.
 *
 * The reload is deliberately rationed. A reload loop is worse than a white page
 * because it takes the browser with it, so a second identical failure inside
 * {@link RELOAD_WINDOW_MS} is reported to the user instead of retried.
 */

const STORAGE_KEY = "metis.stale-bundle-reload-at";
const RELOAD_WINDOW_MS = 60_000;

/**
 * Signatures that mean "this code is not the code that was meant to run here".
 *
 * They are deliberately about *module/prototype* mismatches — an import that
 * does not exist, an API the running React does not have, a chunk the server no
 * longer serves — not about ordinary application bugs.
 */
const STALE_SIGNATURES: RegExp[] = [
  // React.use() and every other API a newer build expects and an old runtime
  // does not have, e.g. "(0 , import_react3.use) is not a function".
  /is not a function/i,
  /Cannot read properties of undefined \(reading '(use|withResolvers|useSyncExternalStore)'\)/,
  // A redeploy or a dev-server restart invalidated the hashed chunks.
  /Failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /Importing a module script failed/i,
  /Unable to preload CSS/i,
  // Two versions of one module in the same page.
  /does not provide an export named/i,
];

export function looksLikeStaleBundle(message: string): boolean {
  if (!message) return false;
  return STALE_SIGNATURES.some((signature) => signature.test(message));
}

export interface StaleBundleOptions {
  /** Injected by tests; defaults to `window.location.reload()`. */
  reload?: () => void;
  /** Injected by tests; defaults to `Date.now()`. */
  now?: () => number;
}

function readMarker(): number | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    // A sandboxed iframe has no storage: fall back to a per-page marker.
    return pageMarker;
  }
}

function writeMarker(value: number): void {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, String(value));
  } catch {
    pageMarker = value;
  }
}

let pageMarker: number | null = null;

/**
 * Reloads the page once if the failure looks like a stale bundle.
 *
 * @returns `true` when a reload was started — the caller should stop drawing and
 *   let the page come back. `false` means the caller owns the message: either the
 *   failure is a real bug, or a reload already happened moments ago and looping
 *   would only hide the reason.
 */
export function reloadOnceForStaleBundle(
  message: string,
  options: StaleBundleOptions = {},
): boolean {
  if (!looksLikeStaleBundle(message)) return false;

  const now = options.now ?? (() => Date.now());
  const timestamp = now();
  const last = readMarker();
  if (last !== null && timestamp - last < RELOAD_WINDOW_MS) return false;

  const reload =
    options.reload ??
    (() => {
      if (typeof window.location?.reload === "function") window.location.reload();
    });

  writeMarker(timestamp);
  reload();
  return true;
}

/** Test seam: forget that a reload already happened. */
export function resetStaleBundleGuard(): void {
  pageMarker = null;
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to clear.
  }
}
