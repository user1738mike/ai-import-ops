import { Loader2 } from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useState, type ReactNode } from "react";
import { Navigate, Route, Routes, useNavigate } from "react-router-dom";

import { LoadingState } from "./components/data/states";
import { AppShell } from "./components/layout/app-shell";
import { Button } from "./components/ui/button";
import { LoginPage } from "./features/auth/login-page";
import { RegisterPage } from "./features/auth/register-page";
import { ControlTowerPage } from "./features/shipments/control-tower-page";
import { getSession } from "./lib/api";
import type { Session } from "./lib/types";

const ShipmentFileShell = lazy(() =>
  import("./features/shipments/shipment-file-shell").then((module) => ({
    default: module.ShipmentFileShell,
  })),
);
const VerifyPage = lazy(() =>
  import("./features/shipments/verify-page").then((module) => ({ default: module.VerifyPage })),
);
const LandedCostPage = lazy(() =>
  import("./features/shipments/landed-cost-page").then((module) => ({
    default: module.LandedCostPage,
  })),
);
const MilestonesPage = lazy(() =>
  import("./features/shipments/milestones-page").then((module) => ({
    default: module.MilestonesPage,
  })),
);
const SimulatorPage = lazy(() =>
  import("./features/simulator/simulator-page").then((module) => ({
    default: module.SimulatorPage,
  })),
);
const BillingPage = lazy(() =>
  import("./features/billing/billing-page").then((module) => ({ default: module.BillingPage })),
);
const ImporterClientsPage = lazy(() =>
  import("./features/clients/importer-clients-page").then((module) => ({
    default: module.ImporterClientsPage,
  })),
);
const SettingsPage = lazy(() =>
  import("./features/settings/settings-page").then((module) => ({
    default: module.SettingsPage,
  })),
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
  if (!session.authenticated) return <Navigate replace to="/login" />;
  return <>{children}</>;
}

function ShellRoute({ session, children }: { session: Session; children: ReactNode }) {
  return (
    <Protected session={session}>
      <AppShell onSessionChange={() => undefined} session={session}>
        <Suspense fallback={<LoadingState label="Opening the workbench…" />}>{children}</Suspense>
      </AppShell>
    </Protected>
  );
}

export function App() {
  const navigate = useNavigate();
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

  if (checkingSession) return <FullScreenStatus label="Loading your workspace" />;

  if (sessionError) {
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
    navigate("/shipments", { replace: true });
  }

  const landing = activeSession.authenticated ? "/shipments" : "/login";

  return (
    <Routes>
      <Route
        path="/login"
        element={
          activeSession.authenticated ? (
            <Navigate replace to="/shipments" />
          ) : (
            <LoginPage onAuthenticated={handleAuthenticated} />
          )
        }
      />
      <Route
        path="/register"
        element={
          activeSession.authenticated ? (
            <Navigate replace to="/shipments" />
          ) : (
            <RegisterPage onAuthenticated={handleAuthenticated} />
          )
        }
      />

      <Route
        path="/shipments"
        element={
          <ShellRoute session={activeSession}>
            <ControlTowerPage />
          </ShellRoute>
        }
      />

      <Route
        path="/shipments/:shipmentId"
        element={
          <ShellRoute session={activeSession}>
            <ShipmentFileShell />
          </ShellRoute>
        }
      >
        <Route element={<Navigate replace to="verify" />} index />
        <Route
          path="verify"
          element={
            <Suspense fallback={<LoadingState label="Opening the document workbench…" />}>
              <VerifyPage />
            </Suspense>
          }
        />
        <Route
          path="landed-cost"
          element={
            <Suspense fallback={<LoadingState label="Opening the cost engine…" />}>
              <LandedCostPage />
            </Suspense>
          }
        />
        <Route
          path="milestones"
          element={
            <Suspense fallback={<LoadingState label="Opening the milestone chain…" />}>
              <MilestonesPage />
            </Suspense>
          }
        />
      </Route>

      <Route
        path="/simulator"
        element={
          <ShellRoute session={activeSession}>
            <SimulatorPage />
          </ShellRoute>
        }
      />
      <Route
        path="/billing"
        element={
          <ShellRoute session={activeSession}>
            <BillingPage />
          </ShellRoute>
        }
      />
      <Route
        path="/clients"
        element={
          <ShellRoute session={activeSession}>
            <ImporterClientsPage />
          </ShellRoute>
        }
      />
      <Route
        path="/settings"
        element={
          <ShellRoute session={activeSession}>
            <SettingsPage />
          </ShellRoute>
        }
      />

      <Route path="/" element={<Navigate replace to={landing} />} />
      <Route path="*" element={<Navigate replace to={landing} />} />
    </Routes>
  );
}

export default App;
