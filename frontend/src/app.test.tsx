import { StrictMode, type JSX } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ComplianceStatus, Session, Shipment } from "./lib/types";

/**
 * The terminal's own routing, exercised through the real `<App />` rather than a
 * hand-built route tree: a deep link such as /shipments/2/verify has to survive
 * the session check, the shell, and the lazy workbench chunk.
 */
const apiMocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getMe: vi.fn(),
  getImporterClients: vi.fn(),
  getShipmentSummary: vi.fn(),
  getShipment: vi.fn(),
  getComplianceStatus: vi.fn(),
  getLandedCost: vi.fn(),
  getLatestPreflight: vi.fn(),
  signIn: vi.fn(),
}));

vi.mock("./lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/api")>();
  return {
    ...actual,
    getSession: apiMocks.getSession,
    getMe: apiMocks.getMe,
    getImporterClients: apiMocks.getImporterClients,
    getShipmentSummary: apiMocks.getShipmentSummary,
    getShipment: apiMocks.getShipment,
    getComplianceStatus: apiMocks.getComplianceStatus,
    getLandedCost: apiMocks.getLandedCost,
    getLatestPreflight: apiMocks.getLatestPreflight,
    signIn: apiMocks.signIn,
  };
});

const session: Session = {
  authenticated: true,
  user: { id: 1, username: "wafula", email: "wafula@example.co.ke" },
  active_workspace: { id: 2, name: "Nairobi Retail", kra_pin: "P051234567X", role: "owner" },
  workspaces: [{ id: 2, name: "Nairobi Retail", kra_pin: "P051234567X", role: "owner" }],
};

const shipment = {
  id: 2,
  reference: "SHP-2026-0417",
  importer_name: "Nairobi Retail Ltd",
  workspace: 2,
  importer_client: 1,
  bill_or_awb_number: "MSKU9048210",
  transport_mode: "sea",
  incoterm: "FOB",
  port_of_loading: "CNSHA",
  port_of_discharge: "KEMBA",
  ata_date: null,
  free_days_allowed: 4,
  daily_demurrage_rate: null,
  clearance_stage: "packet_received",
  created_at: "2026-12-27T08:00:00Z",
  latest_check: null,
  documents: [
    {
      id: 11,
      shipment: 2,
      document_type: "commercial_invoice",
      original_filename: "invoice.pdf",
      file_hash: "abc",
      uploaded_by: 1,
      uploaded_at: "2026-12-27T08:00:00Z",
      latest_extraction: null,
      verification_status: {},
      field_verifications: [],
    },
  ],
  audit_status: {
    has_check: false,
    mismatch_count: 0,
    unresolved_mismatch_count: 0,
    unresolved_count: 0,
    missing_document_types: [],
    unextractable_document_types: [],
    ready_to_lodge: false,
  },
  free_days: {
    ata_date: null,
    free_days_allowed: 4,
    free_days_remaining: null,
    days_overdue: 0,
    status: "awaiting_ata",
  },
} as unknown as Shipment;

const compliance = {
  shipment_id: 2,
  check_run: null,
  missing_document_checklist: [],
  discrepancies: [],
  unresolved_discrepancy_count: 0,
  unextractable_documents: [],
  ready_for_lodgement: false,
} as ComplianceStatus;

function renderAt(path: string) {
  return render(
    <StrictMode>
      <MemoryRouter initialEntries={[path]}>
        {/* Imported lazily so the api mock is registered first. */}
        <AppUnderTest />
      </MemoryRouter>
    </StrictMode>,
  );
}

let AppUnderTest: () => JSX.Element;

beforeEach(async () => {
  apiMocks.getSession.mockResolvedValue(session);
  apiMocks.getMe.mockResolvedValue({
    ...session,
    profile: { company_name: "Coast Customs Agency", phone: "" },
    plan: "agency",
    usage: { processed_shipments: 0, cycle_start: "2026-12-01", cycle_end: "2027-01-01" },
  });
  apiMocks.getImporterClients.mockResolvedValue([]);
  apiMocks.getShipmentSummary.mockResolvedValue({
    counts: {
      all_active: 1,
      missing_paperwork: 0,
      data_mismatches: 0,
      demurrage_risk: 0,
      ready_to_lodge: 0,
    },
    filters: {},
    generated_at: "2026-12-27T08:00:00Z",
  });
  apiMocks.getShipment.mockImplementation(
    () => new Promise((resolve) => setTimeout(() => resolve(shipment), 10)),
  );
  apiMocks.getComplianceStatus.mockResolvedValue(compliance);
  apiMocks.getLandedCost.mockResolvedValue({ valuation: null });
  apiMocks.getLatestPreflight.mockResolvedValue(null);
  const { App } = await import("./app");
  AppUnderTest = App;
});

describe("deep links", () => {
  it("opens the document workbench straight from /shipments/2/verify", async () => {
    renderAt("/shipments/2/verify");

    expect(await screen.findByLabelText("Discrepancy and field inspector")).toBeInTheDocument();
    expect(screen.getAllByText(/SHP-2026-0417/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Manual Entries" })).toBeInTheDocument();
    expect(apiMocks.getShipment).toHaveBeenCalledWith(2, expect.anything());
  });

  it("says so instead of blanking when the packet does not come back", async () => {
    // The API answered, but with no packet: the shell used to render nothing.
    apiMocks.getShipment.mockResolvedValue(null);
    renderAt("/shipments/2/verify");

    expect(await screen.findByText("Shipment file unavailable")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });

  it("remembers the deep link across a sign-in", async () => {
    const user = userEvent.setup();
    apiMocks.getSession.mockResolvedValue({
      authenticated: false,
      user: null,
      active_workspace: null,
      workspaces: [],
    });
    apiMocks.signIn.mockResolvedValue(session);

    renderAt("/shipments/2/verify");

    // Signed out, the deep link lands on the login screen…
    await user.type(await screen.findByLabelText(/email or username/i), "wafula");
    await user.type(screen.getByLabelText(/password/i), "secret");
    await user.click(screen.getByRole("button", { name: /sign in/i }));

    // …and signing in returns to the page that was asked for, not the register.
    expect(await screen.findByLabelText("Discrepancy and field inspector")).toBeInTheDocument();
    expect(apiMocks.getShipment).toHaveBeenCalledWith(2, expect.anything());
  });
});
