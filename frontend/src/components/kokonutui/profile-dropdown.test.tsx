import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ProfileDropdown, { type ProfileDropdownProps } from "./profile-dropdown";

const BASE: ProfileDropdownProps = {
  name: "Jane Wanjiru",
  email: "jane@coastcustoms.co.ke",
  agencyName: "Coast Customs Agency",
  kraPin: "P051234567X",
  role: "owner",
};

function renderMenu(overrides: Partial<ProfileDropdownProps> = {}) {
  return render(
    <MemoryRouter>
      <ProfileDropdown {...BASE} {...overrides} />
    </MemoryRouter>,
  );
}

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  const trigger = screen.getByRole("button", { name: "Open profile menu" });
  await user.click(trigger);
  await screen.findByRole("menu");
  return trigger;
}

describe("ProfileDropdown", () => {
  beforeEach(() => {
    // jsdom has no ResizeObserver; the panel observes its own height.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  it("shows the real identity, agency, role and KRA PIN", async () => {
    const user = userEvent.setup();
    renderMenu();
    await openMenu(user);

    expect(screen.getByText("Jane Wanjiru")).toBeInTheDocument();
    expect(screen.getByText("jane@coastcustoms.co.ke")).toBeInTheDocument();
    expect(screen.getByText("Coast Customs Agency")).toBeInTheDocument();
    expect(screen.getByText("owner")).toBeInTheDocument();
    const pin = screen.getByText("P051234567X");
    expect(pin).toBeInTheDocument();
    expect(pin.className).toContain("font-mono");
  });

  it("says PIN not set in amber when the PIN is missing or malformed", async () => {
    const user = userEvent.setup();
    renderMenu({ kraPin: "" });
    await openMenu(user);

    const chip = screen.getByText("PIN not set");
    expect(chip.className).toContain("amber");
    expect(screen.queryByText("P051234567X")).toBeNull();
  });

  it("rejects a malformed PIN as firmly as a missing one", async () => {
    const user = userEvent.setup();
    renderMenu({ kraPin: "P0512345X" });
    await openMenu(user);

    expect(screen.getByText("PIN not set")).toBeInTheDocument();
    expect(screen.queryByText("P0512345X")).toBeNull();
  });

  it("falls back to initials when no avatar is set, and renders one when it is", async () => {
    const user = userEvent.setup();
    const { unmount } = renderMenu();
    await openMenu(user);
    expect(screen.getAllByText("JW").length).toBeGreaterThan(0);
    expect(screen.queryByRole("img")).toBeNull();
    unmount();

    const { container } = renderMenu({ avatarUrl: "https://example.test/avatar.png" });
    const avatar = container.querySelector("img");
    expect(avatar).toHaveAttribute("src", "https://example.test/avatar.png");
    expect(container.textContent).not.toContain("JW");
  });

  it("calls onSignOut when Sign out is chosen", async () => {
    const user = userEvent.setup();
    const onSignOut = vi.fn();
    renderMenu({ onSignOut });
    await openMenu(user);

    await user.click(screen.getByRole("menuitem", { name: /Sign out/ }));

    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it("disables Sign out, with a reason, when sign-out is not configured", async () => {
    const user = userEvent.setup();
    const onSignOut = vi.fn();
    renderMenu({ onSignOut, signOutDisabled: true });
    await openMenu(user);

    const signOut = screen.getByRole("menuitem", { name: /Sign out/ });
    expect(signOut).toBeDisabled();
    expect(signOut).toHaveAttribute("title", "Sign-out not configured");
    await user.click(signOut);
    expect(onSignOut).not.toHaveBeenCalled();
  });

  it("opens from the keyboard, walks the items, and restores focus on Escape", async () => {
    const user = userEvent.setup();
    const trigger = renderMenu() && screen.getByRole("button", { name: "Open profile menu" });
    trigger.focus();
    expect(trigger).toHaveFocus();

    await user.keyboard("{ArrowDown}");
    await screen.findByRole("menu");
    expect(screen.getByRole("menuitem", { name: /Agency settings/ })).toHaveFocus();

    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: /Importer clients/ })).toHaveFocus();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens the keyboard-shortcuts overlay from the menu", async () => {
    const user = userEvent.setup();
    const onOpenShortcuts = vi.fn();
    renderMenu({ onOpenShortcuts });
    await openMenu(user);

    await user.click(screen.getByRole("menuitem", { name: /Keyboard shortcuts/ }));

    expect(onOpenShortcuts).toHaveBeenCalledTimes(1);
  });
});
