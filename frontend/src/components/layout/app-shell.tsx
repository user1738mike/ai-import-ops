import { useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { IntakeSheet } from "../../features/shipments/intake-sheet";
import { activateWorkspace, signOut } from "../../lib/api";
import { ShortcutsProvider } from "../../lib/shortcuts-store";
import { ToastProvider } from "../ui/toast";
import { SummaryProvider, useTriageSummary } from "../../lib/summary-store";
import { InboxProvider } from "../../lib/inbox-store";
import { QueueProvider } from "../../lib/queue-store";
import type { Session, Shipment } from "../../lib/types";
import { useClientFilter, WorkspaceProvider, useWorkspace } from "../../lib/workspace-store";
import { Alert } from "../ui/alert";
import { Button } from "../ui/button";
import { SidebarInset, SidebarProvider } from "../ui/sidebar";
import { AppSidebar } from "./app-sidebar";
import { breadcrumbsFor } from "./breadcrumbs";
import { GlobalHeader } from "./global-header";
import { ShortcutsOverlay } from "./shortcuts-overlay";
import { PageMetaProvider, usePageMeta } from "./page-meta";
import { ShellActionsProvider } from "./shell-actions";

interface AppShellProps {
  session: Session;
  onSessionChange: (session: Session) => void;
  children: ReactNode;
}

/**
 * The frame every signed-in screen sits in: white icon-rail, 48px header,
 * warm stone canvas. All cross-screen state (workspace profile, importer-client
 * filter, live triage counts) is owned here so no two surfaces can disagree.
 */
export function AppShell({ session, onSessionChange, children }: AppShellProps) {
  return (
    <WorkspaceProvider>
      <SummaryProvider>
        <InboxProvider>
          <QueueProvider>
            <PageMetaProvider>
              <ShortcutsProvider>
                <ToastProvider>
                  <ShellFrame onSessionChange={onSessionChange} session={session}>
                    {children}
                  </ShellFrame>
                </ToastProvider>
              </ShortcutsProvider>
            </PageMetaProvider>
          </QueueProvider>
        </InboxProvider>
      </SummaryProvider>
    </WorkspaceProvider>
  );
}

function ShellFrame({
  session,
  onSessionChange,
  children,
}: AppShellProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const meta = usePageMeta();
  const { refresh } = useTriageSummary();
  const { setClientFilter } = useClientFilter();
  const { refreshMe, refreshClients } = useWorkspace();
  const [intakeOpen, setIntakeOpen] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [switching, setSwitching] = useState(false);

  async function handleSignOut() {
    setAccountError(null);
    setSigningOut(true);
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
    } finally {
      setSigningOut(false);
    }
  }

  async function handleWorkspaceSwitch(id: number) {
    setAccountError(null);
    setSwitching(true);
    try {
      onSessionChange(await activateWorkspace(id));
      setClientFilter(null);
      refreshMe();
      refreshClients();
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
      <SidebarProvider>
        <AppSidebar
          activePath={location.pathname}
          onSignOut={() => void handleSignOut()}
          onSwitchWorkspace={(id) => void handleWorkspaceSwitch(id)}
          session={session}
          signingOut={signingOut || switching}
        />
        <SidebarInset>
          <GlobalHeader
            breadcrumbs={breadcrumbsFor(location.pathname, meta)}
            onNewPacket={() => setIntakeOpen(true)}
            onSignOut={() => void handleSignOut()}
            onSwitchWorkspace={(id) => void handleWorkspaceSwitch(id)}
            session={session}
            signingOut={signingOut}
          />
          {accountError ? (
            <div className="px-3 pt-2">
              <Alert
                action={
                  <Button onClick={() => setAccountError(null)} size="xs" variant="outline">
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
          <div className="min-h-0 flex-1">{children}</div>
        </SidebarInset>

        <IntakeSheet
          onIngested={handleIngested}
          onOpenChange={setIntakeOpen}
          open={intakeOpen}
        />
        <ShortcutsOverlay />
      </SidebarProvider>
    </ShellActionsProvider>
  );
}
