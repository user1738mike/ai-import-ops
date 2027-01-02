import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ComplianceStatus,
  Discrepancy,
  DiscrepancyRecommendation,
  Shipment,
} from "../../lib/types";

const api = vi.hoisted(() => ({
  getDiscrepancyRecommendation: vi.fn(),
  flagDiscrepancyPattern: vi.fn(),
  resolveDiscrepancy: vi.fn(),
  reviewField: vi.fn(),
  addManualField: vi.fn(),
  deleteDocument: vi.fn(),
  markDocumentLayout: vi.fn(),
  runComplianceCheck: vi.fn(),
}));

vi.mock("../../lib/api", () => ({
  ...api,
  ApiError: class ApiError extends Error {
    status: number;

    constructor(message: string, status: number) {
      super(message);
      this.name = "ApiError";
      this.status = status;
    }
  },
}));

import { ApiError } from "../../lib/api";

/**
 * The source pane is the only part of the workbench that can fail on its own.
 * These stubs make it fail on demand so the screen around it can be checked.
 */
const viewer = vi.hoisted(() => ({ mounts: 0, failOnMounts: 1, throwOnMounts: 0 }));

vi.mock("../../components/pdf/source-pdf", () => {
  function StubViewer({ onError }: { onError: (message: string) => void }) {
    const [failed, setFailed] = useState(false);
    // Reports the failure from an effect, like a real viewer does after its
    // first commit — the ordering that used to wipe the message.
    useEffect(() => {
      viewer.mounts += 1;
      // A viewer that *throws* is not the same failure as a viewer that reports
      // one: react-pdf throws from inside <Document>, and before the pane
      // boundary that took the whole workbench down with it.
      if (viewer.mounts <= viewer.throwOnMounts) {
        throw new Error("Cannot read properties of undefined (reading 'withResolvers')");
      }
      if (viewer.mounts <= viewer.failOnMounts) {
        setFailed(true);
        onError("Invalid PDF structure.");
      }
    }, [onError]);
    return <p>{failed ? "The viewer gave up." : "Viewer ready."}</p>;
  }

  return { default: StubViewer };
});

const shipment = {
  id: 7,
  reference: "SHP-2026-0417",
  importer_name: "Nairobi Retail Ltd",
  workspace: 1,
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
      shipment: 7,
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

const status = {
  shipment_id: 7,
  check_run: null,
  missing_document_checklist: [],
  discrepancies: [],
  unresolved_discrepancy_count: 0,
  unextractable_documents: [],
  ready_for_lodgement: false,
} as ComplianceStatus;

async function renderWorkbench(
  overrides: {
    status?: ComplianceStatus;
    shipment?: Shipment;
    refresh?: () => void;
    preflightFocus?: { documentType: string; fieldName: string; pageNumber: number; nonce: number } | null;
  } = {},
) {
  const { VerifyPage } = await import("./verify-page");
  const { ToastProvider } = await import("../../components/ui/toast");
  render(
    <ToastProvider>
    <MemoryRouter initialEntries={["/shipments/7/verify"]}>
      <Routes>
        <Route
          element={
            <Outlet
              context={{
                shipment: overrides.shipment ?? shipment,
                status: overrides.status ?? status,
                valuation: null,
                refresh: overrides.refresh ?? (() => {}),
                openUpload: () => {},
                preflightFocus: overrides.preflightFocus ?? null,
              }}
            />
          }
          path="/shipments/7"
        >
          <Route element={<VerifyPage />} path="verify" />
        </Route>
      </Routes>
    </MemoryRouter>
    </ToastProvider>,
  );
}

describe("VerifyPage when the source viewer fails", () => {
  beforeEach(() => {
    viewer.mounts = 0;
    viewer.failOnMounts = 1;
    viewer.throwOnMounts = 0;
  });

  it("explains the empty pane instead of leaving it blank", async () => {
    await renderWorkbench();

    // The pane must say something, name the cause, and offer both ways out.
    expect(
      await screen.findByText("The source PDF could not be displayed", {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(screen.getByText("Invalid PDF structure.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the raw file" })).toHaveAttribute(
      "href",
      "/api/documents/11/file/",
    );

    // The audit column is the reason the reviewer is here: it stays.
    expect(screen.getByLabelText("Discrepancy and field inspector")).toBeInTheDocument();
  });

  it("re-creates the viewer when the reviewer asks for another try", async () => {
    const user = userEvent.setup();
    await renderWorkbench();

    // The viewer is lazy, so its first failure arrives a tick after first paint.
    const retry = await screen.findByRole(
      "button",
      { name: "Try the viewer again" },
      { timeout: 3000 },
    );
    await user.click(retry);

    expect(await screen.findByText("Viewer ready.")).toBeInTheDocument();
    expect(screen.queryByText("The source PDF could not be displayed")).toBeNull();
    await waitFor(() => expect(viewer.mounts).toBe(2));
  });

  it("keeps the workbench when the viewer throws instead of reporting", async () => {
    console.error = vi.fn();
    viewer.failOnMounts = 0;
    viewer.throwOnMounts = 1;
    await renderWorkbench();

    // The pane says what happened…
    expect(
      await screen.findByText("The PDF viewer hit an error", {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Cannot read properties of undefined (reading 'withResolvers')"),
    ).toBeInTheDocument();

    // …and the audit column, the reason the clerk is here, is untouched.
    expect(screen.getByLabelText("Discrepancy and field inspector")).toBeInTheDocument();
    expect(screen.queryByText("The terminal stopped before it could draw this screen")).toBeNull();
  });
});

const conflict: Discrepancy = {
  finding_key: "key-value",
  code: "mismatch",
  field_name: "value",
  documents: ["commercial_invoice", "bill_of_lading"],
  message: "value differs: 100.00 vs 101.00",
  values: { commercial_invoice: "100.00", bill_of_lading: "101.00" },
  severity: "error",
  resolvable: true,
  unresolved: true,
  resolution: null,
};

const conflictStatus = {
  ...status,
  check_run: { id: 1, rules_version: "acd_v1", passed: false },
  discrepancies: [conflict],
  unresolved_discrepancy_count: 1,
} as unknown as ComplianceStatus;

function recommendation(overrides: Partial<DiscrepancyRecommendation> = {}): DiscrepancyRecommendation {
  return {
    finding_key: "key-value",
    field_name: "value",
    documents: ["commercial_invoice", "bill_of_lading"],
    recommended_document_type: "bill_of_lading",
    confidence: "0.76",
    reasons: [
      "Bill of lading has been the kept source for value 6 times for Nairobi Retail Ltd.",
      "Commercial invoice fails 1 internal check against 0 for Bill of lading.",
    ],
    weaker_document: "commercial_invoice",
    sample_count: 6,
    min_samples: 5,
    pattern: null,
    consistency: {},
    generated_at: "2026-12-29T10:00:00Z",
    ...overrides,
  };
}

describe("the discrepancy card and the copilot", () => {
  beforeEach(() => {
    api.getDiscrepancyRecommendation.mockReset();
    api.flagDiscrepancyPattern.mockReset();
    api.resolveDiscrepancy.mockReset();
    viewer.mounts = 0;
    viewer.failOnMounts = 0;
  });

  it("leads with the recommended document and keeps the other side secondary", async () => {
    const user = userEvent.setup();
    api.getDiscrepancyRecommendation.mockResolvedValue(recommendation());
    api.resolveDiscrepancy.mockResolvedValue({ resolution: { accepted_document: "bill_of_lading" } });
    await renderWorkbench({ status: conflictStatus });

    const primary = await screen.findByRole("button", {
      name: /Accept Bill of lading \(recommended\)/,
    });
    expect(primary).toBeInTheDocument();
    expect(screen.getByText("0.76")).toBeInTheDocument();
    // The losing side is still one click away, as the secondary action.
    expect(screen.getByRole("button", { name: "Accept Commercial invoice" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Override" })).toBeInTheDocument();

    await user.click(primary);

    await waitFor(() =>
      expect(api.resolveDiscrepancy).toHaveBeenCalledWith(7, "key-value", {
        accept: "recommended",
      }),
    );
    // The toast says what was accepted, because the card itself disappears.
    expect(await screen.findByText("Accepted Bill of lading as recommended")).toBeInTheDocument();
  });

  it("explains the recommendation, including which document is weaker", async () => {
    const user = userEvent.setup();
    api.getDiscrepancyRecommendation.mockResolvedValue(recommendation());
    await renderWorkbench({ status: conflictStatus });

    await user.click(await screen.findByRole("button", { name: "Why this recommendation?" }));

    const panel = screen.getByText("Weaker document:").closest("div")!;
    expect(
      within(panel).getByText(/Bill of lading has been the kept source for value 6 times/),
    ).toBeInTheDocument();
    expect(within(panel).getByText(/fails 1 internal check/)).toBeInTheDocument();
    expect(within(panel).getByText("Commercial invoice")).toBeInTheDocument();
  });

  it("falls back to the two sources when the sample count is too low", async () => {
    api.getDiscrepancyRecommendation.mockResolvedValue(
      recommendation({
        recommended_document_type: null,
        confidence: "0.00",
        sample_count: 2,
        reasons: ["Bill of lading has been kept 2 times before.", "That is below the 5..."],
      }),
    );
    await renderWorkbench({ status: conflictStatus });

    expect(
      await screen.findByText("No recommendation available — sample count too low."),
    ).toBeInTheDocument();
    expect(screen.getByText("(2 of 5)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Accept Commercial invoice" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Accept Bill of lading" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /\(recommended\)/ })).toBeNull();
  });

  it("says so when the recommendation itself cannot be loaded", async () => {
    api.getDiscrepancyRecommendation.mockRejectedValue(new Error("copilot timed out"));
    await renderWorkbench({ status: conflictStatus });

    expect(await screen.findByText(/Recommendation unavailable: copilot timed out/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    // The clerk can still settle the conflict by hand.
    expect(screen.getByRole("button", { name: "Accept Commercial invoice" })).toBeInTheDocument();
  });

  it("records a pattern flag and reports the new sample count", async () => {
    const user = userEvent.setup();
    api.getDiscrepancyRecommendation.mockResolvedValue(recommendation());
    api.flagDiscrepancyPattern.mockResolvedValue({
      flag: {
        id: 1,
        finding_key: "key-value",
        field_name: "value",
        documents: ["commercial_invoice", "bill_of_lading"],
        correct_document_type: "commercial_invoice",
        recommended_document_type: "bill_of_lading",
        agreed: false,
        note: "The B/L carried the old price.",
        flagged_by_username: "clerk",
        flagged_at: "2026-12-29T10:05:00Z",
      },
      pattern_entry: {
        id: 9,
        importer_name: "Nairobi Retail Ltd",
        supplier_name: "",
        hs_code: "",
        field_name: "value",
        document_type: "bill_of_lading",
        usually_correct_document_type: "commercial_invoice",
        sample_count: 3,
        disagreement_count: 0,
        confidence: "0.60",
        last_seen_at: "2026-12-29T10:05:00Z",
      },
      recommendation: recommendation({ recommended_document_type: null, confidence: "0.00" }),
    });
    await renderWorkbench({ status: conflictStatus });

    await user.click(await screen.findByRole("button", { name: "Flag as pattern" }));
    // The clerk disagrees with the copilot, so the other side starts selected.
    expect(screen.getByRole("button", { name: "Flag Commercial invoice as correct" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.type(
      screen.getByPlaceholderText("What did you see? (optional)"),
      "The B/L carried the old price.",
    );
    await user.click(screen.getByRole("button", { name: "Save pattern" }));

    await waitFor(() =>
      expect(api.flagDiscrepancyPattern).toHaveBeenCalledWith(7, "key-value", {
        correct_document_type: "commercial_invoice",
        note: "The B/L carried the old price.",
      }),
    );
    expect(
      await screen.findByText("Pattern recorded: Commercial invoice"),
    ).toBeInTheDocument();
    expect(screen.getByText(/3 recorded decisions now favour it/)).toBeInTheDocument();
    // The panel closes and the fresh answer is shown in place.
    expect(screen.queryByRole("button", { name: "Save pattern" })).toBeNull();
    expect(
      await screen.findByText("No recommendation available — sample count too low."),
    ).toBeInTheDocument();
  });
});

describe("deleting the document on screen", () => {
  const deletion = {
    document_id: 11,
    document_type: "commercial_invoice" as const,
    document_type_label: "Commercial invoice",
    original_filename: "invoice.pdf",
    file_hash: "abc",
    uploaded_by_username: "wafula",
    uploaded_at: "2026-12-27T08:00:00Z",
    deleted_by_username: "wafula",
    deleted_at: "2026-12-29T11:00:00Z",
  };

  beforeEach(() => {
    viewer.mounts = 0;
    viewer.failOnMounts = 0;
    viewer.throwOnMounts = 0;
    api.deleteDocument.mockReset();
    api.runComplianceCheck.mockReset();
    api.deleteDocument.mockResolvedValue(undefined);
    api.runComplianceCheck.mockResolvedValue(undefined);
  });

  it("asks before removing anything", async () => {
    const user = userEvent.setup();
    const refresh = vi.fn();
    await renderWorkbench({ refresh });

    await user.click(screen.getByRole("button", { name: "Delete Commercial invoice" }));

    expect(await screen.findByText("Delete this document?")).toBeInTheDocument();
    expect(
      within(screen.getByRole("alertdialog")).getByText("invoice.pdf"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/extracted data will be permanently removed/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/cannot be undone/i)).toBeInTheDocument();
    expect(api.deleteDocument).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(screen.queryByText("Delete this document?")).toBeNull(),
    );
    expect(api.deleteDocument).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("deletes a document that is not on screen from its own row", async () => {
    const user = userEvent.setup();
    const secondDocument = {
      ...shipment.documents[0],
      id: 12,
      document_type: "packing_list",
      original_filename: "packing.pdf",
    };
    const twoDocumentShipment = {
      ...shipment,
      documents: [shipment.documents[0], secondDocument],
    } as unknown as Shipment;
    api.deleteDocument.mockResolvedValue(undefined);
    await renderWorkbench({ shipment: twoDocumentShipment });

    const invoiceTab = screen.getByRole("button", { name: "Commercial invoice" });
    expect(invoiceTab).toHaveAttribute("aria-pressed", "true");

    await user.click(
      screen.getByRole("button", { name: "Delete Packing list document packing.pdf" }),
    );

    expect(await screen.findByText("Delete this document?")).toBeInTheDocument();
    expect(screen.getByText("packing.pdf")).toBeInTheDocument();
    expect(api.deleteDocument).not.toHaveBeenCalled();
    expect(invoiceTab).toHaveAttribute("aria-pressed", "true");

    await user.click(await screen.findByRole("button", { name: "Delete Document" }));

    await waitFor(() => expect(api.deleteDocument).toHaveBeenCalledWith(12));
    await waitFor(() => expect(api.runComplianceCheck).toHaveBeenCalledWith(7));
    expect(await screen.findByText("Document deleted")).toBeInTheDocument();
    // Deleting a background document must not yank the reviewer off the
    // document they were reading.
    expect(invoiceTab).toHaveAttribute("aria-pressed", "true");
  });

  it("removes the file, re-runs the audit and refreshes the packet", async () => {
    const user = userEvent.setup();
    const refresh = vi.fn();
    await renderWorkbench({ refresh });

    await user.click(screen.getByRole("button", { name: "Delete Commercial invoice" }));
    await user.click(await screen.findByRole("button", { name: "Delete Document" }));

    await waitFor(() => expect(api.deleteDocument).toHaveBeenCalledWith(11));
    await waitFor(() => expect(api.runComplianceCheck).toHaveBeenCalledWith(7));
    expect(refresh).toHaveBeenCalled();
    expect(await screen.findByText("Document deleted")).toBeInTheDocument();
  });

  it("keeps the document and explains itself when the server refuses", async () => {
    const user = userEvent.setup();
    const refresh = vi.fn();
    api.deleteDocument.mockRejectedValue(
      new ApiError(
        "This shipment is already at \u201cEntry lodged\u201d, so its source documents stay on file. Upload the corrected document instead.",
        409,
      ),
    );
    await renderWorkbench({ refresh });

    await user.click(screen.getByRole("button", { name: "Delete Commercial invoice" }));
    await user.click(await screen.findByRole("button", { name: "Delete Document" }));

    expect(await screen.findByText("Document locked")).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("Entry lodged");
    // Nothing downstream ran: the audit still describes the document that is still here.
    expect(api.runComplianceCheck).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Delete Document" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByText("Delete this document?")).toBeNull());
  });

  it("shows the permission toast when deletion is forbidden", async () => {
    const user = userEvent.setup();
    api.deleteDocument.mockRejectedValue(
      new ApiError("You do not have permission to delete this document.", 403),
    );
    await renderWorkbench();

    await user.click(screen.getByRole("button", { name: "Delete Commercial invoice" }));
    await user.click(await screen.findByRole("button", { name: "Delete Document" }));

    expect(
      await screen.findByText("You do not have permission to delete this document"),
    ).toBeInTheDocument();
    expect(api.runComplianceCheck).not.toHaveBeenCalled();
  });

  it("opens the same confirmation from the Field Inspector header", async () => {
    const user = userEvent.setup();
    await renderWorkbench();

    await user.click(
      screen.getByRole("button", {
        name: "Delete Commercial invoice from Field Inspector",
      }),
    );

    expect(await screen.findByText("Delete this document?")).toBeInTheDocument();
    expect(api.deleteDocument).not.toHaveBeenCalled();
  });

  it("opens deletion with D while a document tab is focused", async () => {
    const user = userEvent.setup();
    await renderWorkbench();

    const tab = screen.getByRole("button", { name: "Commercial invoice" });
    tab.focus();
    await user.keyboard("d");

    expect(await screen.findByText("Delete this document?")).toBeInTheDocument();
    expect(api.deleteDocument).not.toHaveBeenCalled();
  });

  it("is not offered once the entry is lodged", async () => {
    await renderWorkbench({
      shipment: { ...shipment, clearance_stage: "entry_lodged" } as Shipment,
    });

    const button = screen.getByRole("button", { name: "Delete Commercial invoice" });

    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", "A lodged entry keeps its source documents");
  });

  it("keeps the removal in the audit trail", async () => {
    await renderWorkbench({
      shipment: { ...shipment, document_deletions: [deletion] } as unknown as Shipment,
    });

    expect(await screen.findByText(/file removed from the packet/)).toBeInTheDocument();
    expect(screen.getByText("Commercial invoice · invoice.pdf")).toBeInTheDocument();
    expect(screen.getByText("1 event")).toBeInTheDocument();
  });
});

describe("a pre-flight row that points at a field", () => {
  beforeEach(() => {
    viewer.mounts = 0;
    viewer.failOnMounts = 0;
    viewer.throwOnMounts = 0;
  });

  it("moves the viewer to the cited page and pins the cited field", async () => {
    const cited = {
      ...shipment,
      documents: [
        {
          ...shipment.documents[0],
          latest_extraction: {
            id: 5,
            document: 11,
            rules_version: "extraction_v1",
            extractor: "fallback",
            created_at: "2026-12-27T08:00:00Z",
            fields: {
              hs_code: {
                value: "8537100000",
                confidence: 0.93,
                source_snippet: "HS 8537100000",
                page_number: 3,
              },
            },
          },
        },
      ],
    } as unknown as Shipment;
    await renderWorkbench({
      shipment: cited,
      preflightFocus: {
        documentType: "commercial_invoice",
        fieldName: "hs_code",
        pageNumber: 3,
        nonce: 1,
      },
    });

    // The pin is the workbench's own record of the jump…
    expect(await screen.findByText("Pinned: hs code · Page 3")).toBeInTheDocument();
    // …and the toolbar agrees the viewer moved.
    expect(screen.getByLabelText("Discrepancy and field inspector")).toBeInTheDocument();
  });
});

describe("supplier layout badge and mark action", () => {
  beforeEach(() => {
    viewer.mounts = 0;
    viewer.failOnMounts = 0;
    viewer.throwOnMounts = 0;
    api.markDocumentLayout.mockResolvedValue({
      id: 3,
      supplier_name: "Shenzhen Exports Ltd",
      document_type: "commercial_invoice",
      document_type_label: "Commercial invoice",
      sample_count: 1,
      confidence: "1.0000",
      last_seen_at: "2026-12-29T08:00:00Z",
      created_at: "2026-12-29T08:00:00Z",
      updated_at: "2026-12-29T08:00:00Z",
    });
  });

  function shipmentWithExtraction(extraction: Record<string, unknown>) {
    return {
      ...shipment,
      documents: [
        {
          ...shipment.documents[0],
          latest_extraction: {
            id: 9,
            extractor_used: "fallback",
            errors: [],
            created_at: "2026-12-27T08:00:00Z",
            fields: {
              hs_code: {
                value: "8471500000",
                confidence: 0.5,
                source_snippet: "HS Code: 8471500000",
                page_number: 1,
              },
            },
            ...extraction,
          },
        },
      ],
    } as unknown as Shipment;
  }

  it("badges a document whose extraction used a learned layout", async () => {
    await renderWorkbench({
      shipment: shipmentWithExtraction({
        supplier_layout: {
          id: 3,
          supplier_name: "Shenzhen Exports Ltd",
          document_type: "commercial_invoice",
          sample_count: 6,
        },
        layout_similarity: "1.0000",
        needs_review: false,
      }),
    });

    expect(
      await screen.findByText(
        /This layout matches 6 prior invoices from Shenzhen Exports Ltd/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Mark as new supplier layout" }),
    ).not.toBeInTheDocument();
  });

  it("offers to mark an unsure extraction as a new supplier layout", async () => {
    const user = userEvent.setup();
    const refresh = vi.fn();
    await renderWorkbench({
      refresh,
      shipment: shipmentWithExtraction({
        supplier_layout: null,
        layout_similarity: null,
        needs_review: true,
      }),
    });

    const markButton = await screen.findByRole("button", {
      name: "Mark as new supplier layout",
    });
    await user.click(markButton);

    await waitFor(() => expect(api.markDocumentLayout).toHaveBeenCalledWith(11));
    expect(await screen.findByText("Supplier layout marked")).toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
  });
});

describe("a corrected field value", () => {
  it("shows the newest verified value even when verifications arrive newest-first", async () => {
    const corrected = JSON.parse(JSON.stringify(shipment)) as Shipment;
    const document = corrected.documents[0]!;
    document.latest_extraction = {
      id: 5,
      extractor_used: "llm",
      fields: {
        value: {
          value: "200",
          confidence: 0.99,
          source_snippet: "Total: 200 USD",
          page_number: 1,
          method: "llm",
        },
      },
      errors: [],
      created_at: "2026-12-27T08:00:00Z",
      supplier_layout: null,
      layout_similarity: null,
      needs_review: false,
    };
    // Newest first on purpose: the row must pick by reviewed_at/id, not by
    // taking the array's last element (which is the older confirm here).
    document.field_verifications = [
      {
        id: 100,
        field_name: "value",
        status: "overridden",
        unit: "",
        extracted_value: "200",
        verified_value: "50000.00",
        reviewed_by: 1,
        reviewed_by_username: "clerk",
        reviewed_at: "2026-12-27T09:00:00Z",
        reason: "Invoice total is 50000.00.",
        source_page_number: null,
        source_snippet: "",
      },
      {
        id: 90,
        field_name: "value",
        status: "confirmed",
        unit: "",
        extracted_value: "200",
        verified_value: "200",
        reviewed_by: 1,
        reviewed_by_username: "clerk",
        reviewed_at: "2026-12-27T08:30:00Z",
        reason: "",
        source_page_number: 1,
        source_snippet: "Total: 200 USD",
      },
    ];
    document.verification_status = { value: "overridden" };

    await renderWorkbench({ shipment: corrected });

    expect(await screen.findByText("50000.00")).toBeInTheDocument();
    expect(screen.queryByText("200")).not.toBeInTheDocument();
    expect(screen.getByText("Overridden")).toBeInTheDocument();
  });
});
