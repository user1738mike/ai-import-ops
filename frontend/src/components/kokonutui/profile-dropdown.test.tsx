import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ProfileDropdown, { type Account } from "./profile-dropdown";

const NAIROBI: Account = {
  id: "2",
  name: "Jane Wanjiru",
  email: "jane@coastcustoms.co.ke",
  agencyName: "Coast Customs Agency",
  kraPin: "P051234567X",
  role: "owner",
  plan: "Agency",
};

const MOMBASA: Account = {
  id: "5",
  name: "Jane Wanjiru",
  email: "jane@coastcustoms.co.ke",
  agencyName: "Mombasa Imports",
  kraPin: "",
  role: "admin",
};

function renderMenu(
  accounts: Account[] = [NAIROBI],
  extra: Partial<React.ComponentProps<typeof ProfileDropdown>> = {},
) {
  return render(<ProfileDropdown accounts={accounts} defaultAccountId={accounts[0]?.id} {...extra} />);
}

// Both pages of the panel carry role="menu"; the main page is the named one.
const mainMenu = () => screen.queryByRole("menu", { name: /Account menu for/ });

async function openMenu(
  user: ReturnType<typeof userEvent.setup>,
  container: HTMLElement = document.body,
) {
  const trigger = within(container).getByRole("button", { name: "Open profile menu" });
  await user.click(trigger);
  await screen.findByRole("menu", { name: /Account menu for/ });
  return trigger;
}

describe("ProfileDropdown", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    // jsdom has no pointer capture; the held sign-out uses it.
    Element.prototype.setPointerCapture = vi.fn();
    Element.prototype.releasePointerCapture = vi.fn();
  });

  it("shows the real identity, agency, role and KRA PIN", async () => {
    const user = userEvent.setup();
    const { container } = renderMenu();
    await openMenu(user);
    // Identity and the agency block sit above the menu rows, inside the panel.
    const panel = container.firstElementChild as HTMLElement;

    // The name also appears in the switcher page's account list; the header copy
    // is the one beside the agency block.
    expect(within(panel).getAllByText("Jane Wanjiru").length).toBeGreaterThan(0);
    expect(within(panel).getAllByText("jane@coastcustoms.co.ke").length).toBeGreaterThan(0);
    expect(within(panel).getAllByText("Coast Customs Agency").length).toBeGreaterThan(0);
    expect(within(panel).getByText("owner")).toBeInTheDocument();
    // Plan pill beside the name, plus the "Agency" term in the agency block.
    expect(within(panel).getAllByText("Agency")).toHaveLength(2);
    const pin = within(panel).getByText("P051234567X");
    expect(pin.className).toContain("font-mono");
  });

  it("says PIN not set in amber when the PIN is blank or malformed", async () => {
    const user = userEvent.setup();
    renderMenu([{ ...NAIROBI, kraPin: "" }]);
    const blank = renderMenu([{ ...NAIROBI, kraPin: "" }]);
    await openMenu(user, blank.container);
    expect(within(document.body).getByText("PIN not set").className).toContain("amber");
    expect(within(document.body).queryByText("P051234567X")).toBeNull();
    blank.unmount();

    const malformed = renderMenu([{ ...NAIROBI, kraPin: "P0512345X" }]);
    await openMenu(user, malformed.container);
    expect(within(document.body).getByText("PIN not set")).toBeInTheDocument();
    expect(within(document.body).queryByText("P0512345X")).toBeNull();
  });

  it("falls back to initials rather than calling a remote avatar service", async () => {
    const user = userEvent.setup();
    const { container } = renderMenu();
    // Initials, never an <img> and never a DiceBear request.
    expect(container.textContent).toContain("JW");
    expect(container.querySelector("img")).toBeNull();

    await openMenu(user);
    expect(container.innerHTML).not.toContain("dicebear");
  });

  it("switches agency through onAccountChange", async () => {
    const user = userEvent.setup();
    const onAccountChange = vi.fn();
    renderMenu([NAIROBI, MOMBASA], { onAccountChange });
    await openMenu(user);

    await user.click(within(mainMenu()!).getByRole("menuitem", { name: /Switch agency/ }));
    await user.click(await screen.findByRole("menuitemradio", { name: /Mombasa Imports/ }));

    expect(onAccountChange).toHaveBeenCalledWith(expect.objectContaining({ id: "5" }));
    await waitFor(() =>
      expect(screen.getByRole("menuitemradio", { name: /Mombasa Imports/ })).toBeInTheDocument(),
    );
  });

  it("does not offer a switcher for a single agency", async () => {
    const user = userEvent.setup();
    renderMenu();
    await openMenu(user);
    // The second page always renders its own "back" row; only the main page's
    // entry is the switcher.
    const menu = mainMenu()!;
    expect(within(menu).queryByRole("menuitem", { name: /Switch agency/ })).toBeNull();
  });

  it("signs out only after the row is held", async () => {
    const user = userEvent.setup();
    const onSignOut = vi.fn();
    renderMenu([NAIROBI], { onSignOut, holdDuration: 300 });
    await openMenu(user);

    const signOut = screen.getByRole("menuitem", { name: /Sign out/ });
    await user.click(signOut);
    expect(onSignOut).not.toHaveBeenCalled();

    // Press-and-hold via keyboard: Enter keydown starts the same hold timer
    // the pointer uses (300ms here); the wait lets it fire with the key still
    // down. (userEvent.pointer refuses targets under pointer-events:none
    // ancestors and raw dispatched PointerEvents do not reach React handlers
    // in jsdom; keyboard events dispatch cleanly.)
    signOut.focus();
    await user.keyboard("{Enter>}");
    expect(onSignOut).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(onSignOut).toHaveBeenCalledTimes(1);
    await user.keyboard("{/Enter}");
  });

  it("renders Sign out disabled, with the reason, when sign-out is not configured", async () => {
    const user = userEvent.setup();
    const onSignOut = vi.fn();
    renderMenu([NAIROBI], { onSignOut, signOutDisabled: true });
    await openMenu(user);

    const signOut = screen.getByRole("menuitem", { name: /Sign out/ });
    expect(signOut).toBeDisabled();
    expect(signOut).toHaveAttribute("title", "Sign-out not configured");
    await user.click(signOut);
    expect(onSignOut).not.toHaveBeenCalled();
  });

  it("opens from the keyboard, walks the items, and restores focus on Escape", async () => {
    const user = userEvent.setup();
    renderMenu([NAIROBI], {
      items: [
        { label: "Agency settings", onSelect: () => undefined },
        { label: "Importer clients", onSelect: () => undefined },
      ],
    });
    const trigger = screen.getByRole("button", { name: "Open profile menu" });
    trigger.focus();
    expect(trigger).toHaveFocus();

    await user.keyboard("{ArrowDown}");
    await screen.findByRole("menu", { name: /Account menu for/ });
    expect(screen.getByRole("menuitem", { name: /Agency settings/ })).toHaveFocus();

    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: /Importer clients/ })).toHaveFocus();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(mainMenu()).toBeNull();
  });

  it("runs a menu item's action and closes", async () => {
    const user = userEvent.setup();
    const onOpenShortcuts = vi.fn();
    renderMenu([NAIROBI], {
      items: [{ label: "Keyboard shortcuts", value: "?", onSelect: onOpenShortcuts }],
    });
    await openMenu(user);

    await user.click(screen.getByRole("menuitem", { name: /Keyboard shortcuts/ }));

    expect(onOpenShortcuts).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mainMenu()).toBeNull());
  });
  it("collapses to a titled avatar that still opens the full panel", async () => {
    const user = userEvent.setup();
    const { container } = renderMenu([NAIROBI], {
      collapsed: true,
      items: [{ label: "Control Tower", href: "/shipments" }],
    });

    // The trigger is the avatar alone: 40px, tooltipped, with no identity text.
    const trigger = screen.getByRole("button", { name: "Open profile menu" });
    expect(trigger).toHaveClass("size-10");
    expect(trigger).toHaveAttribute("title", "Jane Wanjiru");
    expect(within(trigger).queryByText("Jane Wanjiru")).toBeNull();
    expect(trigger.textContent).toContain("JW");

    await user.click(trigger);
    const menu = await screen.findByRole("menu", { name: /Account menu for Jane Wanjiru/ });
    expect(within(menu).getByRole("menuitem", { name: /Control Tower/ })).toBeInTheDocument();
    // The panel keeps its 288px width whatever the trigger does.
    const panel = container.querySelector<HTMLElement>("[style*='width: 288px']");
    expect(panel).not.toBeNull();
  });

  it("pushes an in-app route instead of loading a document", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route
            path="/"
            element={
              <ProfileDropdown
                accounts={[NAIROBI]}
                items={[{ label: "Agency settings", href: "/settings", value: "⌘," }]}
              />
            }
          />
          <Route path="/settings" element={<p>Settings route</p>} />
        </Routes>
      </MemoryRouter>,
    );
    await user.click(screen.getByRole("button", { name: "Open profile menu" }));
    const menu = await screen.findByRole("menu", { name: /Account menu for Jane Wanjiru/ });
    // Inside a router an href row is a button: the router owns the navigation.
    const row = within(menu).getByRole("menuitem", { name: /Agency settings/ });
    expect(row.tagName).toBe("BUTTON");
    await user.click(row);

    expect(await screen.findByText("Settings route")).toBeInTheDocument();
  });

  it("keeps a plain anchor when the host has no router", async () => {
    const user = userEvent.setup();
    renderMenu([NAIROBI], { items: [{ label: "Agency settings", href: "/settings" }] });
    await openMenu(user);
    // No router to push to, so the row stays a real anchor: it still works.
    const row = screen.getByRole("menuitem", { name: /Agency settings/ });
    expect(row.tagName).toBe("A");
    expect(row).toHaveAttribute("href", "/settings");
  });

  it("explains a disabled sign-out with the reason the caller gave", async () => {
    const user = userEvent.setup();
    renderMenu([NAIROBI], { signOutDisabled: true, signOutDisabledReason: "Signing out…" });
    await openMenu(user);
    expect(screen.getByRole("menuitem", { name: /Sign out/ })).toHaveAttribute(
      "title",
      "Signing out…",
    );
  });
});
