import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Shipment } from "../../lib/types";
import { IntakeSheet } from "./intake-sheet";

const apiMocks = vi.hoisted(() => ({
  ingestShipment: vi.fn(),
  getImporterClients: vi.fn(),
}));

vi.mock("../../lib/api", () => ({
  ...apiMocks,
  ApiError: class ApiError extends Error {},
}));

function pdf(name: string) {
  return new File(["%PDF-1.4"], name, { type: "application/pdf" });
}

const shipment = {
  id: 41,
  reference: "SHP-2026-0041",
  importer_name: "Nairobi Retail Ltd",
} as Shipment;

describe("IntakeSheet", () => {
  beforeEach(() => {
    apiMocks.getImporterClients.mockResolvedValue([{ id: 3, name: "Nairobi Retail" }]);
    apiMocks.ingestShipment.mockResolvedValue({
      shipment,
      check_run: { id: 1 },
      documents_uploaded: 2,
    });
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
    expect(screen.getByText("Documents · 2")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Create packet and audit" }));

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
    expect(onIngested).toHaveBeenCalledWith(shipment);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("refuses a packet with no source file", async () => {
    const user = userEvent.setup();
    render(<IntakeSheet onIngested={vi.fn()} onOpenChange={vi.fn()} open />);

    await user.type(screen.getByLabelText("Importer name"), "Nairobi Retail Ltd");
    await user.click(screen.getByRole("button", { name: "Create packet and audit" }));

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
    await user.click(screen.getByRole("button", { name: "Create packet and audit" }));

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
    expect(screen.getByText("Documents · 0")).toBeInTheDocument();
  });
});
