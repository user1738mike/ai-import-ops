import type { JSX } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Session } from "./lib/types";

/**
 * "It is blank" is the worst failure this terminal can produce, because it tells
 * the clerk nothing and hides everything else. These tests walk every route with
 * the API in its worst state and assert the page still says something.
 *
 * The mount path itself is covered in src/bootstrap.test.tsx; this file covers
 * the route tree below it.
 */

const sessionMocks = vi.hoisted(() => ({ getSession: vi.fn() }));

vi.mock("./lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/api")>();
  return { ...actual, getSession: sessionMocks.getSession };
});

const session: Session = {
  authenticated: true,
  user: { id: 1, username: "wafula", email: "wafula@example.co.ke" },
  active_workspace: { id: 2, name: "Nairobi Retail", kra_pin: "P051234567X", role: "owner" },
  workspaces: [{ id: 2, name: "Nairobi Retail", kra_pin: "P051234567X", role: "owner" }],
};

const signedOut: Session = {
  authenticated: false,
  user: null,
  active_workspace: null,
  workspaces: [],
};

const routes = [
  "/queue",
  "/inbox",
  "/shipments",
  "/shipments/2",
  "/shipments/2/verify",
  "/shipments/2/landed-cost",
  "/shipments/2/milestones",
  "/clients",
  "/settings",
  "/simulator",
  "/billing",
];

const realFetch = globalThis.fetch;

beforeEach(() => {
  // Every API call fails: the browser is offline, or the proxy is down. Pages
  // are expected to explain that, never to render nothing.
  globalThis.fetch = (() => Promise.reject(new TypeError("Failed to fetch"))) as typeof fetch;
  sessionMocks.getSession.mockResolvedValue(session);
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.clearAllMocks();
});

async function renderAt(path: string) {
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <AppUnderTest />
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.queryByText("Loading your workspace")).toBeNull(), {
    timeout: 8000,
  });
  return view;
}

let AppUnderTest: () => JSX.Element;

beforeEach(async () => {
  const { App } = await import("./app");
  AppUnderTest = App;
});

describe("every route with the API down", () => {
  for (const route of routes) {
    it(`still renders on ${route}`, async () => {
      const view = await renderAt(route);
      await waitFor(() => expect(view.container.textContent?.trim()).not.toBe(""), {
        timeout: 8000,
      });

      // An error the user can act on, not a white page.
      expect(view.container.textContent?.trim().length ?? 0).toBeGreaterThan(0);
      expect(view.container.textContent).not.toContain("The terminal drew nothing");
      expect(view.container.textContent).not.toContain("The terminal could not start");
    });
  }
});

describe("degraded sessions", () => {
  it("shows the sign-in screen instead of a blank workbench when signed out", async () => {
    sessionMocks.getSession.mockResolvedValue(signedOut);
    const view = await renderAt("/shipments/2/verify");

    expect(await screen.findByRole("button", { name: /sign in/i })).toBeInTheDocument();
    expect(view.container.textContent?.trim().length ?? 0).toBeGreaterThan(0);
  });

  it("explains a failed session check and offers a retry", async () => {
    sessionMocks.getSession.mockRejectedValue(new Error("Failed to fetch"));
    const view = await renderAt("/shipments/2/verify");

    expect(await screen.findByText("Could not check your session")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry session check/i })).toBeInTheDocument();
    expect(view.container.textContent?.trim().length ?? 0).toBeGreaterThan(0);
  });
});
