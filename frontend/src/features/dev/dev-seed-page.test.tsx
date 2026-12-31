import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../components/ui/toast";
import { DevSeedPage } from "./dev-seed-page";

const api = vi.hoisted(() => ({
  seedAcdTestShipment: vi.fn(),
  deleteAcdTestShipments: vi.fn(),
}));

vi.mock("../../lib/api", () => ({ ...api }));

describe("DevSeedPage", () => {
  beforeEach(() => {
    api.seedAcdTestShipment.mockReset();
    api.deleteAcdTestShipments.mockReset();
    api.seedAcdTestShipment.mockResolvedValue({
      id: 42,
      reference: "TEST-ACD-GOOD",
      passed: true,
      stale: false,
      missing_documents: [],
      discrepancies: [],
    });
    api.deleteAcdTestShipments.mockResolvedValue({ deleted: ["TEST-ACD-GOOD"] });
  });

  it("seeds the good packet and links to Verify", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ToastProvider>
          <DevSeedPage />
        </ToastProvider>
      </MemoryRouter>,
    );

    await user.click(
      screen.getByRole("button", { name: "Seed Good ACD Shipment" }),
    );

    await waitFor(() => expect(api.seedAcdTestShipment).toHaveBeenCalledWith("good"));
    expect((await screen.findAllByText("TEST-ACD-GOOD")).length).toBeGreaterThan(0);
    expect(
      screen.getAllByRole("link", { name: "Open Verify" })[0],
    ).toHaveAttribute("href", "/shipments/42/verify");
  });

  it("deletes the test shipments", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ToastProvider>
          <DevSeedPage />
        </ToastProvider>
      </MemoryRouter>,
    );

    await user.click(screen.getByRole("button", { name: "Delete Test Shipments" }));

    await waitFor(() => expect(api.deleteAcdTestShipments).toHaveBeenCalled());
    expect(await screen.findByText("Test shipments deleted")).toBeInTheDocument();
  });
});
