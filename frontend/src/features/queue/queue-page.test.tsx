import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { BulkAcceptResponse, ExceptionRow, QueueResponse } from "../../lib/types";
import { QueueProvider } from "../../lib/queue-store";
import { QueuePage } from "./queue-page";

const api = vi.hoisted(() => ({
  getExceptionQueue: vi.fn(),
  bulkAcceptQueue: vi.fn(),
  getShipment: vi.fn(),
  resolveDiscrepancy: vi.fn(),
  reviewField: vi.fn(),
}));

vi.mock("../../lib/api", () => ({ ...api, ApiError: class ApiError extends Error {} }));

function row(overrides: Partial<ExceptionRow> = {}): ExceptionRow {
  return {
    exception_key: "key-quantity",
    exception_type: "discrepancy",
    exception_label: "Cross-document conflict",
    detail: "quantity differs: 10 vs 12",
    shipment_id: 7,
    shipment_ref: "SHP-2026-0001",
    importer: "Nairobi Retail Ltd",
    customer_tier: "A",
    field_name: "quantity",
    documents: ["commercial_invoice", "packing_list"],
    values: { commercial_invoice: "10", packing_list: "12" },
    resolvable: true,
    money_at_risk: "201000.00",
    money_at_risk_currency: "KES",
    money_at_risk_unpriced: false,
    duty_at_risk: "200000.00",
    demurrage_at_risk: "1000.00",
    free_days_remaining: -2,
    days_overdue: 2,
    blocked: true,
    recommended_action: {
      kind: "accept_source",
      document: "commercial_invoice",
      reason: "Only commercial_invoice carries a ten-digit HS code (8471500000)",
      confidence: "0.95",
    },
    recommendation_confidence: "0.95",
    ...overrides,
  };
}

function response(rows: ExceptionRow[]): QueueResponse {
  return {
    rows,
    summary: {
      total: rows.length,
      by_type: {
        discrepancy: rows.filter((item) => item.exception_type === "discrepancy").length,
        missing_document: rows.filter((item) => item.exception_type === "missing_document").length,
        unextractable_document: 0,
        audit_pending: 0,
      },
      blocked: rows.filter((item) => item.blocked).length,
      tier_a: rows.filter((item) => item.customer_tier === "A").length,
      with_recommendation: rows.filter((item) => item.recommended_action).length,
      unpriced: rows.filter((item) => item.money_at_risk_unpriced).length,
      priced_rows: rows.filter((item) => item.money_at_risk).length,
      exposure: { currency: "KES", amount: "201000.00" },
    },
    sort: "money_at_risk",
    filters: {
      min_money_at_risk: null,
      max_free_days: null,
      blocked_only: false,
      customer_tier: null,
    },
    generated_at: "2026-12-29T09:00:00Z",
  };
}

function bulkResponse(keys: string[], status: "accepted" | "skipped" = "accepted"): BulkAcceptResponse {
  return {
    results: keys.map((key) => ({
      exception_key: key,
      status,
      message: status === "accepted" ? "Accepted commercial_invoice" : "No recommendation",
      resolution_id: status === "accepted" ? 1 : null,
    })),
    accepted: status === "accepted" ? keys.length : 0,
    skipped: status === "accepted" ? 0 : keys.length,
    failed: 0,
    threshold: "0.80",
  };
}

function renderQueue(rows: ExceptionRow[]) {
  api.getExceptionQueue.mockResolvedValue(response(rows));
  return render(
    <MemoryRouter initialEntries={["/queue"]}>
      <QueueProvider>
        <QueuePage />
      </QueueProvider>
    </MemoryRouter>,
  );
}

const twoRows = () => [
  row(),
  row({
    exception_key: "key-missing",
    exception_type: "missing_document",
    exception_label: "Missing document",
    detail: "Packing list has not been filed.",
    field_name: null,
    documents: ["packing_list"],
    values: {},
    resolvable: false,
    money_at_risk: null,
    money_at_risk_currency: null,
    money_at_risk_unpriced: true,
    duty_at_risk: null,
    demurrage_at_risk: null,
    customer_tier: null,
    recommended_action: null,
    recommendation_confidence: null,
    shipment_ref: "SHP-2026-0002",
  }),
];

describe("the exception queue screen", () => {
  beforeEach(() => {
    api.getExceptionQueue.mockReset();
    api.bulkAcceptQueue.mockReset();
    api.getShipment.mockResolvedValue({
      id: 7,
      documents: [
        { id: 11, document_type: "commercial_invoice" },
        { id: 12, document_type: "packing_list" },
      ],
    });
    api.resolveDiscrepancy.mockResolvedValue({ resolution: {} });
    api.reviewField.mockResolvedValue({ verification: {} });
  });

  it("renders one row per exception with money, free days and tier", async () => {
    renderQueue(twoRows());

    const first = (await screen.findByText("Cross-document conflict")).closest("tr")!;
    expect(within(first).getByText("SHP-2026-0001")).toBeInTheDocument();
    expect(within(first).getByText("KES 201000.00")).toBeInTheDocument();
    expect(within(first).getByText("−2d overdue")).toBeInTheDocument();
    expect(within(first).getByText("A")).toBeInTheDocument();
    expect(within(first).getByText("Accept 0.95")).toBeInTheDocument();

    const second = screen.getByText("Missing document").closest("tr")!;
    // An unpriced exposure says so instead of printing 0.00.
    expect(within(second).getByText("Not priced")).toBeInTheDocument();
    expect(within(second).getByText("Resolve")).toBeInTheDocument();
  });

  it("shows the loading state, then the empty state when nothing is open", async () => {
    let resolveQueue: (value: QueueResponse) => void = () => {};
    api.getExceptionQueue.mockReturnValue(
      new Promise<QueueResponse>((resolve) => {
        resolveQueue = resolve;
      }),
    );
    render(
      <MemoryRouter initialEntries={["/queue"]}>
        <QueueProvider>
          <QueuePage />
        </QueueProvider>
      </MemoryRouter>,
    );

    expect(screen.getByRole("status")).toHaveTextContent("Loading the exception queue…");
    resolveQueue(response([]));
    expect(await screen.findByText("No exceptions — everything is clear")).toBeInTheDocument();
  });

  it("shows the error state with the server's message", async () => {
    api.getExceptionQueue.mockRejectedValue(new Error("queue is down"));
    render(
      <MemoryRouter initialEntries={["/queue"]}>
        <QueueProvider>
          <QueuePage />
        </QueueProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByText("queue is down")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Retry request/ })).toBeInTheDocument();
  });

  it("asks the server for the priority filters and the sort order", async () => {
    const user = userEvent.setup();
    renderQueue(twoRows());
    await screen.findByText("Cross-document conflict");

    await user.click(screen.getByRole("button", { name: "Money at risk > KES 500k" }));
    await waitFor(() =>
      expect(api.getExceptionQueue).toHaveBeenLastCalledWith(
        expect.objectContaining({ min_money_at_risk: "500000" }),
        expect.anything(),
      ),
    );

    await user.click(screen.getByRole("button", { name: "Free days ≤ 2" }));
    await user.click(screen.getByRole("button", { name: "Blocked submissions" }));
    await user.click(screen.getByRole("button", { name: "Customer tier A" }));
    await waitFor(() =>
      expect(api.getExceptionQueue).toHaveBeenLastCalledWith(
        expect.objectContaining({
          min_money_at_risk: "500000",
          max_free_days: "2",
          blocked_only: "true",
          customer_tier: "A",
        }),
        expect.anything(),
      ),
    );

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() =>
      expect(api.getExceptionQueue).toHaveBeenLastCalledWith(
        expect.objectContaining({ min_money_at_risk: "", max_free_days: "" }),
        expect.anything(),
      ),
    );

    await user.click(screen.getByRole("button", { name: "By free-day expiry" }));
    await waitFor(() =>
      expect(api.getExceptionQueue).toHaveBeenLastCalledWith(
        expect.objectContaining({ sort: "free_days" }),
        expect.anything(),
      ),
    );
  });

  it("moves with J/K, accepts with Enter and opens the drawer with O", async () => {
    const user = userEvent.setup();
    api.bulkAcceptQueue.mockResolvedValue(bulkResponse(["key-quantity"]));
    renderQueue(twoRows());
    await screen.findByText("Cross-document conflict");

    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0]).toHaveAttribute("data-selected", "true");

    await user.keyboard("j");
    expect(rows[1]).toHaveAttribute("data-selected", "true");
    await user.keyboard("k");
    expect(rows[0]).toHaveAttribute("data-selected", "true");

    // Enter on a recommendation applies it without opening anything.
    await user.keyboard("{Enter}");
    await waitFor(() => expect(api.bulkAcceptQueue).toHaveBeenCalledWith(["key-quantity"]));
    expect(await screen.findByText(/1 accepted/)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();

    // O opens the drawer on the override control.
    await user.keyboard("o");
    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByLabelText("Override with a reason")).toBeInTheDocument();
    expect(within(drawer).getByText("Apply recommendation")).toBeInTheDocument();

    // Focus sits in the reason box, so the key map yields to typing there.
    // Moving the caret out of the field is what a clerk does next.
    await user.click(within(drawer).getByText("Evidence"));
    await user.keyboard("e");
    expect(await screen.findByLabelText("Corrected value")).toBeInTheDocument();

    // Esc closes it.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("opens the drawer with Enter when there is no recommendation", async () => {
    const user = userEvent.setup();
    renderQueue([twoRows()[1]!]);
    await screen.findByText("Missing document");

    await user.keyboard("{Enter}");

    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByText("Upload the missing document")).toBeInTheDocument();
    expect(within(drawer).queryByText("Apply recommendation")).toBeNull();
  });

  it("bulk accepts only the checked rows that clear the confidence bar", async () => {
    const user = userEvent.setup();
    api.bulkAcceptQueue.mockResolvedValue(
      bulkResponse(["key-quantity", "key-weak"]),
    );
    renderQueue([
      row(),
      row({
        exception_key: "key-weak",
        shipment_ref: "SHP-2026-0003",
        recommendation_confidence: "0.75",
        recommended_action: {
          kind: "accept_source",
          document: "commercial_invoice",
          reason: "Values differ only in casing",
          confidence: "0.75",
        },
      }),
    ]);
    await screen.findAllByText("Cross-document conflict");

    const bulkButton = screen.getByRole("button", { name: /Bulk accept recommended/ });
    expect(bulkButton).toBeDisabled();

    await user.click(screen.getByLabelText("Select Cross-document conflict on SHP-2026-0001"));
    await waitFor(() => expect(bulkButton).toBeEnabled());

    // The 0.75 row is selectable but must not travel in the batch.
    await user.click(screen.getByLabelText("Select Cross-document conflict on SHP-2026-0003"));
    expect(bulkButton).toHaveTextContent("1/2");

    await user.click(bulkButton);
    await waitFor(() => expect(api.bulkAcceptQueue).toHaveBeenCalledWith(["key-quantity"]));
  });
});
