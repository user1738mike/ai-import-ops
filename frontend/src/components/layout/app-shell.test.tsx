import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Session } from "../../lib/types";
import { AppShell } from "./app-shell";

const apiMocks = vi.hoisted(() => ({
  getShipmentSummary: vi.fn(),
  getImporterClients: vi.fn(),
  getMe: vi.fn(),
  signOut: vi.fn(),
  activateWorkspace: vi.fn(),
  getShipmentPage: vi.fn(),
  getInbox: vi.fn(),
  getExceptionQueue: vi.fn(),
}));

vi.mock("../../lib/api", () => ({
  ...apiMocks,
  ApiError: class ApiError extends Error {},
}));

const session: Session = {
  authenticated: true,
  user: { id: 1, username: "wafula", email: "wafula@example.co.ke" },
  active_workspace: { id: 2, name: "Nairobi Retail" },
  workspaces: [
    { id: 2, name: "Nairobi Retail" },
    { id: 5, name: "Mombasa Imports" },
  ],
};

const me = {
  ...session,
  profile: { company_name: "Nairobi Retail", phone: "+254700000000" },
  plan: {
    configured: true,
    tier: "Agency",
    label: "Agency",
    subscription_amount: "15000.00",
    per_shipment_amount: null,
    currency: "KES",
    cycle_day: 1,
  },
  usage: { processed_shipments: 3, cycle_start: "2026-12-01", cycle_end: "2026-12-31" },
};

function queueResponse(total: number) {
  return {
    rows: [],
    summary: {
      total,
      by_type: {
        discrepancy: total,
        missing_document: 0,
        unextractable_document: 0,
        audit_pending: 0,
      },
      blocked: total,
      tier_a: 0,
      with_recommendation: 0,
      unpriced: 0,
      priced_rows: 0,
      exposure: { currency: "KES", amount: "0.00" },
    },
    sort: "money_at_risk",
    filters: {
      min_money_at_risk: null,
      max_free_days: null,
      blocked_only: false,
      customer_tier: null,
    },
    generated_at: "2026-12-27T09:00:00Z",
  };
}

/**
 * The shell as a layout route, the way app.tsx mounts it: navigation swaps
 * the outlet page while the rail (and any open mobile sheet) survives —
 * which is exactly what the click-through tests below need to observe.
 */
function renderShellWithLayout() {
  const onSessionChange = vi.fn();
  render(
    <MemoryRouter initialEntries={["/shipments"]}>
      <Routes>
        <Route
          element={
            <AppShell onSessionChange={onSessionChange} session={session}>
              <Outlet />
            </AppShell>
          }
        >
          <Route path="/shipments" element={<p>Register body</p>} />
          <Route path="/inbox" element={<p>Inbox screen</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
  return { onSessionChange };
}

function renderShell() {
  const onSessionChange = vi.fn();
  render(
    <MemoryRouter initialEntries={["/shipments"]}>
      <Routes>
        <Route
          path="/shipments"
          element={
            <AppShell onSessionChange={onSessionChange} session={session}>
              <p>Register body</p>
            </AppShell>
          }
        />
        <Route path="/login" element={<p>Sign in screen</p>} />
        <Route path="/inbox" element={<p>Inbox screen</p>} />
        <Route path="/settings" element={<p>Settings screen</p>} />
      </Routes>
    </MemoryRouter>,
  );
  return { onSessionChange };
}

describe("AppShell", () => {
  beforeEach(() => {
    window.localStorage.clear();
    // The theme is a class on <html>; a test that chose Dark must not leak it.
    document.documentElement.classList.remove("dark");
    document.documentElement.style.colorScheme = "";
    // jsdom's pointer capture is real enough to throw on a synthetic pointer
    // id; the hold gesture only needs the call not to fail.
    Element.prototype.setPointerCapture = vi.fn();
    Element.prototype.releasePointerCapture = vi.fn();
    // The rail's profile panel observes its own height; jsdom has no observer.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    apiMocks.getShipmentSummary.mockResolvedValue({
      counts: {
        all_active: 9,
        missing_paperwork: 2,
        data_mismatches: 1,
        demurrage_risk: 1,
        ready_to_lodge: 5,
      },
      filters: {},
      generated_at: "2026-12-26T08:00:00Z",
    });
    apiMocks.getImporterClients.mockResolvedValue([]);
    apiMocks.getInbox.mockResolvedValue({
      results: [],
      counts: { unprocessed: 0, waiting: 0, attachments: 0 },
    });
    apiMocks.getExceptionQueue.mockResolvedValue(queueResponse(0));
    apiMocks.getMe.mockResolvedValue(me);
  });

  it("badges the rail with unresolved mismatches and missing paperwork", async () => {
    renderShell();

    expect(await screen.findByText("Register body")).toBeInTheDocument();
    const rail = screen.getByLabelText("Workspace navigation");
    expect(rail).toHaveTextContent("Control Tower");
    expect(rail).toHaveTextContent("Cost Simulator");
    expect(rail).toHaveTextContent("Billing & Usage");
    // 2 missing paperwork + 1 mismatch; demurrage risk is money, not a document exception.
    expect(await screen.findByLabelText("3 open exceptions")).toHaveTextContent("3");
  });

  it("puts Inbox above Control Tower and badges what is waiting there", async () => {
    apiMocks.getInbox.mockResolvedValue({
      results: [],
      counts: { unprocessed: 2, waiting: 2, attachments: 5 },
    });
    renderShell();

    const rail = screen.getByLabelText("Workspace navigation");
    expect(rail).toHaveTextContent("Inbox");
    const labels = Array.from(rail.querySelectorAll("a")).map((link) => link.textContent ?? "");
    expect(labels.findIndex((label) => label.includes("Inbox"))).toBeLessThan(
      labels.findIndex((label) => label.includes("Control Tower")),
    );
    expect(
      await screen.findByLabelText("2 messages waiting in the inbox"),
    ).toHaveTextContent("2");
  });

  it("hides the inbox badge when nothing is waiting", async () => {
    renderShell();

    const rail = screen.getByLabelText("Workspace navigation");
    expect(rail).toHaveTextContent("Inbox");
    expect(screen.queryByLabelText(/messages waiting in the inbox/)).not.toBeInTheDocument();
  });

  it("badges the rail with the open exceptions the queue holds", async () => {
    apiMocks.getExceptionQueue.mockResolvedValue(queueResponse(4));
    renderShell();

    const rail = screen.getByLabelText("Workspace navigation");
    expect(rail).toHaveTextContent("Exception Queue");
    expect(await screen.findByLabelText("4 open exceptions")).toHaveTextContent("4");
  });

  it("puts the Exception Queue above Control Tower", async () => {
    renderShell();

    const rail = screen.getByLabelText("Workspace navigation");
    const labels = Array.from(rail.querySelectorAll("a")).map((link) => link.textContent ?? "");
    expect(labels.findIndex((label) => label.includes("Exception Queue"))).toBeLessThan(
      labels.findIndex((label) => label.includes("Control Tower")),
    );
  });

  it("shows the workspace, plan and routes in the rail's profile menu", async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByText("Register body");

    const rail = document.querySelector<HTMLElement>('[data-sidebar="header"]');
    expect(rail).not.toBeNull();
    const trigger = within(rail!).getByRole("button", { name: /wafula@example\.co\.ke/ });
    // The expanded rail trigger is the identity card: agency and the person.
    expect(trigger).toHaveTextContent("Nairobi Retail");
    expect(trigger).toHaveTextContent("wafula@example.co.ke");

    await user.click(trigger);

    const menu = await screen.findByRole("menu", { name: "Nairobi Retail" });
    // The identity header sits above the menu element, in the same page; its
    // pill is the workspace's real plan.
    const page = menu.parentElement!;
    expect(within(page).getByText("Agency")).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /Control Tower/ })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /Importer Clients/ })).toBeInTheDocument();
    expect(
      within(menu).getByRole("menuitem", { name: /Agency Settings & KRA PIN/ }),
    ).toHaveTextContent("⌘,");
    expect(within(menu).getByRole("menuitem", { name: /Billing/ })).toBeInTheDocument();
    // The client scope lives in this rail's dialog, so the menu is its door.
    expect(
      within(menu).getByRole("menuitem", { name: /Filter by importer client/ }),
    ).toBeInTheDocument();
  });

  it("navigates to the Intelligence Inbox from the rail's Inbox button", async () => {
    const user = userEvent.setup();
    renderShellWithLayout();
    await screen.findByText("Register body");

    const rail = screen.getByLabelText("Workspace navigation");
    const inboxLink = within(rail).getByRole("link", { name: /Inbox/ });
    expect(inboxLink).toHaveAttribute("href", "/inbox");

    await user.click(inboxLink);

    expect(await screen.findByText("Inbox screen")).toBeInTheDocument();
    expect(within(rail).getByRole("link", { name: /Inbox/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("shows a persistent Inbox button in the header and navigates from it", async () => {
    const user = userEvent.setup();
    apiMocks.getInbox.mockResolvedValue({
      results: [],
      counts: { unprocessed: 2, waiting: 2, attachments: 5 },
    });
    renderShellWithLayout();
    await screen.findByText("Register body");

    const header = screen.getByRole("banner");
    const inboxButton = within(header).getByRole("link", { name: /Inbox/ });
    expect(inboxButton).toHaveAttribute("href", "/inbox");
    expect(inboxButton).toHaveTextContent("Inbox");
    expect(inboxButton).toHaveTextContent("2");

    await user.click(inboxButton);

    expect(await screen.findByText("Inbox screen")).toBeInTheDocument();
    expect(within(header).getByRole("link", { name: /Inbox/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("closes the mobile rail sheet when the Inbox button is chosen", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "matchMedia",
      (query: string) => ({
        matches: query.includes("max-width"),
        media: query,
        onchange: null,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
        dispatchEvent() {
          return false;
        },
      }),
    );
    try {
      renderShellWithLayout();
      await screen.findByText("Register body");

      await user.click(screen.getByRole("button", { name: /sidebar/i }));
      const inboxLink = await screen.findByRole("link", { name: /Inbox/ });
      await user.click(inboxLink);

      expect(await screen.findByText("Inbox screen")).toBeInTheDocument();
      // The sheet must dismiss, or the navigation looks like it did nothing.
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("collapses the rail and remembers the choice", async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByText("Register body");

    const toggle = screen.getByRole("button", { name: /Collapse/ });
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    await user.click(toggle);

    await waitFor(() =>
      expect(window.localStorage.getItem("ai-import-ops.sidebar.collapsed")).toBe("true"),
    );
    expect(screen.getByRole("button", { name: /Expand/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("opens the packet drawer from the global header", async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByText("Register body");

    await user.click(screen.getByRole("button", { name: /New Shipment Packet/ }));

    expect(await screen.findByText("New shipment packet")).toBeInTheDocument();
  });

  it("signs out from the rail's profile menu, and only when the row is held", async () => {
    const user = userEvent.setup();
    const { onSessionChange } = renderShell();
    await screen.findByText("Register body");

    const rail = document.querySelector<HTMLElement>('[data-sidebar="header"]')!;
    await user.click(within(rail).getByRole("button", { name: /wafula@example\.co\.ke/ }));
    const menu = await screen.findByRole("menu", { name: "Nairobi Retail" });

    // A click is not a sign-out: the row has to be held for its full second.
    const signOutItem = within(menu).getByRole("menuitem", { name: /Sign out/ });
    await user.click(signOutItem);
    expect(apiMocks.signOut).not.toHaveBeenCalled();

    // Press-and-hold via keyboard (Enter keydown starts the row's 1s hold);
    // the wait lets it fire with the key still down.
    signOutItem.focus();
    await user.keyboard("{Enter>}");
    await new Promise((resolve) => setTimeout(resolve, 1250));
    await user.keyboard("{/Enter}");

    await waitFor(() => expect(apiMocks.signOut).toHaveBeenCalledTimes(1));
    expect(onSessionChange).toHaveBeenCalledWith({
      authenticated: false,
      user: null,
      active_workspace: null,
      workspaces: [],
    });
  });

  it("carries the primary nav, and the profile menu lives only in the rail", async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByText("Register body");

    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(within(nav).getByRole("link", { name: "Shipments" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(nav).getByRole("link", { name: "Clients" })).not.toHaveAttribute(
      "aria-current",
    );
    expect(within(nav).getByRole("link", { name: "Settings" })).toBeInTheDocument();

    // One profile menu only: the global header never renders a second trigger.
    const header = screen.getByRole("banner");
    expect(
      within(header).queryByRole("button", { name: /wafula@example\.co\.ke/ }),
    ).toBeNull();

    // The rail's menu is that one menu, bound to the real session.
    const rail = document.querySelector<HTMLElement>('[data-sidebar="header"]')!;
    await user.click(within(rail).getByRole("button", { name: /wafula@example\.co\.ke/ }));

    const menu = await screen.findByRole("menu", { name: "Nairobi Retail" });
    // The identity block above the menu rows: the agency and the person,
    // with the workspace's real plan as the header pill.
    const page = menu.parentElement!;
    expect(within(page).getByText("wafula@example.co.ke")).toBeInTheDocument();
    expect(within(page).getByText("Nairobi Retail")).toBeInTheDocument();
    expect(within(page).getByText("Agency")).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /Billing/ })).toBeInTheDocument();
  });

  it("collapses the rail to one avatar that expands to the whole menu", async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByText("Register body");

    await user.click(screen.getByRole("button", { name: /Collapse/ }));

    const rail = document.querySelector<HTMLElement>('[data-sidebar="header"]')!;
    const avatar = within(rail).getByRole("button", { name: /Account menu for wafula/ });
    // An avatar alone at 58px, tooltipped with who it belongs to. The
    // upstream trigger is a full identity card with no collapsed variant,
    // so the avatar expands the rail to that card first.
    expect(avatar).toHaveClass("size-10");
    expect(avatar).toHaveAttribute("title", "wafula · Nairobi Retail");
    expect(avatar).toHaveTextContent("WA");

    await user.click(avatar);
    const trigger = await within(rail).findByRole("button", {
      name: /wafula@example\.co\.ke/,
    });
    expect(screen.getByRole("button", { name: /Collapse/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    await user.click(trigger);
    const menu = await screen.findByRole("menu", { name: "Nairobi Retail" });
    // The full 288px panel, identical to the open rail's.
    expect(within(menu).getByRole("menuitem", { name: /Agency Settings & KRA PIN/ })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /Sign out/ })).toBeInTheDocument();
  });

  it("navigates the menu's routes in place, without a document load", async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByText("Register body");

    const rail = document.querySelector<HTMLElement>('[data-sidebar="header"]')!;
    await user.click(within(rail).getByRole("button", { name: /wafula@example\.co\.ke/ }));
    const menu = await screen.findByRole("menu", { name: "Nairobi Retail" });
    await user.click(within(menu).getByRole("menuitem", { name: /Agency Settings & KRA PIN/ }));

    expect(await screen.findByText("Settings screen")).toBeInTheDocument();
  });

  it("opens Settings from ⌘, exactly as the menu promises", async () => {
    renderShell();
    await screen.findByText("Register body");

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ctrlKey: true, key: "," }));
    });

    expect(await screen.findByText("Settings screen")).toBeInTheDocument();
  });

  it("keeps the theme and presence choices in the browser", async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByText("Register body");

    expect(document.documentElement).not.toHaveClass("dark");

    const rail = document.querySelector<HTMLElement>('[data-sidebar="header"]')!;
    await user.click(within(rail).getByRole("button", { name: /wafula@example\.co\.ke/ }));
    const menu = await screen.findByRole("menu", { name: "Nairobi Retail" });

    await user.click(within(menu).getByRole("menuitemradio", { name: "Dark" }));
    expect(document.documentElement).toHaveClass("dark");
    expect(window.localStorage.getItem("ai-import-ops.profile.theme")).toBe("dark");

    await user.click(within(menu).getByRole("menuitemradio", { name: "Away" }));
    expect(window.localStorage.getItem("ai-import-ops.profile.status")).toBe("away");
    expect(within(menu).getByRole("menuitemradio", { name: "Away" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });
});
