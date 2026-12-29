import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../components/ui/toast";
import { SupplierLayoutsPage } from "./layouts-page";

const apiMocks = vi.hoisted(() => ({
  getSupplierLayouts: vi.fn(),
  deleteSupplierLayout: vi.fn(),
  relearnSupplierLayout: vi.fn(),
}));

vi.mock("../../lib/api", () => ({
  ...apiMocks,
  ApiError: class ApiError extends Error {},
}));

const learned = {
  id: 1,
  supplier_name: "Shenzhen Exports Ltd",
  document_type: "commercial_invoice",
  document_type_label: "Commercial invoice",
  sample_count: 6,
  confidence: "1.0000",
  last_seen_at: "2026-12-29T08:00:00Z",
  created_at: "2026-12-27T08:00:00Z",
  updated_at: "2026-12-29T08:00:00Z",
};

const learning = {
  ...learned,
  id: 2,
  supplier_name: "Guangzhou Bright Trading",
  document_type: "bill_of_lading",
  document_type_label: "Bill of lading",
  sample_count: 2,
  confidence: "0.5000",
};

function renderPage() {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <SupplierLayoutsPage />
      </ToastProvider>
    </MemoryRouter>,
  );
}

describe("SupplierLayoutsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.getSupplierLayouts.mockResolvedValue([learned, learning]);
    apiMocks.deleteSupplierLayout.mockResolvedValue(undefined);
    apiMocks.relearnSupplierLayout.mockResolvedValue({ ...learned, confidence: "0.9100" });
  });

  it("lists learned and learning layouts with counts and confidence", async () => {
    renderPage();

    expect(await screen.findByText("Shenzhen Exports Ltd")).toBeInTheDocument();
    expect(screen.getByText("Learned")).toBeInTheDocument();
    expect(screen.getByText("Learning · 2 of 5")).toBeInTheDocument();
    expect(screen.getByText("100%")).toBeInTheDocument();
    expect(screen.getByText("50%")).toBeInTheDocument();
    expect(screen.getByText("Commercial invoice")).toBeInTheDocument();
    expect(screen.getByText("Bill of lading")).toBeInTheDocument();
  });

  it("shows an actionable empty state when nothing has been learned", async () => {
    apiMocks.getSupplierLayouts.mockResolvedValue([]);
    renderPage();

    expect(await screen.findByText("No layouts learned yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the exception queue" })).toHaveAttribute(
      "href",
      "/queue",
    );
  });

  it("surfaces a failed read with a working retry", async () => {
    const user = userEvent.setup();
    apiMocks.getSupplierLayouts
      .mockRejectedValueOnce(new Error("Layouts unavailable."))
      .mockResolvedValue([learned]);
    renderPage();

    expect(await screen.findByText("Layouts unavailable.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Retry request/i }));
    expect(await screen.findByText("Shenzhen Exports Ltd")).toBeInTheDocument();
  });

  it("re-learns a layout and shows the refreshed confidence", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Shenzhen Exports Ltd");

    await user.click(screen.getAllByRole("button", { name: /Re-learn/i })[0]);

    await waitFor(() => expect(apiMocks.relearnSupplierLayout).toHaveBeenCalledWith(1));
    expect(await screen.findByText("91%")).toBeInTheDocument();
    expect(await screen.findByText("Layout re-learned")).toBeInTheDocument();
  });

  it("deletes a layout only after an explicit confirmation", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Shenzhen Exports Ltd");

    await user.click(screen.getByRole("button", { name: "Delete layout for Shenzhen Exports Ltd" }));
    expect(apiMocks.deleteSupplierLayout).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(apiMocks.deleteSupplierLayout).toHaveBeenCalledWith(1));
    await waitFor(() =>
      expect(screen.queryByText("Shenzhen Exports Ltd")).not.toBeInTheDocument(),
    );
  });
});
