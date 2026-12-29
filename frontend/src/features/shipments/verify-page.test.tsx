import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ComplianceStatus, Shipment } from "../../lib/types";

/**
 * The source pane is the only part of the workbench that can fail on its own.
 * These stubs make it fail on demand so the screen around it can be checked.
 */
const viewer = vi.hoisted(() => ({ mounts: 0, failOnMounts: 1 }));

vi.mock("../../components/pdf/source-pdf", () => {
  function StubViewer({ onError }: { onError: (message: string) => void }) {
    const [failed, setFailed] = useState(false);
    // Reports the failure from an effect, like a real viewer does after its
    // first commit — the ordering that used to wipe the message.
    useEffect(() => {
      viewer.mounts += 1;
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

async function renderWorkbench() {
  const { VerifyPage } = await import("./verify-page");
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
}

describe("VerifyPage when the source viewer fails", () => {
  beforeEach(() => {
    viewer.mounts = 0;
    viewer.failOnMounts = 1;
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
});
