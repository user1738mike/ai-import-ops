import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { getInbox } from "./api";
import type { InboxCounts, InboxMessage } from "./types";

interface InboxState {
  messages: InboxMessage[];
  counts: InboxCounts;
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

const emptyCounts: InboxCounts = { unprocessed: 0, waiting: 0, attachments: 0 };

const InboxContext = createContext<InboxState | null>(null);

/**
 * One fetch of the inbox for the rail badge and the screen.
 *
 * The badge counts what the server counts, so a dismissed message cannot leave a
 * stale number in the rail, and an empty inbox hides the badge rather than
 * printing a zero.
 */
export function InboxProvider({ children }: { children: ReactNode }) {
  const [messages, setMessages] = useState<InboxMessage[]>([]);
  const [counts, setCounts] = useState<InboxCounts>(emptyCounts);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const refresh = useCallback(() => setNonce((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    getInbox(controller.signal)
      .then((response) => {
        setMessages(response.results);
        setCounts(response.counts);
        setError(null);
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          requestError instanceof Error ? requestError.message : "Could not load the inbox.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [nonce]);

  const value = useMemo<InboxState>(
    () => ({ messages, counts, loading, error, refresh }),
    [counts, error, loading, messages, refresh],
  );

  return <InboxContext.Provider value={value}>{children}</InboxContext.Provider>;
}

export function useInbox(): InboxState {
  const value = useContext(InboxContext);
  if (!value) {
    throw new Error("useInbox must be used inside InboxProvider.");
  }
  return value;
}
