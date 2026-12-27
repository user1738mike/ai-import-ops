import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ShellActionsProvider } from "../../components/layout/shell-actions";
import { SummaryProvider } from "../../lib/summary-store";
import type { Shipment, ShipmentListResponse, TriageCounts } from "../../lib/types";
import { ControlTowerPage } from "./control-tower-page";

const apiMocks = vi.hoisted(() => ({
  getShipmentPage: vi.fn(),
  getShipmentSummary: vi.fn(),
  exportShipmentsCsv: vi.fn(),
}));

vi.mock("../../lib/api", () => ({
  ...apiMocks,
  ApiError: class ApiError extends Error {},
}));

const counts: TriageCounts = {
  all_active: 12,
  missing_paperwork: 4,
  data_mismatches: 3,
  demurrage_risk: 2,
  ready_to_lodge: 5,
};

function shipment(overrides: Partial<Shipment> = {}): Shipment {
  return {
    id: 7,
    reference: "SHP-2026-0007",
    importer_name: "Nairobi Retail Ltd",
    importer_client: null,
    bill_or_awb_number: "MSKU9048210",
    transport_mode: "sea",
    incoterm: "FOB",
    port_of_loading: "CNSHA",
    port_of_discharge: "KEMBA",
    ata_date: "2026-12-20",
    free_days_allowed: 4,
    daily_demurrage_rate: null,
    clearance_stage: "packet_received",
    created_at: "2026-12-18T09:12:00+03:00",
    documents: [],
    latest_check: null,
    audit_status: {
      has_check: true,
      mismatch_count: 1,
      unresolved_mismatch_count: 1,
      unresolved_count: 2,
      missing_document_types: [],
      unextractable_document_types: [],
      ready_to_lodge: false,
    },
    free_days: {
      ata_date: "2026-12-20",
      free_days_allowed: 4,
      free_days_remaining: 2,
      days_overdue: 0,
      status: "tight",
    },
    ...overrides,
  };
}

function page(overrides: Partial<ShipmentListResponse> = {}): ShipmentListResponse {
  return {
    summary: counts,
    pagination: {
      count: 12,
      page: 1,
      page_size: 25,
      total_pages: 1,
      showing_from: 1,
      showing_to: 1,
    },
    filters: {
      search: "",
      status: "all",
      transport_mode: "",
      port_of_discharge: "",
      clearance_stage: "",
    },
    results: [shipment()],
    ...overrides,
  };
}

function renderTower(onOpenIntake = vi.fn()) {
  render(
    <MemoryRouter>
      <ShellActionsProvider value={{ openIntake: onOpenIntake }}>
        <SummaryProvider>
          <ControlTowerPage />
        </SummaryProvider>
      </ShellActionsProvider>
    </MemoryRouter>,
  );
  return { onOpenIntake };
}

describe("ControlTowerPage", () => {
  beforeEach(() => {
    apiMocks.getShipmentSummary.mockResolvedValue({ counts, filters: {}, generated_at: "" });
    apiMocks.getShipmentPage.mockResolvedValue(page());
    apiMocks.exportShipmentsCsv.mockResolvedValue(new Blob(["a,b"], { type: "text/csv" }));
  });

  it("renders the triage counts and the audited rows", async () => {
    renderTower();

    expect(await screen.findByText("SHP-2026-0007")).toBeInTheDocument();
    const tabs = screen.getByRole("tablist");
    const expected = [
      ["All active", "12"],
      ["Missing paperwork", "4"],
      ["Data mismatches", "3"],
      ["Demurrage risk", "2"],
      ["Ready to lodge", "5"],
    ] as const;
    for (const [label, count] of expected) {
      const tab = within(tabs).getByRole("tab", { name: new RegExp(label) });
      expect(within(tab).getByText(count)).toBeInTheDocument();
    }

    expect(screen.getByText("MSKU9048210")).toBeInTheDocument();
    expect(screen.getByText("2d left")).toBeInTheDocument();
    expect(screen.getByText("1 mismatch")).toBeInTheDocument();
    expect(screen.getByText("Blocked")).toBeInTheDocument();
    expect(screen.getByText("Showing 1–1 of 12")).toBeInTheDocument();
    expect(apiMocks.getShipmentPage).toHaveBeenCalledWith(
      expect.objectContaining({ status: "all", page: 1, page_size: 25 }),
      expect.anything(),
    );
  });

  it("refetches the register when a bucket is selected", async () => {
    const user = userEvent.setup();
    renderTower();
    await screen.findByText("SHP-2026-0007");

    await user.click(screen.getByRole("tab", { name: /Missing paperwork/ }));

    await waitFor(() =>
      expect(apiMocks.getShipmentPage).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "missing_paperwork", page: 1 }),
        expect.anything(),
      ),
    );
  });

  it("debounces the search term before querying", async () => {
    const user = userEvent.setup();
    renderTower();
    await screen.findByText("SHP-2026-0007");
    apiMocks.getShipmentPage.mockClear();

    await user.type(screen.getByLabelText("Search shipments"), "MSKU");

    expect(apiMocks.getShipmentPage).not.toHaveBeenCalled();
    await waitFor(
      () =>
        expect(apiMocks.getShipmentPage).toHaveBeenCalledWith(
          expect.objectContaining({ search: "MSKU" }),
          expect.anything(),
        ),
      { timeout: 2000 },
    );
    expect(apiMocks.getShipmentPage).toHaveBeenCalledTimes(1);
  });

  it("surfaces the server error with a working retry", async () => {
    const user = userEvent.setup();
    apiMocks.getShipmentPage.mockRejectedValueOnce(new Error("Authentication credentials were not provided."));
    renderTower();

    expect(await screen.findByText("Authentication credentials were not provided.")).toBeInTheDocument();
    apiMocks.getShipmentPage.mockClear();

    await user.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(apiMocks.getShipmentPage).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("SHP-2026-0007")).toBeInTheDocument();
  });

  it("offers the intake drawer from an empty register", async () => {
    const user = userEvent.setup();
    apiMocks.getShipmentPage.mockResolvedValue(
      page({
        results: [],
        summary: { ...counts, all_active: 0 },
        pagination: { ...page().pagination, count: 0, showing_from: 0, showing_to: 0 },
      }),
    );
    const { onOpenIntake } = renderTower();

    expect(await screen.findByText("No shipment packets yet")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "New shipment packet" }));
    expect(onOpenIntake).toHaveBeenCalledTimes(1);
  });

  it("pages forward and back through the register", async () => {
    const user = userEvent.setup();
    apiMocks.getShipmentPage.mockResolvedValue(
      page({
        pagination: {
          count: 40,
          page: 1,
          page_size: 25,
          total_pages: 2,
          showing_from: 1,
          showing_to: 25,
        },
      }),
    );
    renderTower();
    await screen.findByText("SHP-2026-0007");

    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Next page" }));

    await waitFor(() =>
      expect(apiMocks.getShipmentPage).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2 }),
        expect.anything(),
      ),
    );
  });

  it("exports the filter that is on screen", async () => {
    const user = userEvent.setup();
    renderTower();
    await screen.findByText("SHP-2026-0007");

    await user.click(screen.getByRole("button", { name: "Export CSV" }));

    await waitFor(() =>
      expect(apiMocks.exportShipmentsCsv).toHaveBeenCalledWith(
        expect.objectContaining({ status: "all", search: "" }),
      ),
    );
  });
});
