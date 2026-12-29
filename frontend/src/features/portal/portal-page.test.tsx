import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../components/ui/toast";
import type { PortalPayload } from "../../lib/types";
import { PortalPage } from "./portal-page";

const api = vi.hoisted(() => ({
  getPortal: vi.fn(),
  uploadToPortal: vi.fn(),
  askPortalQuestion: vi.fn(),
}));

vi.mock("../../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../../lib/api")>("../../lib/api");
  return { ...actual, ...api };
});

function payload(overrides: Partial<PortalPayload> = {}): PortalPayload {
  return {
    agency: { name: "Coast Customs", kra_pin: "P051234567X" },
    shipment: {
      reference: "SHP-2026-0002",
      importer_name: "Mombasa Imports Ltd",
      transport_mode: "sea",
      transport_mode_label: "Sea freight",
      bill_or_awb_number: "MAEU123456",
      incoterm: "CIF",
      port_of_discharge: "KEMBA",
      ata_date: null,
    },
    stage: {
      value: "packet_received",
      label: "Packet received",
      index: 0,
      total: 6,
      steps: [
        { value: "packet_received", label: "Packet received", state: "current", reached_at: "2026-12-20T08:00:00Z" },
        { value: "verified", label: "Docs verified", state: "upcoming", reached_at: null },
        { value: "entry_lodged", label: "Entry / IDF lodged", state: "upcoming", reached_at: null },
        { value: "duties_paid", label: "Duties paid", state: "upcoming", reached_at: null },
        { value: "customs_release", label: "Customs release", state: "upcoming", reached_at: null },
        { value: "gate_out", label: "Gate out / delivered", state: "upcoming", reached_at: null },
      ],
    },
    blockers: [
      {
        code: "missing:packing_list",
        sentence: "We are still waiting for your packing list.",
      },
    ],
    missing_documents: [{ document_type: "packing_list", label: "Packing list" }],
    received_documents: [
      { document_type: "commercial_invoice", label: "Commercial invoice", uploaded_at: "2026-12-20T08:00:00Z" },
    ],
    upload_options: [
      { document_type: "packing_list", label: "Packing list" },
      { document_type: "commercial_invoice", label: "Commercial invoice" },
    ],
    landed_cost: {
      available: true,
      currency: "USD",
      computed_at: "2026-12-21T09:00:00Z",
      figures: [
        { key: "fob", label: "Goods value (FOB)", amount: "100.00" },
        { key: "total", label: "Total landed cost", amount: "12160.00" },
      ],
      total: "12160.00",
      per_unit: "1216.00",
      charges: [{ description: "Clearing agent fee", currency: "KES", amount: "12000.00" }],
      note: "Prepared by your agent. Read-only: ask them about any figure.",
    },
    audit_trail: [
      {
        stage: "packet_received",
        label: "Packet received",
        sentence: "Your document packet reached your agent.",
        occurred_at: "2026-12-20T08:00:00Z",
      },
    ],
    questions: [],
    shared_at: "2026-12-20T07:00:00Z",
    ...overrides,
  };
}

function renderPortal(token = "11111111-1111-4111-8111-111111111111") {
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={[`/portal/${token}`]}>
        <Routes>
          <Route element={<PortalPage />} path="/portal/:token" />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  );
}

describe("the client portal", () => {
  beforeEach(() => {
    api.getPortal.mockReset();
    api.uploadToPortal.mockReset();
    api.askPortalQuestion.mockReset();
    api.getPortal.mockResolvedValue(payload());
  });

  it("shows the shipment, the blockers and the numbers in a stripped layout", async () => {
    renderPortal();

    expect(await screen.findByText("SHP-2026-0002")).toBeInTheDocument();
    expect(screen.getByText("Coast Customs")).toBeInTheDocument();
    expect(screen.getByLabelText("Clearance progress")).toBeInTheDocument();
    expect(screen.getByText("We are still waiting for your packing list.")).toBeInTheDocument();
    expect(screen.getByText("Goods value (FOB)")).toBeInTheDocument();
    expect(screen.getByText("USD 12160.00")).toBeInTheDocument();
    expect(screen.getByText("Your document packet reached your agent.")).toBeInTheDocument();

    // No terminal chrome: no sidebar, no header nav, no "New Shipment Packet".
    expect(document.querySelector("aside")).toBeNull();
    expect(screen.queryByText("New Shipment Packet")).toBeNull();
    expect(screen.queryByText("Control Tower")).toBeNull();
    expect(screen.queryByText("Shipments")).toBeNull();
  });

  it("says nothing is blocking clearance when the packet is clean", async () => {
    api.getPortal.mockResolvedValue(
      payload({ blockers: [], missing_documents: [], landed_cost: null }),
    );

    renderPortal();

    expect(await screen.findByText("Nothing is blocking clearance")).toBeInTheDocument();
    expect(
      screen.getByText("Your agent has not prepared a cost estimate for this shipment yet."),
    ).toBeInTheDocument();
  });

  it("uploads a missing document to the agent's queue", async () => {
    const user = userEvent.setup();
    api.uploadToPortal.mockResolvedValue({
      id: 9,
      document_type: "packing_list",
      label: "Packing list",
      filename: "list.pdf",
      uploaded_at: "2026-12-29T10:00:00Z",
    });
    renderPortal();
    await screen.findByText("SHP-2026-0002");

    const file = new File(["%PDF-1.4"], "list.pdf", { type: "application/pdf" });
    await user.upload(screen.getByLabelText("PDF file"), file);
    await user.click(screen.getByRole("button", { name: "Send document" }));

    await waitFor(() =>
      expect(api.uploadToPortal).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111", {
        document_type: "packing_list",
        file,
      }),
    );
    expect(await screen.findByText("Packing list sent")).toBeInTheDocument();
    // The page re-reads the shipment so the blocker it just cleared disappears.
    await waitFor(() => expect(api.getPortal).toHaveBeenCalledTimes(2));
  });

  it("keeps the send button dead until a file is chosen", async () => {
    renderPortal();
    await screen.findByText("SHP-2026-0002");

    expect(screen.getByRole("button", { name: "Send document" })).toBeDisabled();
  });

  it("shows the server's refusal when an upload fails", async () => {
    const user = userEvent.setup();
    api.uploadToPortal.mockRejectedValue(new Error("PDF only files are accepted."));
    renderPortal();
    await screen.findByText("SHP-2026-0002");

    await user.upload(
      screen.getByLabelText("PDF file"),
      new File(["x"], "list.pdf", { type: "application/pdf" }),
    );
    await user.click(screen.getByRole("button", { name: "Send document" }));

    expect(await screen.findByText("That upload did not go through")).toBeInTheDocument();
    // The refusal is shown twice on purpose: in the card, and in the toast that
    // reaches a client who has scrolled past the upload button.
    expect(screen.getAllByText("PDF only files are accepted.")).toHaveLength(2);
  });

  it("asks the agent a question and shows it waiting for a reply", async () => {
    const user = userEvent.setup();
    api.askPortalQuestion.mockResolvedValue({
      body: "When will the goods be released?",
      asked_by_name: "Amina",
      created_at: "2026-12-29T10:00:00Z",
    });
    renderPortal();
    await screen.findByText("SHP-2026-0002");

    const ask = screen.getByRole("button", { name: "Ask" });
    expect(ask).toBeDisabled();

    await user.type(screen.getByLabelText("Your question"), "When will the goods be released?");
    await user.type(screen.getByLabelText("Your name"), "Amina");
    await user.click(screen.getByRole("button", { name: "Ask" }));

    await waitFor(() =>
      expect(api.askPortalQuestion).toHaveBeenCalledWith(
        "11111111-1111-4111-8111-111111111111",
        { body: "When will the goods be released?", asked_by_name: "Amina" },
      ),
    );
    expect(await screen.findByText("Question sent")).toBeInTheDocument();
  });

  it("explains a withdrawn link without offering a retry that cannot work", async () => {
    const { ApiError } = await import("../../lib/api");
    api.getPortal.mockRejectedValue(
      new ApiError("This link has been withdrawn by your clearing agent.", 410),
    );

    renderPortal();

    expect(await screen.findByText("This link has been withdrawn")).toBeInTheDocument();
    expect(screen.getByText(/Ask them for a new one/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("treats an unknown link as a mistyped address, not a crash", async () => {
    const { ApiError } = await import("../../lib/api");
    api.getPortal.mockRejectedValue(new ApiError("Not found.", 404));

    renderPortal();

    expect(await screen.findByText("We could not find this shipment link")).toBeInTheDocument();
  });

  it("offers a retry when the failure might be transient", async () => {
    const user = userEvent.setup();
    api.getPortal.mockRejectedValueOnce(new Error("Network down"));
    api.getPortal.mockResolvedValue(payload());

    renderPortal();

    await user.click(await screen.findByRole("button", { name: "Try again" }));

    expect(await screen.findByText("SHP-2026-0002")).toBeInTheDocument();
  });

  it("lists questions already asked, awaiting reply", async () => {
    api.getPortal.mockResolvedValue(
      payload({
        questions: [
          {
            body: "Is the IDF ready?",
            asked_by_name: "",
            created_at: "2026-12-28T09:00:00Z",
            answered_at: null,
          },
        ],
      }),
    );

    renderPortal();

    expect(await screen.findByText("Is the IDF ready?")).toBeInTheDocument();
    expect(screen.getByText(/awaiting reply/)).toBeInTheDocument();
  });
});
