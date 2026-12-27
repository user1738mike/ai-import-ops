import { Suspense, lazy, useEffect, useState } from "react";
import { Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { LoaderCircle } from "lucide-react";

import { getSession } from "./lib/api";
import type { Session } from "./lib/types";
import { Button } from "./components/ui/button";
import { LoginPage } from "./features/auth/login-page";
import { ShipmentsPage } from "./features/shipments/shipments-page";

const ShipmentAuditPage = lazy(() => import("./features/shipments/shipment-audit-page").then((module) => ({ default: module.ShipmentAuditPage })));

function LoginRoute({ onAuthenticated }: { onAuthenticated: (session: Session) => void }) {
  const navigate = useNavigate();
  return (
    <LoginPage
      onAuthenticated={(session) => {
        onAuthenticated(session);
        navigate("/shipments", { replace: true });
      }}
    />
  );
}

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const refreshSession = () => {
    setCheckingSession(true);
    setSessionError(null);
    getSession()
      .then(setSession)
      .catch((error: unknown) => {
        setSessionError(error instanceof Error ? error.message : "Could not check your session.");
      })
      .finally(() => setCheckingSession(false));
  };

  useEffect(() => {
    const controller = new AbortController();
    getSession(controller.signal)
      .then(setSession)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setSessionError(error instanceof Error ? error.message : "Could not check your session.");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setCheckingSession(false);
      });
    return () => controller.abort();
  }, []);

  if (checkingSession) {
    return (
      <main className="grid min-h-screen place-items-center bg-[#FAFAF9] text-stone-600">
        <div className="flex items-center gap-2 text-sm" role="status">
          <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />
          Loading your workspace
        </div>
      </main>
    );
  }

  if (sessionError) {
    return (
      <main className="grid min-h-screen place-items-center bg-[#FAFAF9] p-6 text-stone-700">
        <section className="w-full max-w-md rounded-lg border border-stone-200 bg-white p-6 shadow-sm">
          <h1 className="text-base font-semibold">Could not check your session</h1>
          <p className="mt-2 text-sm text-slate-500">{sessionError}</p>
          <Button className="mt-5" onClick={refreshSession} type="button">Retry session check</Button>
        </section>
      </main>
    );
  }

  return (
    <Routes>
      <Route
        path="/login"
        element={
          session?.authenticated ? (
            <Navigate replace to="/shipments" />
          ) : (
            <LoginRoute onAuthenticated={setSession} />
          )
        }
      />
      <Route
        path="/shipments"
        element={
          session?.authenticated ? (
            <ShipmentsPage session={session} onSessionChange={setSession} />
          ) : (
            <Navigate replace to="/login" />
          )
        }
      />
      <Route
        path="/shipments/:shipmentId/verify"
        element={
          session?.authenticated ? (
            <Suspense fallback={<main aria-busy="true" className="min-h-screen bg-[#FAFAF9] p-8 text-sm text-stone-500" role="status">Loading document viewer…</main>}><ShipmentAuditPage /></Suspense>
          ) : (
            <Navigate replace to="/login" />
          )
        }
      />
      {/* TODO: missing endpoints for simulator, billing, landed-cost, milestones, and export-entry-pack workflows. Keep these routes absent until their persisted APIs exist. */}
      <Route path="/" element={<Navigate replace to={session?.authenticated ? "/shipments" : "/login"} />} />
      <Route path="*" element={<Navigate replace to={session?.authenticated ? "/shipments" : "/login"} />} />
    </Routes>
  );
}

export default App;
