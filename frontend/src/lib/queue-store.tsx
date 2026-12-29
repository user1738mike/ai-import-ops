import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { getQueue } from "./api";
import type { QueueRow, QueueSummary } from "./types";

interface QueueState {
  /** Every active file, already in the server's order. */
  rows: QueueRow[];
  summary: QueueSummary | null;
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

const QueueContext = createContext<QueueState | null>(null);

/**
 * One fetch of the worklist for the rail badge and the queue screen.
 *
 * The badge counts the rows the screen shows, and the screen bands that same
 * array rather than asking the server for a filtered subset — so the counts in
 * the header can never describe work the clerk was not given.
 */
export function QueueProvider({ children }: { children: ReactNode }) {
  const [rows, setRows] = useState<QueueRow[]>([]);
  const [summary, setSummary] = useState<QueueSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const refresh = useCallback(() => setNonce((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    getQueue({}, controller.signal)
      .then((response) => {
        setRows(response.rows);
        setSummary(response.summary);
        setError(null);
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          requestError instanceof Error ? requestError.message : "Could not load the queue.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [nonce]);

  const value = useMemo<QueueState>(
    () => ({ rows, summary, loading, error, refresh }),
    [error, loading, refresh, rows, summary],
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

/** How many files are already past their free time, for the rail badge. */
export function overdueCount(summary: QueueSummary | null): number {
  return summary?.by_urgency.overdue ?? 0;
}
