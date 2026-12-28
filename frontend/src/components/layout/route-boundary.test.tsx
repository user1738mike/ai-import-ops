import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ComplianceStatus, Shipment } from "../../lib/types";
import { RouteBoundary, RouteLoadError, loadRoute } from "./route-boundary";

describe("loadRoute", () => {
  it("retries once before failing, so a rebuilt module graph still loads", async () => {
    const factory = vi
      .fn<() => Promise<{ default: () => null }>>()
      .mockRejectedValueOnce(new Error("Failed to fetch dynamically imported module"))
      .mockResolvedValueOnce({ default: () => null });

    await expect(loadRoute(factory, "document workbench")).resolves.toBeDefined();
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it("names the screen and keeps the cause when both attempts fail", async () => {
    const cause = new Error("404 module not found");
    const factory = vi.fn<() => Promise<unknown>>().mockRejectedValue(cause);

    await expect(loadRoute(factory, "document workbench")).rejects.toBeInstanceOf(RouteLoadError);
    await expect(loadRoute(factory, "document workbench")).rejects.toThrow(
      "Could not load the document workbench",
    );
  });
});

describe("RouteBoundary", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it("renders its children untouched when nothing throws", () => {
    render(
      <RouteBoundary screen="document workbench">
        <p>workbench body</p>
      </RouteBoundary>,
    );

    expect(screen.getByText("workbench body")).toBeInTheDocument();
  });

  it("keeps the terminal alive when a screen throws", () => {
    function Exploding(): never {
      throw new Error("chunk failed");
    }

    render(
      <div>
        <p>rail and header still here</p>
        <RouteBoundary screen="document workbench">
          <Exploding />
        </RouteBoundary>
      </div>,
    );

    expect(screen.getByText("rail and header still here")).toBeInTheDocument();
    expect(screen.getByText("The document workbench hit an error")).toBeInTheDocument();
    expect(screen.getByText("chunk failed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload screen" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back to Control Tower" })).toBeInTheDocument();
  });

  it("explains a module that never arrived and offers a reload", () => {
    function FailedImport(): never {
      throw new RouteLoadError("document workbench", new Error("404"));
    }

    render(
      <RouteBoundary screen="document workbench">
        <FailedImport />
      </RouteBoundary>,
    );

    expect(screen.getByText("The document workbench did not load")).toBeInTheDocument();
    expect(screen.getByText(/app was updated or restarted/i)).toBeInTheDocument();
  });

  it("keeps a pane failure inside the pane with a raw-file escape hatch", async () => {
    const user = userEvent.setup();
    function Exploding(): never {
      throw new Error("pdfjs failed to start");
    }

    render(
      <div>
        <p>audit column</p>
        <RouteBoundary
          childrenUrl="/api/documents/7/file/"
          screen="PDF viewer"
          variant="pane"
        >
          <Exploding />
        </RouteBoundary>
      </div>,
    );

    expect(screen.getByText("audit column")).toBeInTheDocument();
    expect(screen.getByText("The PDF viewer hit an error")).toBeInTheDocument();

    const link = screen.getByRole("link", { name: "Open the raw file instead" });
    expect(link).toHaveAttribute("href", "/api/documents/7/file/");
    expect(screen.queryByRole("button", { name: "Back to Control Tower" })).toBeNull();

    // The reload button must stay reachable, not merely rendered.
    await user.click(screen.getByRole("button", { name: "Reload screen" }));
    expect(screen.getByRole("button", { name: "Reload screen" })).toBeInTheDocument();
  });
});

describe("VerifyPage survives a PDF viewer failure", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("renders the audit column when the PDF viewer cannot start", async () => {
    vi.resetModules();
    vi.doMock("../../components/pdf/source-pdf", () => ({
      default: () => {
        throw new Error("pdfjs could not start in this browser");
      },
    }));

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

    const { VerifyPage } = await import("../../features/shipments/verify-page");

    render(
      <MemoryRouter initialEntries={["/shipments/7/verify"]}>
        <Routes>
          <Route
            element={
              <Outlet
                context={{
                  shipment,
                  status,
                  valuation: null,
                  refresh: () => {},
                  openUpload: () => {},
                }}
              />
            }
            path="/shipments/7"
          >
            <Route element={<VerifyPage />} path="verify" />
          </Route>
        </Routes>
      </MemoryRouter>,
    );

    // The audit column is the reason the reviewer opened this screen: it must
    // render even when pdf.js refuses to start.
    expect(
      await screen.findByLabelText("Discrepancy and field inspector"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Manual Entries" })).toBeInTheDocument();
    expect(
      await screen.findByText("The PDF viewer hit an error", {}, { timeout: 3000 }),
    ).toBeInTheDocument();
  });
});
