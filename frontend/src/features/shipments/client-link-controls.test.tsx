import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../components/ui/toast";
import type { ClientPortalLink } from "../../lib/types";
import { ClientLinkControls } from "./client-link-controls";

const api = vi.hoisted(() => ({
  createClientLink: vi.fn(),
  revokeClientLink: vi.fn(),
}));

vi.mock("../../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../../lib/api")>("../../lib/api");
  return { ...actual, ...api };
});

function link(overrides: Partial<ClientPortalLink> = {}): ClientPortalLink {
  return {
    id: 4,
    token: "11111111-1111-4111-8111-111111111111",
    portal_path: "/portal/11111111-1111-4111-8111-111111111111",
    is_active: true,
    created_at: "2026-12-20T08:00:00Z",
    revoked_at: null,
    last_viewed_at: null,
    ...overrides,
  };
}

function renderControls(current: ClientPortalLink | null, onChanged = vi.fn()) {
  render(
    <ToastProvider>
      <ClientLinkControls link={current} onChanged={onChanged} shipmentId={7} />
    </ToastProvider>,
  );
  return onChanged;
}

describe("the shipment header's client link controls", () => {
  beforeEach(() => {
    api.createClientLink.mockReset();
    api.revokeClientLink.mockReset();
  });

  it("offers Share when nothing is shared, and nothing else", () => {
    renderControls(null);

    expect(screen.getByRole("button", { name: "Share client link" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy client link" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Revoke client link" })).toBeNull();
  });

  it("shares a link, says so, and refreshes the shipment", async () => {
    const user = userEvent.setup();
    api.createClientLink.mockResolvedValue(link());
    const onChanged = renderControls(null);

    await user.click(screen.getByRole("button", { name: "Share client link" }));

    await waitFor(() => expect(api.createClientLink).toHaveBeenCalledWith(7));
    expect(await screen.findByText("Client link ready")).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
  });

  it("says when the link it made replaced an older one", async () => {
    const user = userEvent.setup();
    api.createClientLink.mockResolvedValue(link({ rotated: true }));
    renderControls(null);

    await user.click(screen.getByRole("button", { name: "Share client link" }));

    expect(await screen.findByText("New client link created")).toBeInTheDocument();
  });

  it("copies the link to the clipboard and toasts", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    renderControls(link());

    await user.click(screen.getByRole("button", { name: "Copy client link" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        `${window.location.origin}/portal/11111111-1111-4111-8111-111111111111`,
      ),
    );
    expect(await screen.findByText("Link copied")).toBeInTheDocument();
  });

  it("shows the URL itself when the clipboard refuses", async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    renderControls(link());

    await user.click(screen.getByRole("button", { name: "Copy client link" }));

    expect(await screen.findByText(/Copy failed/)).toBeInTheDocument();
    expect(screen.getByText(/\/portal\/11111111-1111-4111-8111-111111111111/)).toBeInTheDocument();
  });

  it("asks before revoking, then revokes and refreshes", async () => {
    const user = userEvent.setup();
    api.revokeClientLink.mockResolvedValue(link({ is_active: false, revoked_at: "2026-12-29T10:00:00Z" }));
    const onChanged = renderControls(link());

    await user.click(screen.getByRole("button", { name: "Revoke client link" }));
    expect(await screen.findByText("Revoke this client link?")).toBeInTheDocument();
    expect(api.revokeClientLink).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Revoke link" }));

    await waitFor(() => expect(api.revokeClientLink).toHaveBeenCalledWith(7));
    expect(await screen.findByText("Client link revoked")).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
  });

  it("keeps the link when the clerk changes their mind", async () => {
    const user = userEvent.setup();
    renderControls(link());

    await user.click(screen.getByRole("button", { name: "Revoke client link" }));
    await user.click(await screen.findByRole("button", { name: "Keep link" }));

    await waitFor(() => expect(screen.queryByText("Revoke this client link?")).toBeNull());
    expect(api.revokeClientLink).not.toHaveBeenCalled();
  });

  it("surfaces a failed share instead of quietly doing nothing", async () => {
    const user = userEvent.setup();
    api.createClientLink.mockRejectedValue(new Error("This shipment is not yours."));
    renderControls(null);

    await user.click(screen.getByRole("button", { name: "Share client link" }));

    expect(await screen.findByText("Could not create a link")).toBeInTheDocument();
    expect(screen.getAllByText("This shipment is not yours.").length).toBeGreaterThan(0);
  });
});
