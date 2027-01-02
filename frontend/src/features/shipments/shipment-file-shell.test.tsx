import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PreflightReport, Shipment } from "../../lib/types";

const api = vi.hoisted(() => ({
  getShipment: vi.fn(),
  getComplianceStatus: vi.fn(),
  getLandedCost: vi.fn(),
  getLatestPreflight: vi.fn(),
  runPreflight: vi.fn(),
  runComplianceCheck: vi.fn(),
  uploadDocument: vi.fn(),
  getExportPack: vi.fn(),
  downloadExportPack: vi.fn(),
  downloadPreflightReport: vi.fn(),
  createClientLink: vi.fn(),
  getImporterClients: vi.fn(),
  createImporterClient: vi.fn(),
  updateShipment: vi.fn(),
  revokeClientLink: vi.fn(),
  rotateClientLink: vi.fn(),
}));

vi.mock("../../lib/api", () => ({ ...api, ApiError: class ApiError extends Error {} }));

const shipment = {
  id: 7,
  reference: "SHP-2026-0417",
  importer_name: "Nairobi Retail Ltd",
  workspace: 1,
  importer_client: 1,
  bill_or_awb_number: "MSKU9048211",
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
  client_link: null,
  documents: [],
  audit_status: {
    has_check: true,
    mismatch_count: 0,
    unresolved_mismatch_count: 0,
    unresolved_count: 0,
    missing_document_types: [],
    unextractable_document_types: [],
    ready_to_lodge: true,
  },
  free_days: {
    ata_date: null,
    free_days_allowed: 4,
    free_days_remaining: null,
    days_overdue: 0,
    status: "awaiting_ata",
  },
} as unknown as Shipment;

const status = {
  shipment_id: 7,
  check_run: { id: 1, rules_version: "acd_v1", passed: true },
  missing_document_checklist: [],
  discrepancies: [],
  unresolved_discrepancy_count: 0,
  unextractable_documents: [],
  ready_for_lodgement: true,
};

function report(overrides: Partial<PreflightReport> = {}): PreflightReport {
  return {
    id: 3,
    shipment_id: 7,
    reference: "SHP-2026-0417",
    overall_status: "clear",
    rules_version: "kra_preflight_v1",
    created_at: "2026-12-29T10:00:00Z",
    created_by: "wafula",
    counts: { blockers: 0, warnings: 0, info: 1 },
    checks: [
      {
        key: "hs_code_in_cet",
        label: "HS code is ten digits and carried by the EAC CET tariff",
        status: "pass",
        findings: 1,
        detail: "1 declared HS code(s) are ten digits.",
      },
    ],
    blockers: [],
    warnings: [],
    info: [
      {
        check: "hs_code_in_cet",
        severity: "info",
        message: "1 declared HS code(s) are ten digits.",
        document_type: "commercial_invoice",
        field_name: "hs_code",
        page_number: 2,
        value: "8537100000",
        skipped: false,
      },
    ],
    ...overrides,
  };
}

const blocked = report({
  overall_status: "blocked",
  counts: { blockers: 1, warnings: 0, info: 0 },
  blockers: [
    {
      check: "container_iso6346",
      severity: "blocker",
      message: "Container number MSKU9048210 fails the ISO 6346 checksum.",
      document_type: "bill_of_lading",
      field_name: "container_number",
      page_number: 1,
      value: "MSKU9048210",
      skipped: false,
    },
  ],
  info: [],
});

async function renderShell() {
  const { ShipmentFileShell } = await import("./shipment-file-shell");
  render(
    <MemoryRouter initialEntries={["/shipments/7/verify"]}>
      <Routes>
        <Route element={<ShipmentFileShell />} path="/shipments/:shipmentId">
          <Route element={<p>workbench</p>} path="verify" />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByText("SHP-2026-0417");
}

describe("the KRA pre-flight in the shipment header", () => {
  beforeEach(() => {
    api.getShipment.mockResolvedValue(shipment);
    api.getComplianceStatus.mockResolvedValue(status);
    api.getLandedCost.mockResolvedValue({ valuation: null });
    api.getLatestPreflight.mockResolvedValue(null);
    api.runPreflight.mockReset();
  });

  it("says the pre-flight has not run instead of claiming a verdict", async () => {
    await renderShell();

    const pill = await screen.findByRole("button", {
      name: "Open the KRA pre-flight report",
    });
    expect(within(pill).getByText("Pre-flight: not run")).toBeInTheDocument();

    // The pill is the way back to the last report, and with none it says so.
    await userEvent.click(pill);
    expect(
      await screen.findByText(/No pre-flight has run for this file/),
    ).toBeInTheDocument();
  });

  it("shows the latest verdict and opens the report from the pill", async () => {
    api.getLatestPreflight.mockResolvedValue(blocked);
    await renderShell();

    const pill = await screen.findByRole("button", {
      name: "Open the KRA pre-flight report",
    });
    expect(within(pill).getByText("Pre-flight: Blocked")).toBeInTheDocument();

    await userEvent.click(pill);
    expect(
      await screen.findByText("Container number MSKU9048210 fails the ISO 6346 checksum."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/All clear — no blockers/)).toBeNull();
  });

  it("runs the pre-flight from the header and reports all clear", async () => {
    // The refresh that follows a run re-reads the saved report, as the server
    // holds it: the dialog must stay open on the verdict just produced.
    api.runPreflight.mockResolvedValue(report());
    api.getLatestPreflight.mockResolvedValue(report());
    await renderShell();

    await userEvent.click(
      await screen.findByRole("button", { name: "Run the KRA pre-flight" }),
    );

    expect(api.runPreflight).toHaveBeenCalledWith(7);
    expect(await screen.findByText(/All clear — no blockers/)).toBeInTheDocument();
    await waitFor(() =>
      expect(api.getShipment).toHaveBeenCalledTimes(2),
    );
  });

  it("keeps the button disabled while the checks run", async () => {
    let release: (value: PreflightReport) => void = () => {};
    api.runPreflight.mockImplementation(
      () => new Promise<PreflightReport>((resolve) => (release = resolve)),
    );
    await renderShell();

    const button = await screen.findByRole("button", { name: "Run the KRA pre-flight" });
    await userEvent.click(button);

    await waitFor(() => expect(button).toBeDisabled());
    release(report());
    await waitFor(() => expect(button).not.toBeDisabled());
  });
});

describe("editing shipment metadata from the header", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    api.getShipment.mockResolvedValue(shipment);
    api.getComplianceStatus.mockResolvedValue(status);
    api.getLandedCost.mockResolvedValue({ valuation: null });
    api.getLatestPreflight.mockResolvedValue(report());
    api.getImporterClients
      .mockReset()
      .mockResolvedValue([
        { id: 1, name: "Nairobi Retail Ltd", tax_id: "P051234567X" },
      ]);
    api.updateShipment
      .mockReset()
      .mockResolvedValue({ ...shipment, bill_or_awb_number: "MSKU9999999" });
  });

  it("opens Edit shipment pre-filled and stales a run pre-flight on save", async () => {
    const user = userEvent.setup();
    await renderShell();

    const pill = await screen.findByRole("button", {
      name: "Open the KRA pre-flight report",
    });
    expect(within(pill).getByText("Pre-flight: Clear")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: /Edit shipment/ }),
    );

    const billInput = await screen.findByLabelText("B/L or AWB number");
    expect(billInput).toHaveValue("MSKU9048211");
    await user.clear(billInput);
    await user.type(billInput, "MSKU9999999");
    await user.click(screen.getByRole("button", { name: "Save shipment" }));

    await waitFor(() =>
      expect(api.updateShipment).toHaveBeenCalledWith(7, {
        bill_or_awb_number: "MSKU9999999",
      }),
    );
    expect(
      await within(pill).findByText("Pre-flight: Stale — run again"),
    ).toBeInTheDocument();
    expect(
      window.sessionStorage.getItem("shipment-preflight-stale:7"),
    ).toBe("1");
  });
});

describe("a missing required document in the shipment header", () => {
  beforeEach(() => {
    api.getShipment.mockResolvedValue({
      ...shipment,
      audit_status: {
        ...shipment.audit_status,
        missing_document_types: ["packing_list"],
        ready_to_lodge: false,
      },
    });
    api.getComplianceStatus.mockResolvedValue({
      ...status,
      missing_document_checklist: [
        { document_type: "commercial_invoice", uploaded: true, missing: false },
        { document_type: "packing_list", uploaded: false, missing: true },
      ],
      ready_for_lodgement: false,
    });
    api.getLandedCost.mockResolvedValue({ valuation: null });
    api.getLatestPreflight.mockResolvedValue(null);
  });

  it("shows the missing count and opens upload with that type selected", async () => {
    const user = userEvent.setup();
    await renderShell();

    expect(
      screen.getByRole("link", { name: /Document audit/ }),
    ).toHaveTextContent("1 missing");
    expect(await screen.findByText("missing document")).toBeInTheDocument();

    await user.click(
      await screen.findByRole("button", { name: "Upload missing" }),
    );

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Add document")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Document type")).toHaveTextContent(
      "Packing list",
    );
  });
});

describe("a pre-flight row that cites a page", () => {
  beforeEach(() => {
    api.getShipment.mockResolvedValue(shipment);
    api.getComplianceStatus.mockResolvedValue(status);
    api.getLandedCost.mockResolvedValue({ valuation: null });
    api.getLatestPreflight.mockResolvedValue(blocked);
  });

  it("closes the report and hands the jump to the workbench", async () => {
    await renderShell();

    await userEvent.click(
      await screen.findByRole("button", { name: "Open the KRA pre-flight report" }),
    );
    await userEvent.click(
      await screen.findByRole("button", {
        name: "Open page 1 and highlight the field",
      }),
    );

    await waitFor(() =>
      expect(screen.queryByText(/KRA pre-flight report/)).toBeNull(),
    );
  });

  it("downloads the report the server holds", async () => {
    api.downloadPreflightReport.mockResolvedValue(new Blob(["{}"]));
    URL.createObjectURL = vi.fn(() => "blob:report");
    URL.revokeObjectURL = vi.fn();
    await renderShell();

    await userEvent.click(
      await screen.findByRole("button", { name: "Open the KRA pre-flight report" }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Download pre-flight report" }),
    );

    await waitFor(() => expect(api.downloadPreflightReport).toHaveBeenCalledWith(7));
  });
});
