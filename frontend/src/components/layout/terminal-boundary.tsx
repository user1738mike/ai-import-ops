import { Component, type ErrorInfo, type ReactNode } from "react";

import { BUILD_ID } from "../../lib/build-id";
import { reloadOnceForStaleBundle } from "../../lib/stale-bundle";

/**
 * Last-resort failure screen for everything above the per-screen boundary.
 *
 * `RouteBoundary` keeps one failed screen inside the shell, but it only covers
 * the route tree. A throw in the session check, in a provider, or in the shell
 * itself unmounts the whole React root, and React 18 leaves an empty `<div
 * id="root">` behind — a white page with no clue why. This boundary sits above
 * `<App />` and draws the reason instead.
 *
 * The markup deliberately does not depend on Tailwind or on any component from
 * the app: if the failure came from a broken stylesheet or a broken import, a
 * styled card would be invisible too.
 */
export class TerminalBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("The terminal failed before a screen could draw", error, info.componentStack);
    // A stale chunk graph (an old `React.use` in a cached dependency bundle, a
    // redeploy that invalidated the hashed chunks) is fixed by reloading, not by
    // reading a card. The reload is rationed by stale-bundle.ts, so a real bug
    // still ends up on screen.
    reloadOnceForStaleBundle(error.message);
  }

  render(): ReactNode {
    if (this.state.error) return <TerminalFailure error={this.state.error} />;
    return this.props.children;
  }
}

function format(error: Error | null): string {
  if (!error) return "Unknown error";
  return error.message || error.name || String(error);
}

/**
 * The visible failure card. Exported so the pre-mount fallback can use the same
 * copy and so a test can render it without provoking a real crash.
 */
export function TerminalFailure({ error }: { error: Error | null }) {
  const message = format(error);
  return (
    <main
      role="alert"
      style={{
        alignItems: "center",
        background: "#fafaf9",
        color: "#1c1917",
        display: "flex",
        fontFamily: "Inter, ui-sans-serif, system-ui, -apple-system, sans-serif",
        justifyContent: "center",
        minHeight: "100vh",
        padding: "24px",
      }}
    >
      <div
        style={{
          background: "#ffffff",
          border: "1px solid #e7e5e4",
          borderRadius: "8px",
          maxWidth: "34rem",
          padding: "20px",
          width: "100%",
        }}
      >
        <h1 style={{ fontSize: "15px", fontWeight: 600, margin: 0 }}>
          The terminal stopped before it could draw this screen
        </h1>
        <p style={{ color: "#57534e", fontSize: "13px", lineHeight: 1.5, margin: "8px 0 0" }}>
          Nothing was lost: shipment data lives on the server, not in this tab. Reload
          to try again.
        </p>
        <pre
          style={{
            background: "#fafaf9",
            border: "1px solid #e7e5e4",
            borderRadius: "4px",
            color: "#44403c",
            fontFamily: "'JetBrains Mono', ui-monospace, monospace",
            fontVariantNumeric: "tabular-nums",
            fontSize: "11px",
            margin: "8px 0 0",
            overflowX: "auto",
            padding: "6px 8px",
            whiteSpace: "pre-wrap",
          }}
        >
          {message}
        </pre>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "12px" }}>
          <button
            onClick={() => window.location.reload()}
            style={{
              background: "#4338ca",
              border: "1px solid #4338ca",
              borderRadius: "6px",
              color: "#ffffff",
              cursor: "pointer",
              fontSize: "12px",
              fontWeight: 500,
              padding: "6px 12px",
            }}
            type="button"
          >
            Reload the terminal
          </button>
          <CopyDiagnostics message={message} stack={error?.stack} />
        </div>
        {error?.stack ? (
          <details style={{ marginTop: "12px" }}>
            <summary style={{ color: "#57534e", cursor: "pointer", fontSize: "11px" }}>
              Technical details
            </summary>
            <pre
              style={{
                color: "#57534e",
                fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                fontSize: "10px",
                margin: "6px 0 0",
                maxHeight: "14rem",
                overflow: "auto",
                whiteSpace: "pre-wrap",
              }}
            >
              {error.stack}
            </pre>
          </details>
        ) : null}
        <p
          style={{
            color: "#a8a29e",
            fontFamily: "'JetBrains Mono', ui-monospace, monospace",
            fontSize: "10px",
            margin: "10px 0 0",
          }}
        >
          {`build ${BUILD_ID}`}
        </p>
      </div>
    </main>
  );
}

/**
 * Copies the failure text so a user can paste it back without opening devtools.
 * Rendered only where the clipboard API exists: a button that cannot work is
 * worse than no button.
 */
function CopyDiagnostics({ message, stack }: { message: string; stack?: string }) {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return null;
  const payload = stack ? `${message}\n\n${stack}` : message;
  return (
    <button
      onClick={(event) => {
        const button = event.currentTarget;
        navigator.clipboard.writeText(payload).then(
          () => {
            button.textContent = "Copied";
          },
          () => {
            button.textContent = "Copy failed";
          },
        );
      }}
      style={{
        background: "#ffffff",
        border: "1px solid #d6d3d1",
        borderRadius: "6px",
        color: "#44403c",
        cursor: "pointer",
        fontSize: "12px",
        fontWeight: 500,
        padding: "6px 12px",
      }}
      type="button"
    >
      Copy the error
    </button>
  );
}
