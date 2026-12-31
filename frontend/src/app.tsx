import { Loader2 } from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useState, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";

import { LoadingState } from "./components/data/states";
import { AppShell } from "./components/layout/app-shell";
import { RouteBoundary, loadRoute } from "./components/layout/route-boundary";
import { Button } from "./components/ui/button";
import { ToastProvider } from "./components/ui/toast";
import { LoginPage } from "./features/auth/login-page";
import { RegisterPage } from "./features/auth/register-page";
import { ControlTowerPage } from "./features/shipments/control-tower-page";
import { getSession } from "./lib/api";
import type { Session } from "./lib/types";

const ShipmentFileShell = lazy(() =>
  loadRoute(
    () =>
      import("./features/shipments/shipment-file-shell").then((module) => ({
        default: module.ShipmentFileShell,
      })),
    "shipment file",
  ),
);
const VerifyPage = lazy(() =>
  loadRoute(
    () =>
      import("./features/shipments/verify-page").then((module) => ({
        default: module.VerifyPage,
      })),
    "document workbench",
  ),
);
const LandedCostPage = lazy(() =>
  loadRoute(
    () =>
      import("./features/shipments/landed-cost-page").then((module) => ({
        default: module.LandedCostPage,
      })),
    "landed cost engine",
  ),
);
const MilestonesPage = lazy(() =>
  loadRoute(
    () =>
      import("./features/shipments/milestones-page").then((module) => ({
        default: module.MilestonesPage,
      })),
    "milestone chain",
  ),
);
const SimulatorPage = lazy(() =>
  loadRoute(
    () =>
      import("./features/simulator/simulator-page").then((module) => ({
        default: module.SimulatorPage,
      })),
    "cost simulator",
  ),
);
const BillingPage = lazy(() =>
  loadRoute(
    () =>
      import("./features/billing/billing-page").then((module) => ({
        default: module.BillingPage,
      })),
    "billing register",
  ),
);
const ImporterClientsPage = lazy(() =>
  loadRoute(
    () =>
      import("./features/clients/importer-clients-page").then((module) => ({
        default: module.ImporterClientsPage,
      })),
    "importer clients",
  ),
);
const QueuePage = lazy(() =>
  loadRoute(
    () =>
      import("./features/queue/queue-page").then((module) => ({
        default: module.QueuePage,
      })),
    "queue",
  ),
);
const InboxPage = lazy(() =>
  loadRoute(
    () =>
      import("./features/inbox/inbox-page").then((module) => ({
        default: module.InboxPage,
      })),
    "inbox",
  ),
);
const PortalPage = lazy(() =>
  loadRoute(
    () =>
      import("./features/portal/portal-page").then((module) => ({
        default: module.PortalPage,
      })),
    "client portal",
  ),
);
const SettingsPage = lazy(() =>
  loadRoute(
    () =>
      import("./features/settings/settings-page").then((module) => ({
        default: module.SettingsPage,
      })),
    "settings",
  ),
);
const SupplierLayoutsPage = lazy(() =>
  loadRoute(
    () =>
      import("./features/settings/layouts-page").then((module) => ({
        default: module.SupplierLayoutsPage,
      })),
    "supplier layouts",
  ),
);
const DevSeedPage = lazy(() =>
  loadRoute(
    () =>
      import("./features/dev/dev-seed-page").then((module) => ({
        default: module.DevSeedPage,
      })),
    "ACD test fixtures",
  ),
);

function FullScreenStatus({ label }: { label: string }) {
  return (
    <main className="grid min-h-screen place-items-center bg-stone-50 text-stone-500">
      <div className="flex items-center gap-2 text-[13px]" role="status">
        <Loader2 aria-hidden="true" className="size-4 animate-spin text-indigo-600" />
        {label}
      </div>
    </main>
  );
}

function Protected({ session, children }: { session: Session; children: ReactNode }) {
  const location = useLocation();
  // Carry the page that was asked for into the sign-in screen, so a deep link
  // is not silently replaced by the register once the clerk is authenticated.
  if (!session.authenticated) return <Navigate replace state={{ from: location }} to="/login" />;
  return <>{children}</>;
}

/** The page a signed-out visitor asked for before the login screen intervened. */
function returnPath(state: unknown): string {
  const from = (state as { from?: { pathname?: string; search?: string } } | null)?.from;
  if (!from?.pathname || from.pathname === "/login") return "/queue";
  return `${from.pathname}${from.search ?? ""}`;
}

function ShellRoute({
  session,
  screen,
  onSessionChange,
  children,
}: {
  session: Session;
  screen: string;
  onSessionChange: (session: Session) => void;
  children: ReactNode;
}) {
  return (
    <Protected session={session}>
      <AppShell onSessionChange={onSessionChange} session={session}>
        <RouteBoundary screen={screen}>
          <Suspense fallback={<LoadingState label="Opening the workbench…" />}>
            {children}
          </Suspense>
        </RouteBoundary>
      </AppShell>
    </Protected>
  );
}

export function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const [session, setSession] = useState<Session | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const refreshSession = useCallback(() => {
    setCheckingSession(true);
    setSessionError(null);
    getSession()
      .then(setSession)
      .catch((error: unknown) => {
        setSessionError(
          error instanceof Error ? error.message : "Could not check your session.",
        );
      })
      .finally(() => setCheckingSession(false));
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    getSession(controller.signal)
      .then(setSession)
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setSessionError(
          error instanceof Error ? error.message : "Could not check your session.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setCheckingSession(false);
      });
    return () => controller.abort();
  }, []);

  // A portal link is opened by someone who has no session at all: the page must
  // not wait for a session check it will never satisfy, and a failure in that
  // check must not become the client's error screen.
  const portalRoute = location.pathname.startsWith("/portal/");

  if (checkingSession && !portalRoute) {
    return <FullScreenStatus label="Loading your workspace" />;
  }

  if (sessionError && !portalRoute) {
    return (
      <main className="grid min-h-screen place-items-center bg-stone-50 p-6">
        <div className="w-full max-w-md rounded-lg border border-stone-200 bg-white p-6 shadow-[0_1px_2px_rgba(28,25,23,0.04)]">
          <h1 className="text-[15px] font-semibold text-stone-900">
            Could not check your session
          </h1>
          <p className="mt-2 text-[13px] text-stone-500">{sessionError}</p>
          <Button className="mt-4" onClick={refreshSession}>
            Retry session check
          </Button>
        </div>
      </main>
    );
  }

  const activeSession = session ?? {
    authenticated: false,
    user: null,
    active_workspace: null,
    workspaces: [],
  };

  function handleAuthenticated(next: Session) {
    setSession(next);
    navigate(returnPath(location.state), { replace: true });
  }

  // The exception queue is where a clerk's day starts: it is the list of things
  // that are already costing money or blocking a lodgement.
  const landing = activeSession.authenticated ? "/inbox" : "/login";
  const devSeedRoute = import.meta.env.DEV ? (
    <Route
      path="/dev/seed"
      element={
        <ShellRoute
          onSessionChange={setSession}
          screen="ACD test fixtures"
          session={activeSession}
        >
          <DevSeedPage />
        </ShellRoute>
      }
    />
  ) : null;

  return (
    <RouteBoundary screen="terminal">
      <Routes>
      <Route
        path="/portal/:token"
        element={
          <ToastProvider>
            <RouteBoundary screen="client portal">
              <Suspense fallback={<FullScreenStatus label="Opening your shipment" />}>
                <PortalPage />
              </Suspense>
            </RouteBoundary>
          </ToastProvider>
        }
      />

      <Route
        path="/login"
        element={
          activeSession.authenticated ? (
            <Navigate replace to={returnPath(location.state)} />
          ) : (
            <LoginPage onAuthenticated={handleAuthenticated} />
          )
        }
      />
      <Route
        path="/register"
        element={
          activeSession.authenticated ? (
            <Navigate replace to={returnPath(location.state)} />
          ) : (
            <RegisterPage onAuthenticated={handleAuthenticated} />
          )
        }
      />

      <Route
        path="/inbox"
        element={
          <ShellRoute
            onSessionChange={setSession}
            screen="Inbox"
            session={activeSession}
          >
            <InboxPage />
          </ShellRoute>
        }
      />

      <Route
        path="/queue"
        element={
          <ShellRoute
            onSessionChange={setSession}
            screen="Queue"
            session={activeSession}
          >
            <QueuePage />
          </ShellRoute>
        }
      />

      <Route
        path="/shipments"
        element={
          <ShellRoute
            onSessionChange={setSession}
            screen="Control Tower"
            session={activeSession}
          >
            <ControlTowerPage />
          </ShellRoute>
        }
      />

      <Route
        path="/shipments/:shipmentId"
        element={
          <ShellRoute
            onSessionChange={setSession}
            screen="shipment file"
            session={activeSession}
          >
            <ShipmentFileShell />
          </ShellRoute>
        }
      >
        <Route element={<Navigate replace to="verify" />} index />
        <Route
          path="verify"
          element={
            <RouteBoundary screen="document workbench">
              <Suspense fallback={<LoadingState label="Opening the document workbench…" />}>
                <VerifyPage />
              </Suspense>
            </RouteBoundary>
          }
        />
        <Route
          path="landed-cost"
          element={
            <RouteBoundary screen="landed cost engine">
              <Suspense fallback={<LoadingState label="Opening the cost engine…" />}>
                <LandedCostPage />
              </Suspense>
            </RouteBoundary>
          }
        />
        <Route
          path="milestones"
          element={
            <RouteBoundary screen="milestone chain">
              <Suspense fallback={<LoadingState label="Opening the milestone chain…" />}>
                <MilestonesPage />
              </Suspense>
            </RouteBoundary>
          }
        />
      </Route>

      <Route
        path="/simulator"
        element={
          <ShellRoute
            onSessionChange={setSession}
            screen="cost simulator"
            session={activeSession}
          >
            <SimulatorPage />
          </ShellRoute>
        }
      />
      <Route
        path="/billing"
        element={
          <ShellRoute
            onSessionChange={setSession}
            screen="billing register"
            session={activeSession}
          >
            <BillingPage />
          </ShellRoute>
        }
      />
      <Route
        path="/clients"
        element={
          <ShellRoute
            onSessionChange={setSession}
            screen="importer clients"
            session={activeSession}
          >
            <ImporterClientsPage />
          </ShellRoute>
        }
      />
      <Route
        path="/settings"
        element={
          <ShellRoute
            onSessionChange={setSession}
            screen="settings"
            session={activeSession}
          >
            <SettingsPage />
          </ShellRoute>
        }
      />
      <Route
        path="/settings/layouts"
        element={
          <ShellRoute
            onSessionChange={setSession}
            screen="supplier layouts"
            session={activeSession}
          >
            <SupplierLayoutsPage />
          </ShellRoute>
        }
      />

      {devSeedRoute}
      <Route path="/" element={<Navigate replace to={landing} />} />
      <Route path="*" element={<Navigate replace to={landing} />} />
      </Routes>
    </RouteBoundary>
  );
}

export default App;
