import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as api from "../../lib/api";
import type { Session, Shipment } from "../../lib/types";
import { ShipmentsPage } from "./shipments-page";

vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api")>();
  return {
    ...actual,
    createShipment: vi.fn(),
    getImporterClients: vi.fn(),
    getShipments: vi.fn(),
    uploadDocument: vi.fn(),
  };
});

const apiMocks = vi.mocked(api);

afterEach(cleanup);

function shipmentFixture(): Shipment {
  return {
    id: 41,
    reference: "SHP-TEST-41",
    importer_name: "Nairobi Retail Ltd",
    importer_client: null,
    bill_or_awb_number: "BL-TEST-41",
    transport_mode: "sea",
    incoterm: "FOB",
    port_of_loading: "CNSHA",
    port_of_discharge: "KEMBA",
    ata_date: null,
    free_days_allowed: 4,
    daily_demurrage_rate: null,
    clearance_stage: "packet_received",
    created_at: "2026-12-24T09:30:00Z",
    documents: [],
    latest_check: {
      id: 7,
      rules_version: "acd_v1",
      passed: false,
      result: {
        rules_version: "acd_v1",
        checked_at: "2026-12-24T10:00:00Z",
        passed: false,
        field_results: [],
        missing_documents: ["draft_bl"],
        input_documents: {},
        field_values: {},
        failures: [
          {
            code: "missing_document",
            message: "Draft bill of lading is missing",
            documents: ["draft_bl"],
            values: {},
          },
        ],
        unextractable_documents: [],
        extraction_run_ids: {},
      },
      created_at: "2026-12-24T10:00:00Z",
    },
  };
}

const sessionFixture: Session = {
  authenticated: true,
  user: { id: 12, username: "reviewer", email: "reviewer@example.test" },
  active_workspace: { id: 3, name: "Coast Imports" },
  workspaces: [{ id: 3, name: "Coast Imports" }],
};

function renderPage() {
  return render(<MemoryRouter><ShipmentsPage onSessionChange={vi.fn()} session={sessionFixture} /></MemoryRouter>);
}

describe("ShipmentsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.getShipments.mockResolvedValue([]);
    apiMocks.getImporterClients.mockResolvedValue([]);
    apiMocks.createShipment.mockResolvedValue(shipmentFixture());
    apiMocks.uploadDocument.mockResolvedValue({
      id: 93,
      shipment: 41,
      document_type: "commercial_invoice",
      original_filename: "invoice.pdf",
      file_hash: "sha256",
      uploaded_at: "2026-12-24T10:00:00Z",
      latest_extraction: null,
    });
  });

  it("renders shipment and discrepancy data from the API response", async () => {
    apiMocks.getShipments.mockResolvedValue([shipmentFixture()]);

    renderPage();

    const row = await screen.findByRole("row", { name: /SHP-TEST-41/ });
    expect(within(row).getByText("Nairobi Retail Ltd")).toBeInTheDocument();
    expect(within(row).getByText("BL-TEST-41")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Missing Paperwork/ })).toHaveTextContent("1");
  });

  it("creates a shipment and uploads one PDF through the existing endpoints", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText("No shipments uploaded yet");
    await user.click(screen.getByRole("button", { name: "Create shipment packet" }));
    const referenceInput = screen.getByLabelText("Shipment reference");
    const importerInput = screen.getByLabelText("Importer name");
    await user.type(referenceInput, "SHP-NEW-1");
    await user.type(importerInput, "Mombasa Traders");
    expect(referenceInput).toHaveValue("SHP-NEW-1");
    expect(importerInput).toHaveValue("Mombasa Traders");
    const fileInput = screen.getByLabelText<HTMLInputElement>("PDF file for document 1");
    await user.upload(
      fileInput,
      new File(["%PDF-1.4"], "invoice.pdf", { type: "application/pdf" }),
    );
    expect(fileInput.files).toHaveLength(1);
    const form = fileInput.closest("form");
    const invalidFields = Array.from(form?.elements ?? [])
      .filter(
        (element): element is HTMLInputElement =>
          element instanceof HTMLInputElement && !element.validity.valid,
      )
      .map((element) => element.id || element.type);
    expect(form?.checkValidity(), `Invalid form fields: ${invalidFields.join(", ")}`).toBe(true);
    await user.click(screen.getByRole("button", { name: "Create & Process Packet" }));

    await waitFor(() => {
      expect(apiMocks.createShipment).toHaveBeenCalledWith({
        reference: "SHP-NEW-1",
        importer_name: "Mombasa Traders",
        importer_client: null,
        transport_mode: "sea",
        incoterm: "FOB",
      });
      expect(apiMocks.uploadDocument).toHaveBeenCalledWith(41, {
        document_type: "commercial_invoice",
        file: expect.objectContaining({ name: "invoice.pdf" }),
      });
    });
  });

  it("shows API failures and retries the shipment request", async () => {
    const user = userEvent.setup();
    apiMocks.getShipments
      .mockRejectedValueOnce(new api.ApiError("Database unavailable", 503))
      .mockResolvedValueOnce([]);

    renderPage();

    expect(await screen.findByRole("alert")).toHaveTextContent("Database unavailable");
    await user.click(screen.getByRole("button", { name: "Retry" }));

    await screen.findByText("No shipments uploaded yet");
    expect(apiMocks.getShipments).toHaveBeenCalledTimes(2);
  });
});
