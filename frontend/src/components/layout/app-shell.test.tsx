import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Session } from "../../lib/types";
import { AppShell } from "./app-shell";

const apiMocks = vi.hoisted(() => ({
  getShipmentSummary: vi.fn(),
  getImporterClients: vi.fn(),
  signOut: vi.fn(),
  activateWorkspace: vi.fn(),
  getShipmentPage: vi.fn(),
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
      </Routes>
    </MemoryRouter>,
  );
  return { onSessionChange };
}

describe("AppShell", () => {
  beforeEach(() => {
    window.localStorage.clear();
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
  });

  it("badges the rail with unresolved mismatches and missing paperwork", async () => {
    renderShell();

    expect(await screen.findByText("Register body")).toBeInTheDocument();
    const rail = screen.getByLabelText("Workspace navigation");
    // 2 missing paperwork + 1 mismatch; demurrage risk is money, not a document exception.
    expect(await screen.findByText("3")).toBeInTheDocument();
    expect(rail).toHaveTextContent("Control Tower");
    expect(rail).toHaveTextContent("Simulator");
    expect(rail).toHaveTextContent("Billing");
  });

  it("collapses the rail and remembers the choice", async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByText("Register body");

    const toggle = screen.getByTitle("Hide sidebar");
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    await user.click(toggle);

    await waitFor(() =>
      expect(window.localStorage.getItem("ai-import-ops.sidebar.collapsed")).toBe("true"),
    );
    expect(screen.getByTitle("Show sidebar")).toHaveAttribute("aria-expanded", "false");
  });

  it("opens the packet drawer from the context header", async () => {
    const user = userEvent.setup();
    renderShell();
    await screen.findByText("Register body");

    await user.click(screen.getByRole("button", { name: /New Shipment Packet/ }));

    expect(await screen.findByText("New shipment packet")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Every file is filed under its canonical document type and audited as one packet.",
      ),
    ).toBeInTheDocument();
  });

  it("signs out from the account dialog", async () => {
    const user = userEvent.setup();
    const { onSessionChange } = renderShell();
    await screen.findByText("Register body");

    await user.click(screen.getByRole("button", { name: /wafula/ }));
    await user.click(await screen.findByRole("button", { name: /Sign out/ }));

    await waitFor(() => expect(apiMocks.signOut).toHaveBeenCalledTimes(1));
    expect(onSessionChange).toHaveBeenCalledWith({
      authenticated: false,
      user: null,
      active_workspace: null,
      workspaces: [],
    });
  });
});
