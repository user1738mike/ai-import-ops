import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import ProfileDropdown, { type Account } from "./profile-dropdown";

// In this app an account is a workspace tenancy: the name line carries the
// agency and the email/initials carry the signed-in person.
const NAIROBI: Account = {
  id: "2",
  name: "Coast Customs Agency",
  email: "jane@coastcustoms.co.ke",
  initials: "JW",
  plan: "Agency",
};

const MOMBASA: Account = {
  id: "5",
  name: "Mombasa Imports",
  email: "jane@coastcustoms.co.ke",
  initials: "JW",
};

function renderMenu(
  accounts: Account[] = [NAIROBI],
  extra: Partial<React.ComponentProps<typeof ProfileDropdown>> = {},
) {
  return render(
    <ProfileDropdown accounts={accounts} defaultAccountId={accounts[0]?.id} {...extra} />,
  );
}

/** The trigger carries no aria-label upstream; its name is the identity text. */
const trigger = () =>
  screen.getByRole("button", { name: /jane@coastcustoms\.co\.ke/ });

/** The main page is the menu named for the active account. */
const mainMenu = (name: string = NAIROBI.name) =>
  screen.queryByRole("menu", { name });

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  const button = trigger();
  await user.click(button);
  await screen.findByRole("menu", { name: NAIROBI.name });
  return button;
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

  it("shows the account identity and plan in the trigger and the panel", async () => {
    const user = userEvent.setup();
    renderMenu();

    expect(trigger()).toHaveTextContent("Coast Customs Agency");
    expect(trigger()).toHaveTextContent("jane@coastcustoms.co.ke");

    await openMenu(user);
    // The identity header sits above the menu element, in the same page.
    const page = mainMenu()!.parentElement!;
    expect(within(page).getByText("Coast Customs Agency")).toBeInTheDocument();
    expect(within(page).getByText("jane@coastcustoms.co.ke")).toBeInTheDocument();
    // The plan pill beside the header identity.
    expect(within(page).getByText("Agency")).toBeInTheDocument();
  });

  it("falls back to initials rather than calling a remote avatar service", async () => {
    const user = userEvent.setup();
    const { container } = renderMenu([
      { id: "1", name: "Jane Wanjiru", email: "jane@coastcustoms.co.ke" },
    ]);

    // Name-derived initials, never an <img> and never a DiceBear request.
    expect(trigger().textContent).toContain("JW");
    expect(container.querySelector("img")).toBeNull();

    await user.click(trigger());
    await screen.findByRole("menu", { name: "Jane Wanjiru" });
    expect(container.innerHTML).not.toContain("dicebear");
  });

  it("switches account through onAccountChange", async () => {
    const user = userEvent.setup();
    const onAccountChange = vi.fn();
    renderMenu([NAIROBI, MOMBASA], { onAccountChange });
    await openMenu(user);

    await user.click(
      within(mainMenu()!).getByRole("menuitem", { name: /Switch account/ }),
    );
    await user.click(
      await screen.findByRole("menuitemradio", { name: /Mombasa Imports/ }),
    );

    expect(onAccountChange).toHaveBeenCalledWith(expect.objectContaining({ id: "5" }));
    // The panel returns to its main page under the new account's name.
    await screen.findByRole("menu", { name: "Mombasa Imports" });
  });

  it("does not offer a switcher for a single account", async () => {
    const user = userEvent.setup();
    renderMenu();
    await openMenu(user);

    // The second page always renders its own "back" row; only the main page's
    // entry is the switcher.
    expect(
      within(mainMenu()!).queryByRole("menuitem", { name: /Switch account/ }),
    ).toBeNull();
  });

  it("offers Add account for a single account with a handler", async () => {
    const user = userEvent.setup();
    const onAddAccount = vi.fn();
    renderMenu([NAIROBI], { onAddAccount });
    await openMenu(user);

    // Both pages carry an Add account row; the main page's is the live one.
    await user.click(
      within(mainMenu()!).getByRole("menuitem", { name: /Add account/ }),
    );

    expect(onAddAccount).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mainMenu()).toBeNull());
  });

  it("signs out only after the row is held for the full duration", async () => {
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
    // in jsdom; keyboard events dispatch cleanly.) A short hold that is
    // released early must not fire.
    signOut.focus();
    await user.keyboard("{Enter>}");
    await new Promise((resolve) => setTimeout(resolve, 120));
    await user.keyboard("{/Enter}");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(onSignOut).not.toHaveBeenCalled();

    signOut.focus();
    await user.keyboard("{Enter>}");
    expect(onSignOut).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(onSignOut).toHaveBeenCalledTimes(1);
    await user.keyboard("{/Enter}");
  });

  it("closes without firing when no sign-out handler is given", async () => {
    const user = userEvent.setup();
    renderMenu([NAIROBI], { holdDuration: 300 });
    await openMenu(user);

    const signOut = screen.getByRole("menuitem", { name: /Sign out/ });
    signOut.focus();
    await user.keyboard("{Enter>}");
    await new Promise((resolve) => setTimeout(resolve, 450));
    await user.keyboard("{/Enter}");

    await waitFor(() => expect(mainMenu()).toBeNull());
  });

  it("opens from the keyboard, walks the rows, and restores focus on Escape", async () => {
    const user = userEvent.setup();
    renderMenu([NAIROBI], {
      items: [
        { label: "Agency settings", onSelect: () => undefined },
        { label: "Importer clients", onSelect: () => undefined },
      ],
    });
    const button = trigger();
    button.focus();
    expect(button).toHaveFocus();

    await user.keyboard("{ArrowDown}");
    await screen.findByRole("menu", { name: NAIROBI.name });
    // The roving focus stops once per row group, on its checked radio: the
    // status group first, then the theme group, then the items.
    expect(screen.getByRole("menuitemradio", { name: "Online" })).toHaveFocus();

    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitemradio", { name: "System" })).toHaveFocus();

    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: /Agency settings/ })).toHaveFocus();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(button).toHaveFocus());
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

  it("renders an href item as a plain anchor (upstream behaviour)", async () => {
    const user = userEvent.setup();
    renderMenu([NAIROBI], { items: [{ label: "Billing", href: "/billing" }] });
    await openMenu(user);

    // The app's own rows navigate via onSelect instead; this pins what an
    // href does in the upstream component so the choice stays deliberate.
    const row = screen.getByRole("menuitem", { name: /Billing/ });
    expect(row.tagName).toBe("A");
    expect(row).toHaveAttribute("href", "/billing");
  });
});
