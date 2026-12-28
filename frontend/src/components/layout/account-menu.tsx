"use client";

import { Building2, Keyboard, Settings } from "lucide-react";
import { useMemo } from "react";
import { useNavigate } from "react-router-dom";

import { useShortcuts } from "../../lib/shortcuts-store";
import { planLabel, useWorkspace } from "../../lib/workspace-store";
import type { Session } from "../../lib/types";
import ProfileDropdown, { type Account, type ProfileMenuItem } from "../kokonutui/profile-dropdown";

interface AccountMenuProps {
  session: Session;
  signingOut: boolean;
  onSignOut: () => void;
  onSwitchWorkspace: (id: number) => void;
  /** Avatar-only trigger, for the rail footer. */
  compact?: boolean;
}

/**
 * Binds the terminal's real session to the Kokonut profile dropdown.
 *
 * A workspace is an account here: the dropdown's own "Switch agency" page is the
 * affordance a clerk with more than one tenant needs, and it calls the same
 * activation endpoint as the rail. Every value comes from the server — the user
 * from the session, the agency name, role and KRA PIN from the active workspace.
 * A blank or malformed PIN reads "PIN not set"; nothing is invented.
 */
export function AccountMenu({
  session,
  signingOut,
  onSignOut,
  onSwitchWorkspace,
  compact = false,
}: AccountMenuProps) {
  const navigate = useNavigate();
  const { setOpen } = useShortcuts();
  const { me } = useWorkspace();

  const accounts = useMemo<Account[]>(
    () =>
      session.workspaces.map((workspace) => ({
        id: String(workspace.id),
        name: session.user?.username ?? "Signed in",
        email: session.user?.email ?? "",
        plan: workspace.id === session.active_workspace?.id ? planLabel(me) : undefined,
        agencyName: workspace.name,
        kraPin: workspace.kra_pin ?? "",
        role: workspace.role ?? "",
      })),
    [me, session.active_workspace?.id, session.user?.email, session.user?.username, session.workspaces],
  );

  const items = useMemo<ProfileMenuItem[]>(
    () => [
      {
        label: "Agency settings",
        icon: <Settings aria-hidden="true" className="size-4" />,
        onSelect: () => navigate("/settings"),
      },
      {
        label: "Importer clients",
        icon: <Building2 aria-hidden="true" className="size-4" />,
        onSelect: () => navigate("/clients"),
      },
      {
        label: "Keyboard shortcuts",
        icon: <Keyboard aria-hidden="true" className="size-4" />,
        value: "?",
        onSelect: () => setOpen(true),
      },
    ],
    [navigate, setOpen],
  );

  return (
    <ProfileDropdown
      accounts={accounts}
      compact={compact}
      defaultAccountId={String(session.active_workspace?.id ?? accounts[0]?.id ?? "")}
      items={items}
      onAccountChange={(account) => onSwitchWorkspace(Number(account.id))}
      onSignOut={onSignOut}
      signOutDisabled={signingOut || session.user === null}
      triggerExtra={
        compact ? (
          <span className="flex min-w-0 flex-col group-data-[collapsible=icon]:hidden">
            <span className="truncate text-[12px] font-semibold tracking-tight text-stone-900">
              {session.user?.username ?? "Signed in"}
            </span>
            <span className="truncate font-mono text-[10px] tabular-nums text-stone-500">
              {[session.active_workspace?.role, session.active_workspace?.name]
                .filter(Boolean)
                .join(" · ") || "No workspace"}
            </span>
          </span>
        ) : undefined
      }
      {...(compact
        ? { title: `${session.user?.username ?? "Signed in"} · ${session.active_workspace?.name ?? "No workspace"}` }
        : {})}
    />
  );
}
