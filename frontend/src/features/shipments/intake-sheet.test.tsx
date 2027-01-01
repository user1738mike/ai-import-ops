import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Shipment, ShipmentDocument } from "../../lib/types";
import { IntakeSheet } from "./intake-sheet";

const apiMocks = vi.hoisted(() => ({
  ingestShipment: vi.fn(),
  getImporterClients: vi.fn(),
  getShipment: vi.fn(),
  getShipmentPage: vi.fn(),
  uploadDocument: vi.fn(),
  reviewField: vi.fn(),
  addManualField: vi.fn(),
  runShipmentCheck: vi.fn(),
  updateShipment: vi.fn(),
}));

vi.mock("../../lib/api", () => ({
  ...apiMocks,
  ApiError: class ApiError extends Error {},
}));

function pdf(name: string) {
  return new File(["%PDF-1.4"], name, { type: "application/pdf" });
}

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
    created_from_inbox: false,
    created_at: "2026-12-18T09:12:00+03:00",
    documents: [],
    latest_check: null,
    audit_status: {
      has_check: true,
      mismatch_count: 0,
      unresolved_mismatch_count: 0,
      unresolved_count: 0,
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

const createdShipment = shipment({ id: 41, reference: "SHP-2026-0041" });

function registerPage(results: Shipment[]) {
  return {
    summary: {
      all_active: results.length,
      missing_paperwork: 0,
      data_mismatches: 0,
      demurrage_risk: 0,
      ready_to_lodge: 0,
    },
    pagination: {
      count: results.length,
      page: 1,
      page_size: 3,
      total_pages: 1,
      showing_from: results.length ? 1 : 0,
      showing_to: results.length,
    },
    filters: {
      search: "",
      status: "all",
      transport_mode: "",
      port_of_discharge: "",
      clearance_stage: "",
      importer_client: "",
    },
    results,
  };
}

describe("IntakeSheet", () => {
  beforeEach(() => {
    apiMocks.getImporterClients.mockResolvedValue([{ id: 3, name: "Nairobi Retail" }]);
    apiMocks.ingestShipment.mockResolvedValue({
      shipment: createdShipment,
      check_run: { id: 1 },
      documents_uploaded: 2,
    });
    apiMocks.getShipmentPage.mockResolvedValue(registerPage([shipment()]));
    apiMocks.getShipment.mockResolvedValue(createdShipment);
    apiMocks.reviewField.mockResolvedValue({ verification: {} });
    apiMocks.addManualField.mockResolvedValue({ verification: {} });
    apiMocks.runShipmentCheck.mockResolvedValue({ id: 1 });
    apiMocks.updateShipment.mockResolvedValue(createdShipment);
  });

  it("files every queued file under its own canonical document type", async () => {
    const user = userEvent.setup();
    const onIngested = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <IntakeSheet onIngested={onIngested} onOpenChange={onOpenChange} open />,
    );

    await user.type(screen.getByLabelText("Importer name"), "Nairobi Retail Ltd");
    await user.upload(screen.getByLabelText(/Choose the packet PDFs/), [
      pdf("commercial_invoice_good.pdf"),
      pdf("packing_list_good.pdf"),
    ]);

    expect(await screen.findByText("commercial_invoice_good.pdf")).toBeInTheDocument();
    expect(screen.getByText("packing_list_good.pdf")).toBeInTheDocument();
    expect(screen.getByText("2/12")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Upload & Extract" }));

    await waitFor(() => expect(apiMocks.ingestShipment).toHaveBeenCalledTimes(1));
    expect(apiMocks.ingestShipment).toHaveBeenCalledWith(
      expect.objectContaining({
        importer_name: "Nairobi Retail Ltd",
        documents: [
          { document_type: "commercial_invoice", file: expect.any(File) },
          { document_type: "packing_list", file: expect.any(File) },
        ],
      }),
    );
    // Upload & Extract files the packet and opens the autofill review;
    // nothing is handed to Verify until the clerk approves.
    expect(await screen.findByText("All required fields extracted. Review and approve.")).toBeInTheDocument();
    expect(onIngested).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Approve & Create Shipment" }));

    await waitFor(() => expect(apiMocks.runShipmentCheck).toHaveBeenCalledWith(createdShipment.id));
    expect(onIngested).toHaveBeenCalledWith(createdShipment);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("reviews extracted fields, records edits, and approves into Verify", async () => {
    const user = userEvent.setup();
    const invoice: ShipmentDocument = {
      id: 11,
      shipment: 41,
      document_type: "commercial_invoice",
      original_filename: "commercial_invoice_good.pdf",
      file_hash: "abc",
      uploaded_at: "2026-12-18T09:12:00+03:00",
      latest_extraction: {
        id: 5,
        extractor_used: "llm",
        fields: {
          weight: {
            value: 1200,
            confidence: 0.92,
            source_snippet: "GW 1200",
            page_number: 1,
            method: "llm",
          },
          hs_code: {
            value: null,
            confidence: 0,
            source_snippet: null,
            page_number: null,
            method: "llm",
          },
        },
        errors: [],
        created_at: "2026-12-18T09:12:01+03:00",
        supplier_layout: null,
        layout_similarity: null,
        needs_review: false,
      },
    };
    const extractedShipment = shipment({ id: 41, documents: [invoice] });
    apiMocks.ingestShipment.mockResolvedValue({
      shipment: extractedShipment,
      check_run: null,
      documents_uploaded: 1,
    });
    apiMocks.getShipment.mockResolvedValue(extractedShipment);
    const onIngested = vi.fn();
    render(<IntakeSheet onIngested={onIngested} onOpenChange={vi.fn()} open />);

    await user.type(screen.getByLabelText("Importer name"), "Nairobi Retail Ltd");
    await user.upload(screen.getByLabelText(/Choose the packet PDFs/), [
      pdf("commercial_invoice_good.pdf"),
    ]);
    await user.click(screen.getByRole("button", { name: "Upload & Extract" }));

    expect(await screen.findByText(/fields could not be extracted/)).toBeInTheDocument();
    expect(screen.getByText("92%")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Preview commercial_invoice_good.pdf page 1/ })).toBeInTheDocument();

    // Back keeps the queue; re-uploading reopens the review without a
    // second ingest.
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByText("commercial_invoice_good.pdf")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Upload & Extract" }));
    await waitFor(() => expect(apiMocks.ingestShipment).toHaveBeenCalledTimes(1));
    expect(apiMocks.getShipment).toHaveBeenCalledWith(41);
    expect(await screen.findByText("1200")).toBeInTheDocument();

    // Edit the extracted weight: the row is marked Edited.
    await user.click(screen.getByRole("button", { name: "Edit Weight" }));
    const weightInput = screen.getByLabelText("Weight for commercial_invoice_good.pdf");
    await user.clear(weightInput);
    await user.type(weightInput, "1250");
    expect(screen.getByText("Edited")).toBeInTheDocument();

    // A field the extractor missed is entered manually.
    const hsInput = screen.getByLabelText("HS Code for commercial_invoice_good.pdf");
    await user.type(hsInput, "0901.21");

    await user.click(screen.getByRole("button", { name: "Approve & Create Shipment" }));

    await waitFor(() => expect(onIngested).toHaveBeenCalledWith(extractedShipment));
    expect(apiMocks.reviewField).toHaveBeenCalledWith(
      11,
      "weight",
      "correct",
      expect.objectContaining({ verified_value: 1250 }),
    );
    expect(apiMocks.addManualField).toHaveBeenCalledWith(
      11,
      expect.objectContaining({ field_name: "hs_code", verified_value: "0901.21" }),
    );
    expect(apiMocks.runShipmentCheck).toHaveBeenCalledWith(41);
  });

  it("refuses a packet with no source file", async () => {
    const user = userEvent.setup();
    render(<IntakeSheet onIngested={vi.fn()} onOpenChange={vi.fn()} open />);

    await user.type(screen.getByLabelText("Importer name"), "Nairobi Retail Ltd");
    await user.click(screen.getByRole("button", { name: "Upload & Extract" }));

    expect(
      await screen.findByText("Add at least one source PDF to create the packet."),
    ).toBeInTheDocument();
    expect(apiMocks.ingestShipment).not.toHaveBeenCalled();
  });

  it("surfaces the server's field error and lets the operator retry", async () => {
    const user = userEvent.setup();
    apiMocks.ingestShipment.mockRejectedValueOnce(
      new Error("document_types: Each canonical document type may appear once per packet."),
    );
    render(<IntakeSheet onIngested={vi.fn()} onOpenChange={vi.fn()} open />);

    await user.type(screen.getByLabelText("Importer name"), "Nairobi Retail Ltd");
    await user.upload(screen.getByLabelText(/Choose the packet PDFs/), [pdf("invoice.pdf")]);
    await user.click(screen.getByRole("button", { name: "Upload & Extract" }));

    expect(
      await screen.findByText(
        "document_types: Each canonical document type may appear once per packet.",
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(apiMocks.ingestShipment).toHaveBeenCalledTimes(2));
  });

  it("removes a queued file", async () => {
    const user = userEvent.setup();
    render(<IntakeSheet onIngested={vi.fn()} onOpenChange={vi.fn()} open />);

    await user.upload(screen.getByLabelText(/Choose the packet PDFs/), [pdf("invoice.pdf")]);
    await screen.findByText("invoice.pdf");
    await user.click(screen.getByRole("button", { name: "Remove invoice.pdf" }));

    expect(screen.queryByText("invoice.pdf")).not.toBeInTheDocument();
    expect(screen.getByText("0/12")).toBeInTheDocument();
  });

  it("asks for an identifier before it suggests an existing shipment", async () => {
    render(<IntakeSheet onIngested={vi.fn()} onOpenChange={vi.fn()} open />);

    expect(
      await screen.findByText(
        /Type the B\/L or AWB number \(or a reference\) above and the register's own shipments are offered here\./,
      ),
    ).toBeInTheDocument();
    expect(apiMocks.getShipmentPage).not.toHaveBeenCalled();
  });

  it("offers the register's own rows once the B/L is typed", async () => {
    const user = userEvent.setup();
    render(<IntakeSheet onIngested={vi.fn()} onOpenChange={vi.fn()} open />);

    await user.type(await screen.findByLabelText("B/L or AWB number"), "MSKU9048210");

    expect(await screen.findByText("SHP-2026-0007")).toBeInTheDocument();
    expect(screen.getByText(/Nairobi Retail Ltd · MSKU9048210/)).toBeInTheDocument();
    expect(apiMocks.getShipmentPage).toHaveBeenCalledWith(
      expect.objectContaining({ search: "MSKU9048210", page_size: 3 }),
      expect.anything(),
    );
  });

  it("says so when nothing carries the identifier", async () => {
    const user = userEvent.setup();
    apiMocks.getShipmentPage.mockResolvedValue(registerPage([]));
    render(<IntakeSheet onIngested={vi.fn()} onOpenChange={vi.fn()} open />);

    await user.type(await screen.findByLabelText("B/L or AWB number"), "MSKU0000000");

    expect(
      await screen.findByText(
        /No shipment carries MSKU0000000 yet — the form below opens a new one\./,
      ),
    ).toBeInTheDocument();
  });

  it("files the queued PDFs on the existing shipment instead of opening a new one", async () => {
    const user = userEvent.setup();
    apiMocks.uploadDocument.mockResolvedValue({});
    const onIngested = vi.fn();
    render(<IntakeSheet onIngested={onIngested} onOpenChange={vi.fn()} open />);

    await user.type(await screen.findByLabelText("B/L or AWB number"), "MSKU9048210");
    await user.upload(screen.getByLabelText(/Choose the packet PDFs/), [pdf("invoice.pdf")]);

    await user.click(await screen.findByRole("button", { name: "Attach documents" }));

    await waitFor(() =>
      expect(apiMocks.uploadDocument).toHaveBeenCalledWith(
        7,
        expect.objectContaining({ document_type: "commercial_invoice" }),
      ),
    );
    expect(apiMocks.ingestShipment).not.toHaveBeenCalled();
    expect(onIngested).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }));
  });

  it("refuses to attach nothing", async () => {
    const user = userEvent.setup();
    render(<IntakeSheet onIngested={vi.fn()} onOpenChange={vi.fn()} open />);

    await user.type(await screen.findByLabelText("B/L or AWB number"), "MSKU9048210");
    await user.click(await screen.findByRole("button", { name: "Attach documents" }));

    expect(
      await screen.findByText("Add the source PDFs before attaching them to an existing shipment."),
    ).toBeInTheDocument();
    expect(apiMocks.uploadDocument).not.toHaveBeenCalled();
  });
});
