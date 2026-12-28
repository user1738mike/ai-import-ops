"use client";

import { useCallback } from "react";

import { useShortcuts } from "../../lib/shortcuts-store";
import type { MeResponse, Session } from "../../lib/types";
import ProfileDropdown from "../kokonutui/profile-dropdown";

interface AccountMenuProps {
  session: Session;
  me: MeResponse | null;
  signingOut: boolean;
  onSignOut: () => void;
}

const EMPTY = "";

/**
 * Binds the terminal's real session to the Kokonut profile dropdown.
 *
 * Every value here comes from the server: the user from the session, the agency
 * name and role from the active workspace, the PIN from Workspace.kra_pin. When
 * the PIN is blank the dropdown says "PIN not set" — it never invents one.
 */
export function AccountMenu({ session, me, signingOut, onSignOut }: AccountMenuProps) {
  const { setOpen } = useShortcuts();
  const openShortcuts = useCallback(() => setOpen(true), [setOpen]);

  const workspace = session.active_workspace;
  const name = session.user?.username ?? "Signed in";
  const email = session.user?.email ?? EMPTY;

  return (
    <ProfileDropdown
      agencyName={workspace?.name ?? (me?.profile.company_name ?? EMPTY)}
      avatarUrl={null}
      email={email}
      kraPin={workspace?.kra_pin ?? EMPTY}
      name={name}
      onOpenShortcuts={openShortcuts}
      onSignOut={onSignOut}
      role={workspace?.role ?? EMPTY}
      signOutDisabled={signingOut || session.user === null}
    />
  );
}
