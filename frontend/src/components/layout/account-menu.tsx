import { Building2, CreditCard, LayoutGrid, Settings } from "lucide-react";
import { useMemo } from "react";

import { useStatusPreference, useThemePreference } from "../../lib/preferences";
import { planLabel, useWorkspace } from "../../lib/workspace-store";
import type { Session } from "../../lib/types";
import ProfileDropdown, { type Account, type ProfileMenuItem } from "../kokonutui/profile-dropdown";

interface AccountMenuProps {
  session: Session;
  signingOut: boolean;
  onSignOut: () => void;
  onSwitchWorkspace: (id: number) => void;
  /** Opens the live "new importer client" dialog; the menu's add row. */
  onAddAccount?: () => void;
  /** Rail rows the sidebar adds: filter by client, clear the filter. */
  extraItems?: ProfileMenuItem[];
  /** Avatar-and-name trigger for the rail when it is open. */
  compact?: boolean;
  /** Avatar-only trigger for the 58px rail. */
  collapsed?: boolean;
}

/**
 * Binds the terminal's real session to the Kokonut profile dropdown.
 *
 * A workspace is an account here: the dropdown's own "Switch agency" page is the
 * affordance a clerk with more than one tenant needs, and it calls the same
 * activation endpoint as the rail. Every value comes from the server — the user
 * from the session, the agency name, role and KRA PIN from the active workspace.
 * A blank or malformed PIN reads "PIN not set"; nothing is invented.
 *
 * The three route rows are `href`s, which the dropdown pushes through React
 * Router, so choosing Control Tower is a client-side navigation. Status and
 * theme are device preferences held in lib/preferences.ts; sign-out is held for
 * a second, because it is the one row that ends the session.
 */
export function AccountMenu({
  session,
  signingOut,
  onSignOut,
  onSwitchWorkspace,
  onAddAccount,
  extraItems,
  compact = false,
  collapsed = false,
}: AccountMenuProps) {
  const { me } = useWorkspace();
  const [status, setStatus] = useStatusPreference();
  const [theme, setTheme] = useThemePreference();

  const accounts = useMemo<Account[]>(
    () =>
      session.workspaces.map((workspace) => ({
        id: String(workspace.id),
        name: session.user?.username ?? "Signed in",
        email: session.user?.email ?? "",
        // The pill beside the name: the real tier, or the fact that the plan is
        // unset. Never a made-up tier — billing reports the truth.
        plan:
          workspace.id === session.active_workspace?.id
            ? me?.plan.configured
              ? me.plan.label
              : "Not configured"
            : undefined,
        agencyName: workspace.name,
        kraPin: workspace.kra_pin ?? "",
        role: workspace.role ?? "",
      })),
    [me, session.active_workspace?.id, session.user?.email, session.user?.username, session.workspaces],
  );

  const items = useMemo<ProfileMenuItem[]>(
    () => [
      {
        label: "Control Tower",
        icon: <LayoutGrid aria-hidden="true" className="size-4" />,
        href: "/shipments",
      },
      {
        label: "Importer Clients",
        icon: <Building2 aria-hidden="true" className="size-4" />,
        href: "/clients",
      },
      {
        label: "Agency Settings & KRA PIN",
        icon: <Settings aria-hidden="true" className="size-4" />,
        value: "⌘,",
        href: "/settings",
      },
      {
        label: "Billing",
        icon: <CreditCard aria-hidden="true" className="size-4" />,
        href: "/billing",
      },
      ...(extraItems ?? []),
    ],
    [extraItems],
  );

  const workspaceName = session.active_workspace?.name ?? "No workspace";

  return (
    <ProfileDropdown
      accounts={accounts}
      className={compact ? "w-full" : undefined}
      collapsed={collapsed}
      compact={compact}
      defaultAccountId={String(session.active_workspace?.id ?? accounts[0]?.id ?? "")}
      holdDuration={1000}
      items={items}
      onAccountChange={(account) => onSwitchWorkspace(Number(account.id))}
      onAddAccount={onAddAccount}
      onSignOut={onSignOut}
      onStatusChange={setStatus}
      onThemeChange={setTheme}
      signOutDisabled={signingOut || session.user === null}
      signOutDisabledReason={signingOut ? "Signing out…" : "Sign-out not configured"}
      status={status}
      theme={theme}
      triggerTitle={
        collapsed
          ? `${session.user?.username ?? "Signed in"} · ${workspaceName}`
          : undefined
      }
      triggerExtra={
        compact ? (
          <span className="flex min-w-0 flex-col group-data-[collapsible=icon]:hidden">
            <span className="truncate text-[12px] font-semibold tracking-tight text-stone-900">
              {workspaceName}
            </span>
            <span className="truncate font-mono text-[10px] tabular-nums text-stone-500">
              {[planLabel(me), session.active_workspace?.role].filter(Boolean).join(" · ")}
            </span>
          </span>
        ) : undefined
      }
    />
  );
}
