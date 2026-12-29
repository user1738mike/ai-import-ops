import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { getExceptionQueue } from "./api";
import type { CustomerTier, ExceptionRow, QueueSort, QueueSummary } from "./types";

/** The four priority filters, as the chips hold them: "" means "off". */
export interface QueueFilterState {
  min_money_at_risk: string;
  max_free_days: string;
  blocked_only: boolean;
  customer_tier: CustomerTier | "";
}

export const NO_FILTERS: QueueFilterState = {
  min_money_at_risk: "",
  max_free_days: "",
  blocked_only: false,
  customer_tier: "",
};

interface QueueState {
  /** The exceptions the current filters matched, already in the server's order. */
  rows: ExceptionRow[];
  summary: QueueSummary | null;
  sort: QueueSort;
  filters: QueueFilterState;
  /** True while a filter or sort change is in flight. */
  loading: boolean;
  error: string | null;
  /** Every open exception in the workspace, whatever the filters say. */
  openCount: number;
  refresh: () => void;
  setSort: (sort: QueueSort) => void;
  updateFilters: (patch: Partial<QueueFilterState>) => void;
  clearFilters: () => void;
}

const QueueContext = createContext<QueueState | null>(null);

function hasFilters(filters: QueueFilterState): boolean {
  return Boolean(
    filters.min_money_at_risk ||
      filters.max_free_days ||
      filters.blocked_only ||
      filters.customer_tier,
  );
}

/**
 * One fetch per view of the exception queue.
 *
 * Filtering and sorting are the server's job — they are part of the contract and
 * the header has to count exactly what the table shows — so this store owns only
 * the view state and re-asks when it changes. The rail badge still needs the
 * *unfiltered* count, which is why an unfiltered response also records it: a
 * clerk narrowing the queue must not watch the badge shrink.
 */
export function QueueProvider({ children }: { children: ReactNode }) {
  const [rows, setRows] = useState<ExceptionRow[]>([]);
  const [summary, setSummary] = useState<QueueSummary | null>(null);
  const [sort, setSortState] = useState<QueueSort>("money_at_risk");
  const [filters, setFiltersState] = useState<QueueFilterState>(NO_FILTERS);
  const [openCount, setOpenCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const refresh = useCallback(() => setNonce((value) => value + 1), []);
  const setSort = useCallback((next: QueueSort) => setSortState(next), []);
  const updateFilters = useCallback(
    (patch: Partial<QueueFilterState>) =>
      setFiltersState((current) => ({ ...current, ...patch })),
    [],
  );
  const clearFilters = useCallback(() => setFiltersState(NO_FILTERS), []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    getExceptionQueue(
      {
        sort,
        min_money_at_risk: filters.min_money_at_risk,
        max_free_days: filters.max_free_days,
        blocked_only: filters.blocked_only ? "true" : "",
        customer_tier: filters.customer_tier,
      },
      controller.signal,
    )
      .then((response) => {
        setRows(response.rows);
        setSummary(response.summary);
        if (!hasFilters(filters)) setOpenCount(response.summary.total);
        setError(null);
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          requestError instanceof Error
            ? requestError.message
            : "Could not load the exception queue.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [filters, nonce, sort]);

  const value = useMemo<QueueState>(
    () => ({
      rows,
      summary,
      sort,
      filters,
      loading,
      error,
      openCount,
      refresh,
      setSort,
      updateFilters,
      clearFilters,
    }),
    [
      clearFilters,
      error,
      filters,
      loading,
      openCount,
      refresh,
      rows,
      setSort,
      sort,
      summary,
      updateFilters,
    ],
  );

  return <QueueContext.Provider value={value}>{children}</QueueContext.Provider>;
}

export function useQueue(): QueueState {
  const value = useContext(QueueContext);
  if (!value) {
    throw new Error("useQueue must be used inside QueueProvider.");
  }
  return value;
}

/** Rows whose recommendation is strong enough for the bulk toolbar to act. */
export function bulkReadyKeys(rows: ExceptionRow[], checked: Set<string>): string[] {
  return rows
    .filter((row) => checked.has(row.exception_key))
    .filter(
      (row) =>
        row.recommended_action !== null &&
        row.recommendation_confidence !== null &&
        Number(row.recommendation_confidence) > 0.8,
    )
    .map((row) => row.exception_key);
}
