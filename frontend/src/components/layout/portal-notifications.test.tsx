import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NotificationFeed } from "../../lib/types";
import { ToastProvider } from "../ui/toast";
import { PortalNotifications } from "./portal-notifications";

const api = vi.hoisted(() => ({
  getNotifications: vi.fn(),
  markNotificationsRead: vi.fn(),
}));

vi.mock("../../lib/api", async () => {
  const actual = await vi.importActual<typeof import("../../lib/api")>("../../lib/api");
  return { ...actual, ...api };
});

function feed(overrides: Partial<NotificationFeed> = {}): NotificationFeed {
  return {
    unread_count: 1,
    notifications: [
      {
        id: 3,
        shipment_id: 7,
        shipment_reference: "SHP-2026-0002",
        kind: "portal_question",
        kind_label: "Question from the portal",
        title: "Mombasa Imports Ltd asked a question",
        body: "When will the goods be released?",
        actor_label: "Mombasa Imports Ltd",
        created_at: "2026-12-29T10:00:00Z",
        read_at: null,
        unread: true,
      },
    ],
    ...overrides,
  };
}

function renderBell() {
  render(
    <ToastProvider>
      <MemoryRouter>
        <PortalNotifications />
      </MemoryRouter>
    </ToastProvider>,
  );
}

describe("the client activity badge", () => {
  beforeEach(() => {
    api.getNotifications.mockReset();
    api.markNotificationsRead.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("carries the unread count in the header", async () => {
    api.getNotifications.mockResolvedValue(feed({ unread_count: 3 }));

    renderBell();

    expect(await screen.findByTestId("portal-notification-badge")).toHaveTextContent("3");
    expect(screen.getByRole("button", { name: "3 new client updates" })).toBeInTheDocument();
  });

  it("stays quiet when the client has done nothing", async () => {
    api.getNotifications.mockResolvedValue({ unread_count: 0, notifications: [] });

    renderBell();

    await waitFor(() => expect(api.getNotifications).toHaveBeenCalled());
    expect(screen.queryByTestId("portal-notification-badge")).toBeNull();
    expect(screen.getByRole("button", { name: "Client updates" })).toBeInTheDocument();
  });

  it("lists what arrived and marks it read", async () => {
    const user = userEvent.setup();
    api.getNotifications.mockResolvedValue(feed());
    api.markNotificationsRead.mockResolvedValue({ unread_count: 0, marked: 1 });

    renderBell();
    await user.click(await screen.findByRole("button", { name: "1 new client updates" }));

    expect(await screen.findByText("Mombasa Imports Ltd asked a question")).toBeInTheDocument();
    expect(screen.getByText("When will the goods be released?")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Mark all read" }));

    await waitFor(() => expect(api.markNotificationsRead).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId("portal-notification-badge")).toBeNull());
  });

  it("toasts when something new arrives, but not on the first load", async () => {
    vi.useFakeTimers();
    api.getNotifications
      .mockResolvedValueOnce(feed({ unread_count: 1 }))
      .mockResolvedValue(
        feed({
          unread_count: 2,
          notifications: [
            {
              ...feed().notifications[0],
              id: 4,
              kind: "portal_upload",
              title: "Mombasa Imports Ltd uploaded a packing list",
              body: "list.pdf is waiting in the document queue.",
            },
            ...feed().notifications,
          ],
        }),
      );

    render(
      <ToastProvider>
        <MemoryRouter>
          <PortalNotifications />
        </MemoryRouter>
      </ToastProvider>,
    );

    await vi.waitFor(() => expect(api.getNotifications).toHaveBeenCalledTimes(1));
    // Nothing is announced for activity that predates the page.
    expect(screen.queryByText("Mombasa Imports Ltd asked a question")).toBeNull();

    await vi.advanceTimersByTimeAsync(20_000);

    await vi.waitFor(() => expect(api.getNotifications).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(
        screen.getByText("Mombasa Imports Ltd uploaded a packing list"),
      ).toBeInTheDocument(),
    );
  });

  it("says so when the check itself fails, and offers a retry", async () => {
    const user = userEvent.setup();
    api.getNotifications.mockRejectedValueOnce(new Error("Network down"));
    api.getNotifications.mockResolvedValue(feed({ unread_count: 0, notifications: [] }));

    renderBell();
    await user.click(await screen.findByRole("button", { name: "Client updates" }));

    expect(await screen.findByText("Network down")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(
      await screen.findByText(/No client activity yet/),
    ).toBeInTheDocument();
  });
});
