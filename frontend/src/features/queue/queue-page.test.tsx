import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PageMetaProvider } from "../../components/layout/page-meta";
import { QueueProvider } from "../../lib/queue-store";
import type { QueueResponse, QueueRow } from "../../lib/types";
import { QueuePage } from "./queue-page";

const apiMocks = vi.hoisted(() => ({
  getQueue: vi.fn(),
  runComplianceCheck: vi.fn(),
  downloadExportPack: vi.fn(),
  advanceStage: vi.fn(),
}));

vi.mock("../../lib/api", () => ({
  ...apiMocks,
  ApiError: class ApiError extends Error {},
}));

function row(overrides: Partial<QueueRow> = {}): QueueRow {
  return {
    shipment_id: 7,
    reference: "SHP-2026-0007",
    importer_name: "Nairobi Retail Ltd",
    bill_or_awb_number: "MSKU9048210",
    transport_mode: "sea",
    port_of_discharge: "KEMBA",
    clearance_stage: "verified",
    clearance_stage_label: "Docs verified",
    ata_date: "2026-12-20",
    free_days_allowed: 4,
    free_days_remaining: -3,
    days_overdue: 3,
    daily_demurrage_rate: "1250.00",
    demurrage_amount: "3750.00",
    demurrage_currency: "KES",
    missing_document_types: [],
    unresolved_findings: 1,
    unresolved_mismatches: 1,
    has_check: true,
    ready_to_lodge: false,
    urgency: "overdue",
    urgency_label: "Past free time",
    score: 148,
    reasons: ["3 day(s) past free time — storage is charging", "1 unresolved finding(s)"],
    ...overrides,
  };
}

function payload(rows: QueueRow[] = [row()]): QueueResponse {
  const byUrgency = { overdue: 0, demurrage: 0, blocked: 0, ready: 0, in_flight: 0 };
  for (const item of rows) byUrgency[item.urgency] += 1;
  const exposure = rows
    .filter((item) => item.demurrage_amount)
    .map((item) => ({ currency: item.demurrage_currency ?? "KES", amount: item.demurrage_amount! }));
  return {
    rows,
    summary: {
      total: rows.length,
      by_urgency: byUrgency,
      exposure,
      unpriced_overdue: rows.filter((item) => item.days_overdue > 0 && !item.demurrage_amount).length,
    },
    generated_at: "2026-12-27T09:00:00Z",
  };
}

function renderQueue() {
  render(
    <MemoryRouter initialEntries={["/queue"]}>
      <PageMetaProvider>
        <QueueProvider>
          <Routes>
            <Route element={<QueuePage />} path="/queue" />
            <Route element={<p>Shipment workbench</p>} path="/shipments/:id/verify" />
          </Routes>
        </QueueProvider>
      </PageMetaProvider>
    </MemoryRouter>,
  );
}

describe("QueuePage", () => {
  beforeEach(() => {
    apiMocks.getQueue.mockResolvedValue(payload());
  });

  it("shows the ranked rows with their free time, blocking reasons, and score", async () => {
    renderQueue();

    expect(await screen.findByText("SHP-2026-0007")).toBeInTheDocument();
    expect(screen.getByText("−3d")).toBeInTheDocument();
    expect(screen.getByText("KES 3750.00")).toBeInTheDocument();
    expect(screen.getByText("148")).toBeInTheDocument();
    expect(screen.getByText("1 finding")).toBeInTheDocument();
    // The band label appears on the filter button too; assert on the row itself.
    const tableRow = screen.getByText("SHP-2026-0007").closest("tr");
    expect(tableRow).not.toBeNull();
    expect(within(tableRow as HTMLElement).getByText("Past free time")).toBeInTheDocument();
    expect(apiMocks.getQueue).toHaveBeenCalledTimes(1);
  });

  it("says the queue is clear instead of showing an empty table", async () => {
    apiMocks.getQueue.mockResolvedValue(payload([]));
    renderQueue();

    expect(await screen.findByText("Queue is clear — 0 active files.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("surfaces a failed read with a working retry", async () => {
    const user = userEvent.setup();
    apiMocks.getQueue.mockRejectedValueOnce(new Error("Queue service unavailable."));
    renderQueue();

    expect(await screen.findByText("Queue service unavailable.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Retry request/i }));

    expect(await screen.findByText("SHP-2026-0007")).toBeInTheDocument();
  });

  it("bands the same rows it counted", async () => {
    const user = userEvent.setup();
    apiMocks.getQueue.mockResolvedValue(
      payload([
        row(),
        row({
          shipment_id: 8,
          reference: "SHP-2026-0008",
          urgency: "ready",
          urgency_label: "Ready to lodge",
          ready_to_lodge: true,
          days_overdue: 0,
          free_days_remaining: 3,
          demurrage_amount: null,
          daily_demurrage_rate: null,
          score: 30,
        }),
      ]),
    );
    renderQueue();

    await screen.findByText("SHP-2026-0007");
    expect(screen.getByText("SHP-2026-0008")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Ready to lodge/i }));

    expect(screen.queryByText("SHP-2026-0007")).not.toBeInTheDocument();
    expect(screen.getByText("SHP-2026-0008")).toBeInTheDocument();
    // Banding is local: no second request, so the counts cannot drift.
    expect(apiMocks.getQueue).toHaveBeenCalledTimes(1);
  });

  it("moves with J and K, opens the row on Enter, and opens the file on O", async () => {
    const user = userEvent.setup();
    apiMocks.getQueue.mockResolvedValue(
      payload([row(), row({ shipment_id: 9, reference: "SHP-2026-0009", score: 120 })]),
    );
    renderQueue();
    await screen.findByText("SHP-2026-0007");

    await user.keyboard("j");
    await user.keyboard("{Enter}");

    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByText(/3 day\(s\) past free time/)).toBeInTheDocument();
    expect(within(drawer).getByText("KES 3750.00")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.keyboard("o");
    expect(await screen.findByText("Shipment workbench")).toBeInTheDocument();
  });

  it("runs the audit from the keyboard and refreshes the ranking", async () => {
    const user = userEvent.setup();
    apiMocks.runComplianceCheck.mockResolvedValue({});
    renderQueue();
    await screen.findByText("SHP-2026-0007");

    await user.keyboard("j");
    await user.keyboard("p");

    await waitFor(() => expect(apiMocks.runComplianceCheck).toHaveBeenCalledWith(7));
    await waitFor(() => expect(apiMocks.getQueue).toHaveBeenCalledTimes(2));
  });

  it("shows the export pack's own refusal instead of a generic failure", async () => {
    const user = userEvent.setup();
    apiMocks.downloadExportPack.mockRejectedValue(
      new Error("Unresolved discrepancies must be cleared before the pack is exported."),
    );
    renderQueue();
    await screen.findByText("SHP-2026-0007");

    await user.keyboard("j");
    await user.keyboard("e");

    expect(
      await screen.findByText(/Unresolved discrepancies must be cleared/),
    ).toBeInTheDocument();
  });

  it("prices nothing when no rate is on file, and says so", async () => {
    const user = userEvent.setup();
    apiMocks.getQueue.mockResolvedValue(
      payload([
        row({
          demurrage_amount: null,
          demurrage_currency: null,
          daily_demurrage_rate: null,
        }),
      ]),
    );
    renderQueue();
    await screen.findByText("SHP-2026-0007");

    expect(screen.getByText("1 overdue with no daily rate on file")).toBeInTheDocument();
    expect(screen.queryByText(/KES 3750.00/)).not.toBeInTheDocument();

    await user.keyboard("j");
    await user.keyboard("{Enter}");
    const drawer = await screen.findByRole("dialog");
    expect(
      within(drawer).getByText("No daily rate on file — exposure not priced"),
    ).toBeInTheDocument();
  });
});
