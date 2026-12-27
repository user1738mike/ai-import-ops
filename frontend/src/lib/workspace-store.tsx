import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { getImporterClients, getMe } from "./api";
import type { ImporterClient, MeResponse } from "./types";

interface ClientFilterValue {
  clientFilter: ImporterClient | null;
  setClientFilter: (client: ImporterClient | null) => void;
}

/**
 * The importer-client filter is the one cross-screen scope: the sidebar sets it,
 * the header shows the active pill, and every list request carries it.
 */
const ClientFilterContext = createContext<ClientFilterValue>({
  clientFilter: null,
  setClientFilter: () => undefined,
});

export function useClientFilter(): ClientFilterValue {
  return useContext(ClientFilterContext);
}

interface WorkspaceState extends ClientFilterValue {
  me: MeResponse | null;
  meLoading: boolean;
  meError: string | null;
  refreshMe: () => void;
  clients: ImporterClient[];
  clientsLoading: boolean;
  clientsError: string | null;
  refreshClients: () => void;
}

const WorkspaceContext = createContext<WorkspaceState | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [clientFilter, setClientFilter] = useState<ImporterClient | null>(null);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [meLoading, setMeLoading] = useState(true);
  const [meError, setMeError] = useState<string | null>(null);
  const [meNonce, setMeNonce] = useState(0);
  const [clients, setClients] = useState<ImporterClient[]>([]);
  const [clientsLoading, setClientsLoading] = useState(true);
  const [clientsError, setClientsError] = useState<string | null>(null);
  const [clientsNonce, setClientsNonce] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setMeLoading(true);
    getMe(controller.signal)
      .then((response) => {
        setMe(response);
        setMeError(null);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setMeError(error instanceof Error ? error.message : "Could not read the workspace profile.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setMeLoading(false);
      });
    return () => controller.abort();
  }, [meNonce]);

  useEffect(() => {
    const controller = new AbortController();
    setClientsLoading(true);
    getImporterClients(controller.signal)
      .then((response) => {
        setClients(response);
        setClientsError(null);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setClientsError(
          error instanceof Error ? error.message : "Could not read the importer clients.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setClientsLoading(false);
      });
    return () => controller.abort();
  }, [clientsNonce]);

  const refreshMe = useCallback(() => setMeNonce((value) => value + 1), []);
  const refreshClients = useCallback(() => setClientsNonce((value) => value + 1), []);

  const value = useMemo<WorkspaceState>(
    () => ({
      clientFilter,
      setClientFilter,
      me,
      meLoading,
      meError,
      refreshMe,
      clients,
      clientsLoading,
      clientsError,
      refreshClients,
    }),
    [
      clientFilter,
      me,
      meLoading,
      meError,
      refreshMe,
      clients,
      clientsLoading,
      clientsError,
      refreshClients,
    ],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceState {
  const value = useContext(WorkspaceContext);
  if (!value) {
    throw new Error("useWorkspace must be used inside WorkspaceProvider.");
  }
  return value;
}

/** Plan copy for the workspace switcher; never invents a tier. */
export function planLabel(me: MeResponse | null): string {
  if (!me) return "Plan: —";
  if (!me.plan.configured) return "Plan: not configured";
  return `Plan: ${me.plan.label}`;
}
