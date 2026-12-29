import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PageMetaProvider } from "../../components/layout/page-meta";
import { InboxProvider } from "../../lib/inbox-store";
import type { InboxMessage } from "../../lib/types";
import { InboxPage, confidenceBadge } from "./inbox-page";

const apiMocks = vi.hoisted(() => ({
  getInbox: vi.fn(),
  getShipmentPage: vi.fn(),
  createShipmentFromInbox: vi.fn(),
  attachInboxMessage: vi.fn(),
  reclassifyInboxAttachment: vi.fn(),
  dismissInboxMessage: vi.fn(),
  retryInboxMessage: vi.fn(),
}));

vi.mock("../../lib/api", () => ({
  ...apiMocks,
  ApiError: class ApiError extends Error {},
}));

// pdf.js cannot render in jsdom; the pane's own boundary is tested elsewhere.
vi.mock("../../components/pdf/source-pdf", () => ({
  default: ({ url, page, scale }: { url: string; page: number; scale: number }) => (
    <div data-page={page} data-scale={scale} data-testid="source-pdf">
      {url}
    </div>
  ),
}));

function message(overrides: Partial<InboxMessage> = {}): InboxMessage {
  return {
    id: 11,
    source: "forward",
    from_email: "docs@supplier.cn",
    subject: "Packet for SHP-2026-0007",
    received_at: "2026-12-26T08:00:00Z",
    attachment_count: 2,
    status: "unprocessed",
    processing_status: "ready",
    processing_error: "",
    processed_at: "2026-12-26T08:00:00Z",
    matched_shipment: null,
    suggested_match: {
      shipment_id: 7,
      reference: "SHP-2026-0007",
      importer_name: "Nairobi Retail Ltd",
      confidence: 0.95,
      reason: "B/L MSCU9048210 matches",
      basis: "bill_of_lading",
      label: "SHP-2026-0007 · Nairobi Retail Ltd",
      supporting_identifiers: ["B/L MSCU9048210"],
      conflicting_identifiers: [],
    },
    candidate_matches: [
      {
        shipment_id: 7,
        reference: "SHP-2026-0007",
        importer_name: "Nairobi Retail Ltd",
        confidence: 0.95,
        reason: "B/L MSCU9048210 matches",
        basis: "bill_of_lading",
        label: "SHP-2026-0007 · Nairobi Retail Ltd",
        supporting_identifiers: ["B/L MSCU9048210"],
        conflicting_identifiers: [],
      },
      {
        shipment_id: 8,
        reference: "SHP-2026-0008",
        importer_name: "Mombasa Imports Ltd",
        confidence: 0.6,
        reason: "Importer matches",
        basis: "importer",
        label: "SHP-2026-0008 · Mombasa Imports Ltd",
        supporting_identifiers: ["Importer Nairobi Retail Ltd"],
        conflicting_identifiers: ["B/L on the packet (MSCU9048210) differs"],
      },
    ],
    extracted_metadata: {
      importer_name: "Nairobi Retail Ltd",
      supplier_name: "Shenzhen Exports Ltd",
      bill_or_awb_number: "MSCU9048210",
      container_numbers: ["MSKU9048211"],
      invoice_numbers: ["INV-0042"],
      port_of_loading: "CNSHA",
      port_of_discharge: "KEMBA",
      eta_date: "2026-04-02",
      ata_date: "2026-03-12",
      sources: {
        bill_or_awb_number: 21,
        importer_name: 21,
        supplier_name: 22,
        "container:MSKU9048211": 22,
        "invoice:INV-0042": 22,
      },
    },
    attachments: [
      {
        id: 21,
        filename: "bill-of-lading.pdf",
        file_size: 2048,
        content_type: "application/pdf",
        file_hash: "abc123",
        document_type: "bill_of_lading",
        document_type_label: "Bill of lading",
        classification_confidence: 0.92,
        preview_url: "/api/inbox/attachments/21/file/",
        created_at: "2026-12-26T08:00:00Z",
      },
      {
        id: 22,
        filename: "packing.pdf",
        file_size: 1024,
        content_type: "application/pdf",
        file_hash: "def456",
        document_type: "packing_list",
        document_type_label: "Packing list",
        classification_confidence: 0.42,
        extraction_evidence: [
          {
            field_name: "hs_code",
            value: "8471500000",
            confidence: 0.71,
            page_number: 2,
            source_snippet: "HS Code: 8471500000",
          },
        ],
        preview_url: "/api/inbox/attachments/22/file/",
        created_at: "2026-12-26T08:00:00Z",
      },
    ],
    ...overrides,
    created_at: overrides.created_at ?? "2026-12-26T08:00:00Z",
  };
}

function renderInbox() {
  render(
    <MemoryRouter initialEntries={["/inbox"]}>
      <PageMetaProvider>
        <InboxProvider>
          <Routes>
            <Route element={<InboxPage />} path="/inbox" />
            <Route element={<p>Shipment workbench</p>} path="/shipments/:id/verify" />
          </Routes>
        </InboxProvider>
      </PageMetaProvider>
    </MemoryRouter>,
  );
}

describe("InboxPage", () => {
  beforeEach(() => {
    apiMocks.getInbox.mockResolvedValue({
      results: [message()],
      counts: { unprocessed: 1, waiting: 1, attachments: 2 },
    });
  });

  it("bands confidence the way the spec asks and never prints a zero for unknown", () => {
    expect(confidenceBadge(0.95)).toEqual({ tone: "emerald", label: "95%" });
    expect(confidenceBadge(0.8)).toEqual({ tone: "amber", label: "80%" });
    expect(confidenceBadge(0.5)).toEqual({ tone: "amber", label: "50%" });
    expect(confidenceBadge(0.49)).toEqual({ tone: "red", label: "49%" });
    expect(confidenceBadge(null)).toEqual({ tone: "neutral", label: "Not classified" });
  });

  it("says it is caught up rather than showing an empty table", async () => {
    apiMocks.getInbox.mockResolvedValue({
      results: [],
      counts: { unprocessed: 0, waiting: 0, attachments: 0 },
    });
    renderInbox();

    expect(await screen.findByText("All caught up")).toBeInTheDocument();
    expect(
      screen.getByText("No unassigned documents need your attention."),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Unassigned messages")).not.toBeInTheDocument();
  });

  it("surfaces a failed read with a working retry", async () => {
    const user = userEvent.setup();
    apiMocks.getInbox.mockRejectedValueOnce(new Error("Inbox service refused the request."));
    renderInbox();

    expect(await screen.findByText("Inbox service refused the request.")).toBeInTheDocument();
    apiMocks.getInbox.mockResolvedValue({
      results: [message()],
      counts: { unprocessed: 1, waiting: 1, attachments: 2 },
    });
    await user.click(screen.getByRole("button", { name: /Retry request/i }));

    expect(await screen.findByText("Packet for SHP-2026-0007")).toBeInTheDocument();
  });

  it("offers a reclassify menu only where the verdict is weak", async () => {
    const user = userEvent.setup();
    renderInbox();

    await screen.findByText("Packet for SHP-2026-0007");
    expect(screen.queryByLabelText("Reclassify bill-of-lading.pdf")).not.toBeInTheDocument();

    await user.click(screen.getByLabelText("Reclassify packing.pdf"));
    apiMocks.reclassifyInboxAttachment.mockResolvedValue({ attachment: {}, suggested: "" });
    await user.click(await screen.findByRole("menuitem", { name: "Commercial invoice" }));

    expect(apiMocks.reclassifyInboxAttachment).toHaveBeenCalledWith(22, "commercial_invoice");
  });

  it("attaches the packet to the suggested shipment", async () => {
    const user = userEvent.setup();
    apiMocks.attachInboxMessage.mockResolvedValue({
      shipment: { id: 7 },
      documents_attached: 2,
      message: message(),
    });
    renderInbox();

    const rail = await screen.findByLabelText("Suggested shipment");
    expect(within(rail).getByText("SHP-2026-0007")).toBeInTheDocument();
    expect(within(rail).getAllByText("Nairobi Retail Ltd").length).toBeGreaterThan(0);
    expect(within(rail).getByText("95% confidence")).toBeInTheDocument();
    expect(within(rail).getAllByText("B/L MSCU9048210").length).toBeGreaterThan(0);

    await user.click(
      within(rail).getByRole("button", { name: "Attach to Existing Shipment" }),
    );

    await waitFor(() =>
      expect(apiMocks.attachInboxMessage).toHaveBeenCalledWith(11, {
        shipment_id: 7,
        attachment_ids: [21, 22],
      }),
    );
    expect(await screen.findByText("Shipment workbench")).toBeInTheDocument();
  });

  it("creates a shipment when no row carries the identifiers", async () => {
    const user = userEvent.setup();
    apiMocks.getInbox.mockResolvedValue({
      results: [message({ suggested_match: null, candidate_matches: [] })],
      counts: { unprocessed: 1, waiting: 1, attachments: 2 },
    });
    apiMocks.createShipmentFromInbox.mockResolvedValue({
      shipment: { id: 31 },
      message: message(),
    });
    renderInbox();

    const button = await screen.findByRole("button", {
      name: "Create Shipment from 2 Documents",
    });
    await user.click(button);

    await waitFor(() =>
      expect(apiMocks.createShipmentFromInbox).toHaveBeenCalledWith(
        11,
        expect.objectContaining({ attachment_ids: [21, 22] }),
      ),
    );
    expect(await screen.findByText("Shipment workbench")).toBeInTheDocument();
  });

  it("dismisses a message and drops it from the queue", async () => {
    const user = userEvent.setup();
    apiMocks.dismissInboxMessage.mockResolvedValue(undefined);
    apiMocks.getInbox
      .mockResolvedValueOnce({
        results: [message()],
        counts: { unprocessed: 1, waiting: 1, attachments: 2 },
      })
      .mockResolvedValue({
        results: [],
        counts: { unprocessed: 0, waiting: 0, attachments: 0 },
      });
    renderInbox();

    await user.click(
      await screen.findByRole("button", { name: "Dismiss Packet for SHP-2026-0007" }),
    );

    await waitFor(() => expect(apiMocks.dismissInboxMessage).toHaveBeenCalledWith(11));
    expect(await screen.findByText("All caught up")).toBeInTheDocument();
    expect(
      screen.getByText("No unassigned documents need your attention."),
    ).toBeInTheDocument();
  });
});
