import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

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
  invalidateSummary: () => Promise<void>;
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

  const refreshWaitersRef = useRef(new Map<number, Array<() => void>>());
  const nonceRef = useRef(0);

  const invalidateSummary = useCallback(() => {
    const next = ++nonceRef.current;
    const promise = new Promise<void>((resolve) => {
      const waiters = refreshWaitersRef.current.get(next) ?? [];
      waiters.push(resolve);
      refreshWaitersRef.current.set(next, waiters);
    });
    setNonce(next);
    return promise;
  }, []);

  const refresh = useCallback(() => {
    void invalidateSummary();
  }, [invalidateSummary]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const settleWaiters = () => {
      const waiters = refreshWaitersRef.current.get(nonce) ?? [];
      refreshWaitersRef.current.delete(nonce);
      waiters.forEach((resolve) => resolve());
    };
    getShipmentSummary({ importer_client: clientFilter?.id ?? null }, controller.signal)
      .then((response) => {
        setCounts(response.counts);
        setError(null);
        settleWaiters();
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          requestError instanceof Error ? requestError.message : "Could not load the triage summary.",
        );
        settleWaiters();
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [clientFilter?.id, nonce]);

  const value = useMemo<SummaryState>(
    () => ({ counts, loading, error, refresh, invalidateSummary }),
    [counts, error, invalidateSummary, loading, refresh],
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

/** Summary access for screens that can render outside SummaryProvider (tests, isolated embeds). */
export function useOptionalTriageSummary(): SummaryState | null {
  return useContext(SummaryContext);
}

/** The rail badge counts unresolved mismatches and missing paperwork, nothing else. */
export function exceptionCount(counts: TriageCounts): number {
  return counts.missing_paperwork + counts.data_mismatches;
}
