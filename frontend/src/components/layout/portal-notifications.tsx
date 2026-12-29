import { Bell, CheckCheck, FileUp, Loader2, MessageSquare } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { Button } from "../../components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover";
import { useToast } from "../../components/ui/toast";
import { getNotifications, markNotificationsRead } from "../../lib/api";
import type { NotificationFeed } from "../../lib/types";
import { cn, formatTimestamp } from "../../lib/utils";

const POLL_MS = 20_000;

/**
 * The client's activity, in the terminal header.
 *
 * The badge is the persistent state; the toast is the moment it arrives, because
 * a clerk working in another tab should not have to notice a number changing.
 * Only an *increase* toasts — reloading the page must not replay old news.
 */
export function PortalNotifications() {
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const [feed, setFeed] = useState<NotificationFeed | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [marking, setMarking] = useState(false);
  const seenUnread = useRef<number | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const next = await getNotifications(signal);
        if (signal?.aborted) return;
        setFeed(next);
        setError(null);
        const previous = seenUnread.current;
        if (previous !== null && next.unread_count > previous) {
          const newest = next.notifications.find((item) => item.unread);
          if (newest) {
            pushToast({
              title: newest.title,
              description: `${newest.shipment_reference} · open the shipment file to respond.`,
            });
          }
        }
        seenUnread.current = next.unread_count;
      } catch (requestError) {
        if (signal?.aborted) return;
        setError(
          requestError instanceof Error
            ? requestError.message
            : "Could not check for client activity.",
        );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [pushToast],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [load]);

  async function markRead() {
    setMarking(true);
    try {
      await markNotificationsRead();
      setFeed((current) =>
        current
          ? {
              unread_count: 0,
              notifications: current.notifications.map((item) => ({
                ...item,
                read_at: item.read_at ?? new Date().toISOString(),
                unread: false,
              })),
            }
          : current,
      );
      seenUnread.current = 0;
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Could not mark them read.",
      );
    } finally {
      setMarking(false);
    }
  }

  const unread = feed?.unread_count ?? 0;

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <Button
          aria-label={unread > 0 ? `${unread} new client updates` : "Client updates"}
          className="relative"
          size="icon"
          variant="ghost"
        >
          <Bell aria-hidden="true" className="size-4" />
          {unread > 0 ? (
            <span
              className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-red-600 px-1 font-mono text-[10px] font-semibold tabular-nums text-white"
              data-testid="portal-notification-badge"
            >
              {unread > 9 ? "9+" : unread}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="flex items-center gap-2 border-b border-stone-100 px-3 py-2">
          <p className="text-[12px] font-semibold text-stone-900">Client activity</p>
          {unread > 0 ? (
            <Button
              className="ml-auto"
              disabled={marking}
              onClick={() => void markRead()}
              size="xs"
              variant="ghost"
            >
              {marking ? (
                <Loader2 aria-hidden="true" className="animate-spin" />
              ) : (
                <CheckCheck aria-hidden="true" />
              )}
              Mark all read
            </Button>
          ) : null}
        </div>

        <div className="max-h-80 overflow-y-auto">
          {loading && !feed ? (
            <p className="flex items-center gap-2 px-3 py-4 text-[12px] text-stone-500" role="status">
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
              Checking for client activity…
            </p>
          ) : null}

          {error ? (
            <div className="px-3 py-3">
              <p className="text-[12px] text-red-700">{error}</p>
              <Button className="mt-2" onClick={() => void load()} size="xs" variant="outline">
                Try again
              </Button>
            </div>
          ) : null}

          {feed && feed.notifications.length === 0 && !error ? (
            <p className="px-3 py-6 text-center text-[12px] text-stone-500">
              No client activity yet. Uploads and questions from a portal link appear here.
            </p>
          ) : null}

          {feed?.notifications.map((item) => (
            <button
              className={cn(
                "flex w-full items-start gap-2 border-b border-stone-100 px-3 py-2 text-left transition-colors last:border-0 hover:bg-stone-50",
                item.unread && "bg-indigo-50/40",
              )}
              key={item.id}
              onClick={() => {
                setOpen(false);
                navigate(`/shipments/${item.shipment_id}/verify`);
              }}
              type="button"
            >
              {item.kind === "portal_upload" ? (
                <FileUp aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-indigo-600" />
              ) : (
                <MessageSquare aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-indigo-600" />
              )}
              <span className="min-w-0">
                <span className="block truncate text-[12px] font-medium text-stone-900">
                  {item.title}
                </span>
                {item.body ? (
                  <span className="mt-0.5 line-clamp-2 block text-[11px] text-stone-600">
                    {item.body}
                  </span>
                ) : null}
                <span className="mt-0.5 block font-mono text-[10px] text-stone-400">
                  {item.shipment_reference} · {formatTimestamp(item.created_at)}
                </span>
              </span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
