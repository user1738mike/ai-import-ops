import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { getShipmentSummary } from "./api";
import type { TriageCounts } from "./types";
import { useClientFilter } from "./workspace-store";

export const emptyCounts: TriageCounts = {
  all_active: 0,
  missing_paperwork: 0,
  data_mismatches: 0,
  demurrage_risk: 0,
  ready_to_lodge: 0,
};

interface SummaryState {
  counts: TriageCounts;
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

const SummaryContext = createContext<SummaryState | null>(null);

/**
 * The sidebar badge and the landing tab counts read one live summary so a badge
 * can never disagree with the list it points at.
 */
export function SummaryProvider({ children }: { children: ReactNode }) {
  const { clientFilter } = useClientFilter();
  const [counts, setCounts] = useState<TriageCounts>(emptyCounts);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const refresh = useCallback(() => setNonce((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    getShipmentSummary({ importer_client: clientFilter?.id ?? null }, controller.signal)
      .then((response) => {
        setCounts(response.counts);
        setError(null);
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          requestError instanceof Error ? requestError.message : "Could not load the triage summary.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [clientFilter?.id, nonce]);

  const value = useMemo<SummaryState>(
    () => ({ counts, loading, error, refresh }),
    [counts, error, loading, refresh],
  );

  return <SummaryContext.Provider value={value}>{children}</SummaryContext.Provider>;
}

export function useTriageSummary(): SummaryState {
  const value = useContext(SummaryContext);
  if (!value) {
    throw new Error("useTriageSummary must be used inside SummaryProvider.");
  }
  return value;
}

/** The rail badge counts unresolved mismatches and missing paperwork, nothing else. */
export function exceptionCount(counts: TriageCounts): number {
  return counts.missing_paperwork + counts.data_mismatches;
}
