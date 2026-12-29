import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { InboxSettingsCard } from "./inbox-settings-card";

const apiMocks = vi.hoisted(() => ({
  getInboxSettings: vi.fn(),
  updateInboxSettings: vi.fn(),
  testInboxSettingsConnection: vi.fn(),
}));

vi.mock("../../lib/api", () => ({
  ...apiMocks,
  ApiError: class ApiError extends Error {},
}));

const forwarding = {
  mode: "forward" as const,
  forward_address: "inbox+8f2c@inbox.ai-import-ops.co.ke",
  imap: { host: "", port: null, security_mode: "ssl" as const, username: "", password_set: false },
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
    expect(screen.getByText("Forward Documents to Your Inbox")).toBeInTheDocument();
    await userEvent.setup().click(
      screen.getByRole("button", { name: "View Setup Instructions" }),
    );
    expect(screen.getByText(/always reviewed before it is filed/)).toBeInTheDocument();
    expect(screen.getByText("Forwarding address")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Connect Email Account Directly/i }),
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
      imap: { host: "imap.gmail.com", port: 993, security_mode: "ssl" as const, username: "docs@agency.co.ke", password_set: true },
      imap_configured: true,
    });
    render(<InboxSettingsCard />);

    await user.click(
      await screen.findByRole("button", { name: /Connect Email Account Directly/i }),
    );
    await user.type(await screen.findByLabelText("Host"), "imap.gmail.com");
    await user.type(screen.getByLabelText("Port"), "993");
    await user.type(screen.getByLabelText("Username"), "docs@agency.co.ke");
    await user.type(screen.getByLabelText("App password"), "app-password");
    await user.click(screen.getByRole("button", { name: /Save Connection/i }));

    await waitFor(() =>
      expect(apiMocks.updateInboxSettings).toHaveBeenCalledWith({
        mode: "imap",
        imap: {
          host: "imap.gmail.com",
          port: 993,
          security_mode: "ssl",
          username: "docs@agency.co.ke",
          password: "app-password",
        },
      }),
    );
    expect(
      await screen.findByText("Connection saved. The next poll reads unread messages."),
    ).toBeInTheDocument();
    expect(screen.getByText("IMAP mailbox")).toBeInTheDocument();
  });

  it("tests the connection from the form without saving the password", async () => {
    const user = userEvent.setup();
    apiMocks.testInboxSettingsConnection.mockResolvedValue({
      ok: true,
      message: "Connection succeeded.",
    });
    render(<InboxSettingsCard />);

    await user.click(
      await screen.findByRole("button", { name: /Connect Email Account Directly/i }),
    );
    await user.type(await screen.findByLabelText("Host"), "imap.gmail.com");
    await user.type(screen.getByLabelText("Username"), "docs@agency.co.ke");
    await user.type(screen.getByLabelText("App password"), "app-password");
    await user.click(screen.getByRole("button", { name: "Test Connection" }));

    await waitFor(() =>
      expect(apiMocks.testInboxSettingsConnection).toHaveBeenCalledWith({
        imap: expect.objectContaining({
          host: "imap.gmail.com",
          security_mode: "ssl",
          password: "app-password",
        }),
      }),
    );
    expect(await screen.findByText("Connection succeeded.")).toBeInTheDocument();
    expect(apiMocks.updateInboxSettings).not.toHaveBeenCalled();
  });

  it("keeps the server's refusal in front of the clerk", async () => {
    const user = userEvent.setup();
    apiMocks.updateInboxSettings.mockRejectedValueOnce(
      new Error("imap: An IMAP mailbox needs a host, a username, and a password."),
    );
    render(<InboxSettingsCard />);

    await user.click(
      await screen.findByRole("button", { name: /Connect Email Account Directly/i }),
    );
    await user.click(await screen.findByRole("button", { name: /Save Connection/i }));

    expect(await screen.findByText(/needs a host, a username, and a password/)).toBeInTheDocument();
  });
});
