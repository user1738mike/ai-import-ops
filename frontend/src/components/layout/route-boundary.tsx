import { TriangleAlert } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";

import { Button } from "../ui/button";
import { Card } from "../ui/card";

/**
 * Thrown when a lazily loaded screen cannot be fetched at all.
 *
 * The usual cause is not a bug in the screen: a dev server restart, a redeploy,
 * or a cached entry document leaves the browser asking for a module the server
 * no longer serves. Without this, that rejection unmounts the whole tree and the
 * user sees a blank page.
 */
export class RouteLoadError extends Error {
  constructor(
    readonly screen: string,
    readonly cause: unknown,
  ) {
    super(`Could not load the ${screen}. The app was probably updated in another tab.`);
    this.name = "RouteLoadError";
  }
}

/**
 * Fetch a route module, retrying once before giving up.
 *
 * The retry matters in dev: the first dynamic import can fail while the Vite
 * module graph is being rebuilt, and the second attempt moments later succeeds
 * without the user ever knowing. A second failure becomes a RouteLoadError so
 * the boundary can say what happened instead of blanking the terminal.
 */
export async function loadRoute<T>(factory: () => Promise<T>, screen: string): Promise<T> {
  try {
    return await factory();
  } catch {
    try {
      return await factory();
    } catch (error) {
      throw new RouteLoadError(screen, error);
    }
  }
}

interface RouteBoundaryProps {
  children: ReactNode;
  /** Names the screen in the failure card, e.g. "document workbench". */
  screen: string;
  /** "pane" keeps the card inside a split view instead of replacing a page. */
  variant?: "page" | "pane";
  /** Raw-file URL offered as the escape hatch in "pane" mode. */
  childrenUrl?: string;
}

interface RouteBoundaryState {
  error: Error | null;
}

/**
 * Keeps one failed screen from taking the shell with it.
 *
 * React 18 unmounts the entire root when a render throws, which is why a single
 * bad dynamic import used to produce a white page. The boundary renders the
 * failure instead, keeps the rail and header alive, and offers the one action
 * that actually helps after a redeploy: reload.
 */
export class RouteBoundary extends Component<RouteBoundaryProps, RouteBoundaryState> {
  state: RouteBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): RouteBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`Screen "${this.props.screen}" failed to render`, error, info.componentStack);
  }

  private reload = (): void => {
    window.location.reload();
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    const isLoadFailure = error instanceof RouteLoadError;
    const pane = this.props.variant === "pane";
    return (
      <div className={pane ? "" : "p-4"}>
        <Card className={pane ? "max-w-sm p-4" : "mx-auto max-w-xl p-5"}>
          <div className="flex items-start gap-2">
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-red-600" />
            <div className="min-w-0">
              <h1 className="text-[14px] font-semibold tracking-tight text-stone-900">
                {isLoadFailure
                  ? `The ${this.props.screen} did not load`
                  : `The ${this.props.screen} hit an error`}
              </h1>
              <p className="mt-1 text-[12px] leading-[1.5] text-stone-600">
                {isLoadFailure
                  ? "The browser could not fetch this screen's code. That usually means the app was updated or restarted while this tab was open."
                  : "Nothing was lost: the shipment data lives on the server. Reload to try this screen again."}
              </p>
              <p className="mt-2 overflow-x-auto rounded border border-stone-200 bg-stone-50 px-2 py-1 font-mono text-[11px] text-stone-600">
                {error.message}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button onClick={this.reload} size={pane ? "small" : "default"}>
                  Reload screen
                </Button>
                {pane ? (
                  <a
                    className="text-[11px] font-medium text-indigo-700 hover:underline"
                    href={this.props.childrenUrl ?? "#"}
                    rel="noreferrer"
                    target="_blank"
                  >
                    Open the raw file instead
                  </a>
                ) : (
                  <Button
                    onClick={() => window.location.assign("/shipments")}
                    variant="outline"
                  >
                    Back to Control Tower
                  </Button>
                )}
              </div>
            </div>
          </div>
        </Card>
      </div>
    );
  }
}
