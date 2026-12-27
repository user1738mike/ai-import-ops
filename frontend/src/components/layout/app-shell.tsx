import { useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Command as CommandIcon, Keyboard, LogOut, Repeat2 } from "lucide-react";

import { IntakeSheet } from "../../features/shipments/intake-sheet";
import { activateWorkspace, signOut } from "../../lib/api";
import { readSidebarCollapsed, writeSidebarCollapsed } from "../../lib/sidebar-state";
import { SummaryProvider, useTriageSummary } from "../../lib/summary-store";
import type { Session, Shipment } from "../../lib/types";
import { Alert } from "../ui/alert";
import { Button } from "../ui/button";
import { Dialog, DialogContent } from "../ui/dialog";
import { TooltipProvider } from "../ui/tooltip";
import { ContextHeader } from "./context-header";
import { ShellActionsProvider } from "./shell-actions";
import { Sidebar } from "./sidebar";

const SHORTCUTS: { keys: string; action: string }[] = [
  { keys: "Ctrl K", action: "Search every shipment field, including extracted values" },
  { keys: "Esc", action: "Close the open drawer, dialog, or search" },
  { keys: "Enter", action: "Open the highlighted search result" },
];

interface AppShellProps {
  session: Session;
  onSessionChange: (session: Session) => void;
  children: ReactNode;
}

/** White rail + indigo canvas: the one frame every signed-in screen sits in. */
export function AppShell({ session, onSessionChange, children }: AppShellProps) {
  return (
    <TooltipProvider delayDuration={200}>
      <SummaryProvider>
        <ShellFrame onSessionChange={onSessionChange} session={session}>
          {children}
        </ShellFrame>
      </SummaryProvider>
    </TooltipProvider>
  );
}

function ShellFrame({
  session,
  onSessionChange,
  children,
}: AppShellProps) {
  const [collapsed, setCollapsed] = useState(readSidebarCollapsed);
  const [intakeOpen, setIntakeOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const { refresh } = useTriageSummary();

  function toggleCollapsed() {
    setCollapsed((current) => {
      writeSidebarCollapsed(!current);
      return !current;
    });
  }

  async function handleSignOut() {
    setAccountError(null);
    try {
      await signOut();
      onSessionChange({
        authenticated: false,
        user: null,
        active_workspace: null,
        workspaces: [],
      });
      navigate("/login", { replace: true });
    } catch (requestError) {
      setAccountError(
        requestError instanceof Error ? requestError.message : "Could not sign out.",
      );
    }
  }

  async function handleWorkspaceSwitch(id: number) {
    setAccountError(null);
    setSwitching(true);
    try {
      onSessionChange(await activateWorkspace(id));
      setAccountOpen(false);
      refresh();
    } catch (requestError) {
      setAccountError(
        requestError instanceof Error
          ? requestError.message
          : "Could not switch workspace.",
      );
    } finally {
      setSwitching(false);
    }
  }

  function handleIngested(shipment: Shipment) {
    refresh();
    navigate(`/shipments/${shipment.id}/verify`);
  }

  return (
    <ShellActionsProvider value={{ openIntake: () => setIntakeOpen(true) }}>
      <div className="flex min-h-screen bg-indigo-50">
        <Sidebar
        activePath={location.pathname}
        collapsed={collapsed}
        onOpenAccount={() => setAccountOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onToggle={toggleCollapsed}
        session={session}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <ContextHeader onNewPacket={() => setIntakeOpen(true)} />
        {accountError ? (
          <div className="px-4 pt-3">
            <Alert
              action={
                <Button onClick={() => setAccountError(null)} size="small" variant="outline">
                  Dismiss
                </Button>
              }
              title="Account action failed"
              tone="error"
            >
              {accountError}
            </Alert>
          </div>
        ) : null}
        <main className="min-h-[calc(100vh-3rem)] pb-8">{children}</main>
      </div>

      <IntakeSheet onIngested={handleIngested} onOpenChange={setIntakeOpen} open={intakeOpen} />

      <Dialog onOpenChange={setShortcutsOpen} open={shortcutsOpen}>
        <DialogContent
          description="The register is keyboard-first; the rail collapses with the toggle at its foot."
          title="Help & shortcuts"
        >
          <div className="space-y-3 px-4 py-3">
            <div className="flex items-center gap-2 text-[13px] font-medium text-slate-700">
              <Keyboard aria-hidden="true" className="h-4 w-4 text-slate-400" />
              Shortcuts
            </div>
            <dl className="divide-y divide-slate-100 rounded-md border border-slate-200">
              {SHORTCUTS.map((shortcut) => (
                <div
                  className="flex items-center justify-between gap-3 px-3 py-2"
                  key={shortcut.keys}
                >
                  <dt className="text-[13px] text-slate-600">{shortcut.action}</dt>
                  <dd className="shrink-0 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] text-slate-600">
                    {shortcut.keys}
                  </dd>
                </div>
              ))}
            </dl>
            <div className="flex items-start gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-[12px] text-slate-600">
              <CommandIcon aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
              <p>
                Readiness is computed server-side from the latest audit run: missing
                documents, unresolved findings, and unreadable extractions all block
                lodgement.
              </p>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog onOpenChange={setAccountOpen} open={accountOpen}>
        <DialogContent
          description="Switch the workspace this session is pinned to, or end the session."
          title="Account"
        >
          <div className="space-y-4 px-4 py-3">
            <div>
              <p className="text-[13px] font-medium text-slate-900">
                {session.user?.username ?? "Signed out"}
              </p>
              <p className="text-[12px] text-slate-500">{session.user?.email ?? "—"}</p>
            </div>
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Workspaces
              </p>
              <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
                {session.workspaces.map((workspace) => {
                  const active = workspace.id === session.active_workspace?.id;
                  return (
                    <li className="flex items-center justify-between gap-2 px-3 py-2" key={workspace.id}>
                      <span className="min-w-0 truncate text-[13px] text-slate-800">
                        {workspace.name}
                      </span>
                      {active ? (
                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                          Active
                        </span>
                      ) : (
                        <Button
                          disabled={switching}
                          onClick={() => void handleWorkspaceSwitch(workspace.id)}
                          size="small"
                          variant="outline"
                        >
                          <Repeat2 aria-hidden="true" />
                          Switch
                        </Button>
                      )}
                    </li>
                  );
                })}
                {session.workspaces.length === 0 ? (
                  <li className="px-3 py-2 text-[13px] text-slate-500">
                    This account has no workspace yet.
                  </li>
                ) : null}
              </ul>
            </div>
            <Button onClick={() => void handleSignOut()} variant="outline">
              <LogOut aria-hidden="true" />
              Sign out
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      </div>
    </ShellActionsProvider>
  );
}
