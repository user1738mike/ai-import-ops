import { Building2, CreditCard, LayoutGrid, Settings } from "lucide-react";
import { useMemo } from "react";
import { useNavigate } from "react-router-dom";

import { useStatusPreference, useThemePreference } from "../../lib/preferences";
import { useWorkspace } from "../../lib/workspace-store";
import type { Session } from "../../lib/types";
import ProfileDropdown, { type Account, type ProfileMenuItem } from "../kokonutui/profile-dropdown";
import { useSidebar } from "../ui/sidebar";

interface AccountMenuProps {
  session: Session;
  signingOut: boolean;
  onSignOut: () => void;
  onSwitchWorkspace: (id: number) => void;
  /** Opens the live "new importer client" dialog; the menu's add row. */
  onAddAccount?: () => void;
  /** Rail rows the sidebar adds: filter by client, clear the filter. */
  extraItems?: ProfileMenuItem[];
  /** Avatar-only rail: at 58px wide the trigger expands the rail instead. */
  collapsed?: boolean;
}

/** The person's avatar initials, from the username (the dropdown's own
 * fallback reads the account name, which here is the agency). */
function initialsFor(username: string): string {
  const parts = username.split(/[._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0]}${parts[1]![0]!}`.toUpperCase();
  }
  return username.slice(0, 2).toUpperCase();
}

/**
 * Binds the terminal's real session to the Kokonut profile dropdown.
 *
 * A workspace is an account here: the dropdown's own "Switch account" page is
 * the affordance a clerk with more than one tenant needs, and choosing a row
 * calls the same activation endpoint as the rail. The pristine dropdown has
 * one name line per account, so the agency carries it — rows on the switcher
 * stay distinguishable — while the email and the avatar initials stay the
 * signed-in person. The plan pill is the active workspace's real tier, or the
 * fact that the plan is unset; billing reports the truth. Nothing is faked:
 * no demo accounts, no remote face service (`face` stays off).
 *
 * The route rows navigate through React Router via `onSelect`; the dropdown's
 * `href` rows are plain anchors, which would reload the document. Status and
 * theme are device preferences held in lib/preferences.ts; sign-out is held
 * for a second, because it is the one row that ends the session.
 *
 * The collapsed rail is 58px and the upstream trigger is a 240px identity
 * card with no collapsed variant, so there the menu is an avatar button that
 * expands the rail to the full card; one more click opens the panel.
 */
export function AccountMenu({
  session,
  signingOut,
  onSignOut,
  onSwitchWorkspace,
  onAddAccount,
  extraItems,
  collapsed = false,
}: AccountMenuProps) {
  const { me } = useWorkspace();
  const [status, setStatus] = useStatusPreference();
  const [theme, setTheme] = useThemePreference();
  const navigate = useNavigate();
  const { setOpen } = useSidebar();

  const username = session.user?.username ?? "Signed in";
  const email = session.user?.email ?? "";
  const initials = initialsFor(username);
  const workspaceName = session.active_workspace?.name ?? "No workspace";

  const accounts = useMemo<Account[]>(
    () =>
      session.workspaces.map((workspace) => ({
        id: String(workspace.id),
        name: workspace.name,
        email,
        initials,
        // The pill beside the name: the real tier, or the fact that the plan
        // is unset. Never a made-up tier.
        plan:
          workspace.id === session.active_workspace?.id
            ? me?.plan.configured
              ? me.plan.label
              : "Not configured"
            : undefined,
      })),
    [email, initials, me, session.active_workspace?.id, session.workspaces],
  );

  const items = useMemo<ProfileMenuItem[]>(
    () => [
      {
        label: "Control Tower",
        icon: <LayoutGrid aria-hidden="true" className="size-4" />,
        onSelect: () => navigate("/shipments"),
      },
      {
        label: "Importer Clients",
        icon: <Building2 aria-hidden="true" className="size-4" />,
        onSelect: () => navigate("/clients"),
      },
      {
        label: "Agency Settings & KRA PIN",
        icon: <Settings aria-hidden="true" className="size-4" />,
        value: "⌘,",
        onSelect: () => navigate("/settings"),
      },
      {
        label: "Billing",
        icon: <CreditCard aria-hidden="true" className="size-4" />,
        onSelect: () => navigate("/billing"),
      },
      ...(extraItems ?? []),
    ],
    [extraItems, navigate],
  );

  if (collapsed) {
    return (
      <button
        aria-label={`Account menu for ${username}`}
        className="grid size-10 place-items-center rounded-full bg-stone-200 text-[13px] font-semibold text-stone-700 outline-none transition-colors hover:bg-stone-300 focus-visible:ring-2 focus-visible:ring-stone-400 dark:bg-stone-800 dark:text-stone-200 dark:hover:bg-stone-700"
        onClick={() => setOpen(true)}
        title={`${username} · ${workspaceName}`}
        type="button"
      >
        {initials}
      </button>
    );
  }

  return (
    <ProfileDropdown
      accounts={accounts}
      defaultAccountId={String(session.active_workspace?.id ?? accounts[0]?.id ?? "")}
      holdDuration={1000}
      items={items}
      onAccountChange={(account) => onSwitchWorkspace(Number(account.id))}
      onAddAccount={onAddAccount}
      onSignOut={signingOut ? undefined : onSignOut}
      onStatusChange={setStatus}
      onThemeChange={setTheme}
      status={status}
      theme={theme}
    />
  );
}
