import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { InboxSettingsCard } from "./inbox-settings-card";

const apiMocks = vi.hoisted(() => ({
  getInboxSettings: vi.fn(),
  updateInboxSettings: vi.fn(),
}));

vi.mock("../../lib/api", () => ({
  ...apiMocks,
  ApiError: class ApiError extends Error {},
}));

const forwarding = {
  mode: "forward" as const,
  forward_address: "inbox+8f2c@inbox.ai-import-ops.co.ke",
  imap: { host: "", port: null, username: "", password_set: false },
  imap_configured: false,
  last_ingested_at: "2026-12-26T08:00:00Z",
};

describe("InboxSettingsCard", () => {
  beforeEach(() => {
    apiMocks.getInboxSettings.mockResolvedValue(forwarding);
  });

  it("shows the forwarding address and its last ingest, without inventing a mailbox", async () => {
    render(<InboxSettingsCard />);

    expect(
      await screen.findByText("inbox+8f2c@inbox.ai-import-ops.co.ke"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Copy forwarding address")).toBeInTheDocument();
    expect(screen.getByText("Forwarding address")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Advanced: connect IMAP directly/i }),
    ).toBeInTheDocument();
    // The mailbox form stays closed until the clerk asks for it.
    expect(screen.queryByLabelText("Host")).not.toBeInTheDocument();
  });

  it("surfaces a failed read with a working retry", async () => {
    const user = userEvent.setup();
    apiMocks.getInboxSettings.mockRejectedValueOnce(new Error("Settings unavailable."));
    render(<InboxSettingsCard />);

    expect(await screen.findByText("Settings unavailable.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry Request" }));
    expect(
      await screen.findByText("inbox+8f2c@inbox.ai-import-ops.co.ke"),
    ).toBeInTheDocument();
  });

  it("saves an IMAP mailbox behind the advanced disclosure and reports it", async () => {
    const user = userEvent.setup();
    apiMocks.updateInboxSettings.mockResolvedValue({
      ...forwarding,
      mode: "imap",
      imap: { host: "imap.gmail.com", port: 993, username: "docs@agency.co.ke", password_set: true },
      imap_configured: true,
    });
    render(<InboxSettingsCard />);

    await user.click(
      await screen.findByRole("button", { name: /Advanced: connect IMAP directly/i }),
    );
    await user.type(await screen.findByLabelText("Host"), "imap.gmail.com");
    await user.type(screen.getByLabelText("Port"), "993");
    await user.type(screen.getByLabelText("Username"), "docs@agency.co.ke");
    await user.type(screen.getByLabelText("App password"), "app-password");
    await user.click(screen.getByRole("button", { name: /Save mailbox/i }));

    await waitFor(() =>
      expect(apiMocks.updateInboxSettings).toHaveBeenCalledWith({
        mode: "imap",
        imap: {
          host: "imap.gmail.com",
          port: 993,
          username: "docs@agency.co.ke",
          password: "app-password",
        },
      }),
    );
    expect(
      await screen.findByText("Mailbox saved. The next poll reads unread messages."),
    ).toBeInTheDocument();
    expect(screen.getByText("IMAP mailbox")).toBeInTheDocument();
  });

  it("keeps the server's refusal in front of the clerk", async () => {
    const user = userEvent.setup();
    apiMocks.updateInboxSettings.mockRejectedValueOnce(
      new Error("imap: An IMAP mailbox needs a host, a username, and a password."),
    );
    render(<InboxSettingsCard />);

    await user.click(
      await screen.findByRole("button", { name: /Advanced: connect IMAP directly/i }),
    );
    await user.click(await screen.findByRole("button", { name: /Save mailbox/i }));

    expect(await screen.findByText(/needs a host, a username, and a password/)).toBeInTheDocument();
  });
});
