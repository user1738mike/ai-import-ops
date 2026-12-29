import { StrictMode, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";

import { App } from "./app";
import { TerminalBoundary } from "./components/layout/terminal-boundary";
import { BUILD_ID } from "./lib/build-id";
import { installPreferences } from "./lib/preferences";
import { reloadOnceForStaleBundle } from "./lib/stale-bundle";

/**
 * The one place the app is mounted.
 *
 * Every blank-page report so far had the same shape: something failed *above*
 * the per-screen `RouteBoundary` — a stale lazy chunk, a throw in the session
 * check, a bundle that never executed — and React 18 unmounted the root, leaving
 * a white document. Three guards now stand between a failure and a white page:
 *
 * 1. `index.html` holds a static "starting" panel, so a document whose script
 *    never runs still shows words rather than white.
 * 2. `mountTerminal` wraps the tree in `TerminalBoundary`, so a throw above the
 *    route tree is drawn instead of unmounting into nothing.
 * 3. `installGlobalFailureWatch` / `installBlankWatch` catch the leftovers: a
 *    module-level throw, an unhandled rejection, or a root that mounted but drew
 *    nothing at all.
 */

interface FailureCopy {
  headline: string;
  message: string;
}

function isError(value: unknown): value is Error {
  return value instanceof Error;
}

function describe(error: unknown): string {
  if (isError(error)) return error.message || error.name;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

function applyStyle(element: HTMLElement, style: Partial<CSSStyleDeclaration>): void {
  Object.assign(element.style, style);
}

/**
 * Draws the failure message with the DOM alone.
 *
 * This is the last resort, so it may not use React, Tailwind, or any module from
 * the app: all three are candidates for what just failed.
 */
export function renderBootFailure(container: HTMLElement, error: unknown, copy?: FailureCopy): void {
  const detail = describe(error);
  container.textContent = "";

  const main = document.createElement("main");
  main.setAttribute("role", "alert");
  applyStyle(main, {
    alignItems: "center",
    background: "#fafaf9",
    color: "#1c1917",
    display: "flex",
    fontFamily: "Inter, ui-sans-serif, system-ui, -apple-system, sans-serif",
    justifyContent: "center",
    minHeight: "100vh",
    padding: "24px",
  });

  const card = document.createElement("div");
  applyStyle(card, {
    background: "#ffffff",
    border: "1px solid #e7e5e4",
    borderRadius: "8px",
    maxWidth: "34rem",
    padding: "20px",
    width: "100%",
  });

  const headline = document.createElement("h1");
  headline.textContent = copy?.headline ?? "The terminal could not start";
  applyStyle(headline, { fontSize: "15px", fontWeight: "600", margin: "0" });

  const paragraph = document.createElement("p");
  paragraph.textContent =
    copy?.message ??
    "Nothing was lost: shipment data lives on the server, not in this tab. Reload to try again.";
  applyStyle(paragraph, { color: "#57534e", fontSize: "13px", lineHeight: "1.5", margin: "8px 0 0" });

  const detailBox = document.createElement("pre");
  detailBox.textContent = detail;
  applyStyle(detailBox, {
    background: "#fafaf9",
    border: "1px solid #e7e5e4",
    borderRadius: "4px",
    color: "#44403c",
    fontFamily: "'JetBrains Mono', ui-monospace, monospace",
    fontSize: "11px",
    margin: "8px 0 0",
    overflowX: "auto",
    padding: "6px 8px",
    whiteSpace: "pre-wrap",
  });

  const reload = document.createElement("button");
  reload.textContent = "Reload the terminal";
  reload.type = "button";
  reload.addEventListener("click", () => window.location.reload());
  applyStyle(reload, {
    background: "#4338ca",
    border: "1px solid #4338ca",
    borderRadius: "6px",
    color: "#ffffff",
    cursor: "pointer",
    fontSize: "12px",
    fontWeight: "500",
    marginTop: "12px",
    padding: "6px 12px",
  });

  const buildLine = document.createElement("p");
  buildLine.textContent = `build ${BUILD_ID}`;
  applyStyle(buildLine, {
    color: "#a8a29e",
    fontFamily: "'JetBrains Mono', ui-monospace, monospace",
    fontSize: "10px",
    margin: "10px 0 0",
  });

  card.append(headline, paragraph, detailBox, reload, buildLine);
  main.append(card);
  container.append(main);
}

/**
 * Mounts the terminal. Returns the root so a caller (or a test) can unmount it.
 *
 * `element` is injectable so a test can mount a tree that throws and prove the
 * failure is drawn rather than left white.
 */
export function mountTerminal(
  container: HTMLElement,
  element: ReactNode = (
    <BrowserRouter>
      <App />
    </BrowserRouter>
  ),
): Root {
  // The stored theme goes on <html> before the first paint, so a clerk who chose
  // Dark never sees the light palette flash. See lib/preferences.ts.
  installPreferences();
  // Make the running code identifiable from the page itself, without devtools.
  document.documentElement.dataset.build = BUILD_ID;
  console.info(`[metis] build ${BUILD_ID}`);

  const root = createRoot(container);
  try {
    root.render(
      <StrictMode>
        <TerminalBoundary>{element}</TerminalBoundary>
      </StrictMode>,
    );
  } catch (error) {
    // createRoot/render itself failed: React cannot be trusted to draw the
    // failure, so fall back to plain DOM.
    renderBootFailure(container, error);
  }
  return root;
}

/**
 * Catches failures that happen outside React's render path: a module that throws
 * while evaluating, an unhandled promise rejection from a fire-and-forget call.
 * Only acts while the root is still empty, so it can never overwrite a working
 * screen.
 */
export function installGlobalFailureWatch(container: HTMLElement): () => void {
  const report = (error: unknown): void => {
    if (container.childElementCount > 0) return;
    // A stale module graph is cured by a reload; explaining it is the fallback.
    if (reloadOnceForStaleBundle(describe(error))) return;
    renderBootFailure(container, error);
  };
  const onError = (event: ErrorEvent): void => {
    report(isError(event.error) ? event.error : new Error(event.message || "Unknown script error"));
  };
  const onRejection = (event: PromiseRejectionEvent): void => {
    report(event.reason);
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}

/**
 * Watchdog for the one blank state React can still produce: a mounted root that
 * draws no element at all (an un-matched route, a component that returns null).
 * An empty-string check would race the loading screen, so this only fires when
 * the container has no child element whatsoever.
 */
export function installBlankWatch(container: HTMLElement, delayMs = 10_000): () => void {
  const timer = window.setTimeout(() => {
    if (container.childElementCount > 0) return;
    renderBootFailure(container, new Error("The app mounted but drew no screen."), {
      headline: "The terminal drew nothing",
      message:
        "The app started but produced no screen for this address. Reload, or open the queue from the address bar.",
    });
  }, delayMs);
  return () => window.clearTimeout(timer);
}
