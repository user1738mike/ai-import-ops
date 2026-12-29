import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { getInbox, type InboxListParams } from "./api";
import type { InboxCounts, InboxMessage, InboxPagination } from "./types";

export type InboxStatusFilter = NonNullable<InboxListParams["status"]>;

export interface InboxQuery {
  q: string;
  status: InboxStatusFilter;
  page: number;
  page_size: number;
}

interface InboxState {
  messages: InboxMessage[];
  counts: InboxCounts;
  pagination: InboxPagination;
  query: InboxQuery;
  setQuery: (patch: Partial<InboxQuery>) => void;
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

const emptyCounts: InboxCounts = {
  unprocessed: 0,
  waiting: 0,
  needs_review: 0,
  matched: 0,
  dismissed: 0,
  attachments: 0,
  can_view_dismissed: false,
};

const emptyPagination: InboxPagination = {
  page: 1,
  page_size: 25,
  total: 0,
  total_pages: 1,
  has_next: false,
  has_previous: false,
  next_page: null,
  previous_page: null,
};

const InboxContext = createContext<InboxState | null>(null);

/**
 * The server-paged inbox for the rail badge and the screen.
 *
 * One query state drives both: the badge reads the workspace-wide counts the
 * server returns with every page (so a dismissed message cannot leave a
 * stale number in the rail), while the screen only ever holds the page it
 * asked for — search, filters and paging happen on the server.
 */
export function InboxProvider({ children }: { children: ReactNode }) {
  const [messages, setMessages] = useState<InboxMessage[]>([]);
  const [counts, setCounts] = useState<InboxCounts>(emptyCounts);
  const [pagination, setPagination] = useState<InboxPagination>(emptyPagination);
  const [query, setQueryState] = useState<InboxQuery>({
    q: "",
    status: "waiting",
    page: 1,
    page_size: 25,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const refresh = useCallback(() => setNonce((value) => value + 1), []);
  const setQuery = useCallback((patch: Partial<InboxQuery>) => {
    setQueryState((current) => ({
      ...current,
      ...patch,
      // A new search or filter starts again at the first page; an explicit
      // page change (or a silent refresh) keeps the clerk where they were.
      page:
        patch.page ??
        (patch.q !== undefined || patch.status !== undefined ? 1 : current.page),
    }));
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    getInbox(
      { q: query.q, status: query.status, page: query.page, page_size: query.page_size },
      controller.signal,
    )
      .then((response) => {
        setMessages(response.results);
        setCounts(response.counts);
        setPagination(response.pagination ?? { ...emptyPagination, page: query.page });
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
  }, [nonce, query]);

  const value = useMemo<InboxState>(
    () => ({ messages, counts, pagination, query, setQuery, loading, error, refresh }),
    [counts, error, loading, messages, pagination, query, refresh, setQuery],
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
