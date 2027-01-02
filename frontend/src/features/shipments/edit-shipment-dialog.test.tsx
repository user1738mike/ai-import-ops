import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../components/ui/toast";
import type { ImporterClient, Shipment } from "../../lib/types";

const api = vi.hoisted(() => ({
  getImporterClients: vi.fn(),
  createImporterClient: vi.fn(),
  updateShipment: vi.fn(),
}));

vi.mock("../../lib/api", () => ({
  ...api,
  ApiError: class ApiError extends Error {},
}));

const clients: ImporterClient[] = [
  { id: 1, name: "Nairobi Retail Ltd", tax_id: "" },
  { id: 2, name: "Coastal Importers Ltd", tax_id: "P051234567X" },
];

const shipment = {
  id: 7,
  reference: "SHP-2026-0417",
  importer_name: "Nairobi Retail Ltd",
  importer_client: 1,
  bill_or_awb_number: "",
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
  documents: [],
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

async function renderDialog(
  props: { focusField?: "bill_or_awb_number" | "importer_client" | null } = {},
) {
  const { EditShipmentDialog } = await import("./edit-shipment-dialog");
  const onOpenChange = vi.fn();
  const onSaved = vi.fn();
  render(
    <ToastProvider>
      <MemoryRouter>
        <EditShipmentDialog
          focusField={props.focusField ?? null}
          onOpenChange={onOpenChange}
          onSaved={onSaved}
          open
          shipment={shipment}
        />
      </MemoryRouter>
    </ToastProvider>,
  );
  return { onOpenChange, onSaved };
}

describe("the Edit shipment dialog", () => {
  beforeEach(() => {
    api.getImporterClients.mockReset().mockResolvedValue(clients);
    api.createImporterClient.mockReset();
    api.updateShipment.mockReset().mockResolvedValue(shipment);
  });

  it("warns the selected client has no KRA PIN and PATCHes only the changed B/L number", async () => {
    const user = userEvent.setup();
    const { onSaved } = await renderDialog();

    expect(
      await screen.findByText(/This client has no KRA PIN/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Settings → Importer clients" }),
    ).toHaveAttribute("href", "/clients");
    // Reference and clearance stage are read-only in the dialog.
    expect(screen.getByLabelText("Reference")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Clearance stage")).toHaveAttribute(
      "readonly",
    );

    await user.type(
      screen.getByLabelText("B/L or AWB number"),
      "MSKU1234567",
    );
    await user.click(screen.getByRole("button", { name: "Save shipment" }));

    await waitFor(() =>
      expect(api.updateShipment).toHaveBeenCalledWith(7, {
        bill_or_awb_number: "MSKU1234567",
      }),
    );
    expect(await screen.findByText("Shipment updated")).toBeInTheDocument();
    expect(onSaved).toHaveBeenCalledWith(true);
  });

  it("focuses the B/L field when opened from an export-pack Resolve", async () => {
    await renderDialog({ focusField: "bill_or_awb_number" });

    const input = await screen.findByLabelText("B/L or AWB number");
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it("creates a new importer client inline and selects it", async () => {
    const user = userEvent.setup();
    api.createImporterClient.mockResolvedValue({
      id: 9,
      name: "New Coastal Ltd",
      tax_id: "P051234567X",
    });
    await renderDialog();
    expect(
      await screen.findByText(/This client has no KRA PIN/),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "+ New importer client" }),
    );
    await user.type(screen.getByLabelText("Client name"), "New Coastal Ltd");
    await user.type(screen.getByLabelText("KRA PIN (tax ID)"), "P051234567X");
    await user.click(screen.getByRole("button", { name: "Create client" }));

    await waitFor(() =>
      expect(api.createImporterClient).toHaveBeenCalledWith({
        name: "New Coastal Ltd",
        tax_id: "P051234567X",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByText(/This client has no KRA PIN/)).toBeNull(),
    );
  });
});
