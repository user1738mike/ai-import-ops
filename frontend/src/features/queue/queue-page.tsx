import { CheckCheck, Loader2, MousePointerClick, RefreshCw, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { Mono } from "../../components/data/mono";
import { EmptyState, ErrorState, LoadingState } from "../../components/data/states";
import { StatusPill } from "../../components/data/status-pill";
import { useRegisterPageMeta } from "../../components/layout/page-meta";
import { Alert } from "../../components/ui/alert";
import { Button, buttonVariants } from "../../components/ui/button";
import { bulkAcceptQueue } from "../../lib/api";
import { bulkReadyKeys, useQueue, type QueueFilterState } from "../../lib/queue-store";
import type { BulkAcceptResponse, ExceptionRow, QueueSort } from "../../lib/types";
import { documentTypeLabel } from "../../lib/utils";
import { QueueRowDrawer, type DrawerIntent } from "./queue-row-drawer";

const SORTS: { key: QueueSort; label: string }[] = [
  { key: "money_at_risk", label: "By money at risk" },
  { key: "free_days", label: "By free-day expiry" },
  { key: "customer_tier", label: "By customer" },
];

/** The four priority filters from the brief, as toggles with a real query behind them. */
const PRIORITY_FILTERS: {
  key: keyof QueueFilterState;
  label: string;
  value: string | boolean;
}[] = [
  { key: "min_money_at_risk", label: "Money at risk > KES 500k", value: "500000" },
  { key: "max_free_days", label: "Free days ≤ 2", value: "2" },
  { key: "blocked_only", label: "Blocked submissions", value: true },
  { key: "customer_tier", label: "Customer tier A", value: "A" },
];

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable ||
    target.getAttribute("role") === "textbox"
  );
}

export function moneyLabel(row: ExceptionRow): string {
  if (row.money_at_risk && row.money_at_risk_currency) {
    return `${row.money_at_risk_currency} ${row.money_at_risk}`;
  }
  return row.money_at_risk_unpriced ? "Not priced" : "—";
}

export function freeDaysLabel(row: ExceptionRow): string {
  if (row.days_overdue > 0) return `−${row.days_overdue}d overdue`;
  if (row.free_days_remaining === null) return "—";
  return `${row.free_days_remaining}d left`;
}

function toneFor(row: ExceptionRow): "red" | "amber" | "neutral" {
  if (row.days_overdue > 0) return "red";
  if (row.free_days_remaining !== null && row.free_days_remaining <= 2) return "amber";
  return "neutral";
}

function filterActive(filters: QueueFilterState, filter: (typeof PRIORITY_FILTERS)[number]) {
  const current = filters[filter.key];
  return typeof filter.value === "boolean" ? current === filter.value : current === filter.value;
}

/**
 * Screen B — the exception queue.
 *
 * One row per unresolved exception, ordered by the server. The keyboard is the
 * primary interface: J/K move, Enter accepts what the engine recommends (or
 * opens the drawer when it recommends nothing), E edits the source value, O
 * records an override, Esc closes the drawer, `?` lists all of it. Everything
 * the screen offers is a call the API accepts — there is no button here that
 * only looks like one.
 */
export function QueuePage() {
  const navigate = useNavigate();
  const {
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
  } = useQueue();
  const [cursor, setCursor] = useState(0);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [drawer, setDrawer] = useState<{ key: string; intent: DrawerIntent } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<BulkAcceptResponse | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);

  useRegisterPageMeta({ reference: "Exception Queue" });

  const focused = rows[Math.min(cursor, Math.max(rows.length - 1, 0))] ?? null;
  const drawerRow = drawer ? (rows.find((row) => row.exception_key === drawer.key) ?? null) : null;
  const readyKeys = useMemo(() => bulkReadyKeys(rows, checked), [checked, rows]);
  const activeFilters = PRIORITY_FILTERS.filter((filter) => filterActive(filters, filter));

  // The selected row must stay visible while J/K walk the list.
  useEffect(() => {
    const selected = tableRef.current?.querySelector<HTMLElement>("[data-selected=true]");
    selected?.scrollIntoView?.({ block: "nearest" });
  }, [focused]);

  const openDrawer = useCallback((row: ExceptionRow, intent: DrawerIntent) => {
    setDrawer({ key: row.exception_key, intent });
  }, []);

  const acceptRecommendation = useCallback(
    async (row: ExceptionRow) => {
      setBusy(row.exception_key);
      setActionError(null);
      try {
        const response = await bulkAcceptQueue([row.exception_key]);
        setOutcome(response);
        const result = response.results[0];
        if (result?.status === "accepted") refresh();
        else if (result) setActionError(result.message);
      } catch (requestError) {
        setActionError(
          requestError instanceof Error
            ? requestError.message
            : "The recommendation was not applied.",
        );
      } finally {
        setBusy(null);
      }
    },
    [refresh],
  );

  const acceptChecked = useCallback(async () => {
    if (!readyKeys.length) return;
    setBusy("bulk");
    setActionError(null);
    try {
      const response = await bulkAcceptQueue(readyKeys);
      setOutcome(response);
      setChecked(new Set());
      refresh();
    } catch (requestError) {
      setActionError(
        requestError instanceof Error ? requestError.message : "The batch was not applied.",
      );
    } finally {
      setBusy(null);
    }
  }, [readyKeys, refresh]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return;
      const key = event.key.toLowerCase();

      if (key === "escape" && drawer) {
        // Radix closes the sheet too; this keeps the state in one place.
        event.preventDefault();
        setDrawer(null);
        return;
      }
      if (key === "j" || key === "k") {
        if (!rows.length) return;
        event.preventDefault();
        const step = key === "j" ? 1 : -1;
        const next = Math.min(Math.max(cursor + step, 0), rows.length - 1);
        setCursor(next);
        const row = rows[next];
        if (row && drawer) setDrawer({ key: row.exception_key, intent: drawer.intent });
        return;
      }
      if (!focused) return;
      if (event.key === "Enter") {
        // Enter on a single row is a human decision: it applies whatever the
        // engine recommends, even below the bulk threshold, because the clerk
        // is looking at the evidence. The toolbar is the one that must be sure.
        if (focused.recommended_action) {
          event.preventDefault();
          void acceptRecommendation(focused);
        } else {
          event.preventDefault();
          openDrawer(focused, "view");
        }
        return;
      }
      if (key === "e") {
        event.preventDefault();
        openDrawer(focused, "edit");
        return;
      }
      if (key === "o") {
        event.preventDefault();
        openDrawer(focused, "override");
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [acceptRecommendation, cursor, drawer, focused, openDrawer, rows]);

  const allChecked = rows.length > 0 && rows.every((row) => checked.has(row.exception_key));

  return (
    <div className="space-y-3 p-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[15px] font-semibold tracking-tight text-stone-900">
            Exception Queue
          </h1>
          <p className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px] text-stone-500">
            <span>
              <Mono>{summary?.total ?? rows.length}</Mono> exception(s) in view
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <Mono>
                {summary
                  ? `${summary.exposure.currency} ${summary.exposure.amount}`
                  : "—"}
              </Mono>{" "}
              at risk
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <Mono>{summary?.blocked ?? 0}</Mono> blocked
            </span>
            {summary && summary.unpriced > 0 ? (
              <>
                <span aria-hidden="true">·</span>
                <span title="Exposure with no valuation or exchange rate on file">
                  <Mono>{summary.unpriced}</Mono> unpriced
                </span>
              </>
            ) : null}
            {openCount !== (summary?.total ?? openCount) ? (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  <Mono>{openCount}</Mono> open in total
                </span>
              </>
            ) : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link className={buttonVariants({ size: "small", variant: "outline" })} to="/shipments">
            Control Tower
          </Link>
          <Button
            aria-label="Refresh the queue"
            disabled={loading}
            onClick={refresh}
            size="icon-sm"
            variant="ghost"
          >
            <RefreshCw aria-hidden="true" />
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div aria-label="Sort the queue" className="flex flex-wrap items-center gap-1" role="group">
          {SORTS.map((option) => (
            <Button
              aria-pressed={sort === option.key}
              className={sort === option.key ? "bg-stone-900 text-white hover:bg-stone-800" : ""}
              key={option.key}
              onClick={() => setSort(option.key)}
              size="small"
              variant={sort === option.key ? "ghost" : "outline"}
            >
              {option.label}
            </Button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono text-[10px] text-stone-400">?</span>
          <Button
            disabled={busy !== null || readyKeys.length === 0}
            onClick={() => void acceptChecked()}
            size="small"
          >
            {busy === "bulk" ? (
              <Loader2 aria-hidden="true" className="animate-spin" />
            ) : (
              <CheckCheck aria-hidden="true" />
            )}
            Bulk accept recommended
            {checked.size ? (
              <Mono className="ml-1 text-white/90">
                {readyKeys.length}/{checked.size}
              </Mono>
            ) : null}
          </Button>
        </div>
      </div>

      <div aria-label="Priority filters" className="flex flex-wrap items-center gap-1.5" role="group">
        {PRIORITY_FILTERS.map((filter) => {
          const active = filterActive(filters, filter);
          return (
            <Button
              aria-pressed={active}
              key={filter.key}
              onClick={() =>
                updateFilters({
                  [filter.key]: active
                    ? typeof filter.value === "boolean"
                      ? false
                      : ""
                    : filter.value,
                } as Partial<QueueFilterState>)
              }
              size="xs"
              variant={active ? "subtle" : "outline"}
            >
              {filter.label}
            </Button>
          );
        })}
        {activeFilters.length ? (
          <Button onClick={clearFilters} size="xs" variant="link">
            Clear filters
          </Button>
        ) : null}
      </div>

      {actionError ? (
        <Alert
          action={
            <Button onClick={() => setActionError(null)} size="xs" variant="outline">
              Dismiss
            </Button>
          }
          title="Action failed"
          tone="error"
        >
          {actionError}
        </Alert>
      ) : null}

      {outcome ? (
        <Alert
          action={
            <Button onClick={() => setOutcome(null)} size="xs" variant="outline">
              Dismiss
            </Button>
          }
          title={`Bulk accept: ${outcome.accepted} accepted, ${outcome.skipped} skipped, ${outcome.failed} failed`}
          tone={outcome.failed ? "warning" : "success"}
        >
          <ul className="list-inside list-disc space-y-0.5">
            {outcome.results
              .filter((result) => result.status !== "accepted")
              .slice(0, 4)
              .map((result) => (
                <li key={`${result.exception_key}-${result.status}`}>{result.message}</li>
              ))}
            {outcome.results.length === 0 ? <li>Nothing was selected.</li> : null}
          </ul>
        </Alert>
      ) : null}

      {loading && rows.length === 0 ? (
        <LoadingState label="Loading the exception queue…" />
      ) : error ? (
        <ErrorState
          message={error}
          onRetry={refresh}
          title="The exception queue did not load"
        />
      ) : rows.length === 0 ? (
        <EmptyState
          action={
            activeFilters.length ? (
              <Button onClick={clearFilters} size="small" variant="outline">
                Clear filters
              </Button>
            ) : (
              <Link className={buttonVariants({ size: "small", variant: "outline" })} to="/shipments">
                Browse the Control Tower
              </Link>
            )
          }
          description={
            activeFilters.length
              ? "No exception matches these filters. Clear them to see the whole queue."
              : "Every file is clear: no conflicts, no missing paperwork, nothing overdue."
          }
          title="No exceptions — everything is clear"
        />
      ) : (
        <div className="overflow-x-auto rounded-md border border-stone-200 bg-white">
          <table className="w-full border-collapse text-left" ref={tableRef}>
            <caption className="sr-only">
              Unresolved exceptions, ordered by {SORTS.find((option) => option.key === sort)?.label.toLowerCase()}
            </caption>
            <thead>
              <tr className="border-b border-stone-200 bg-stone-50 text-[10px] font-semibold tracking-wider text-stone-500 uppercase">
                <th className="w-8 px-2 py-1.5">
                  <input
                    aria-label="Select every exception in view"
                    checked={allChecked}
                    onChange={(event) =>
                      setChecked(
                        event.target.checked
                          ? new Set(rows.map((row) => row.exception_key))
                          : new Set(),
                      )
                    }
                    type="checkbox"
                  />
                </th>
                <th className="px-2 py-1.5">Exception</th>
                <th className="px-2 py-1.5">Money at risk</th>
                <th className="px-2 py-1.5">Free days</th>
                <th className="px-2 py-1.5">Tier</th>
                <th className="px-2 py-1.5">Recommended action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const isFocused = index === Math.min(cursor, rows.length - 1);
                const isChecked = checked.has(row.exception_key);
                return (
                  <tr
                    className={[
                      "border-b border-stone-100 align-top last:border-b-0",
                      isFocused ? "bg-indigo-50/60" : "hover:bg-stone-50",
                    ].join(" ")}
                    data-selected={isFocused}
                    key={row.exception_key}
                    onClick={() => setCursor(index)}
                  >
                    <td className="px-2 py-2">
                      <input
                        aria-label={`Select ${row.exception_label} on ${row.shipment_ref}`}
                        checked={isChecked}
                        onChange={(event) => {
                          const next = new Set(checked);
                          if (event.target.checked) next.add(row.exception_key);
                          else next.delete(row.exception_key);
                          setChecked(next);
                        }}
                        onClick={(event) => event.stopPropagation()}
                        type="checkbox"
                      />
                    </td>
                    <td className="px-2 py-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[12px] font-medium text-stone-900">
                          {row.exception_label}
                        </span>
                        {row.blocked ? <StatusPill tone="amber">Blocked</StatusPill> : null}
                        {row.exception_type === "discrepancy" && row.field_name ? (
                          <Mono className="text-[10px] text-stone-500">{row.field_name}</Mono>
                        ) : null}
                      </div>
                      <p className="mt-0.5 max-w-[420px] text-[11px] leading-[1.45] text-stone-600">
                        {row.detail}
                      </p>
                      <p className="mt-0.5 flex items-center gap-1.5 text-[10px] text-stone-500">
                        <Link
                          className="font-mono text-indigo-700 hover:underline"
                          onClick={(event) => event.stopPropagation()}
                          to={`/shipments/${row.shipment_id}/verify`}
                        >
                          {row.shipment_ref}
                        </Link>
                        <span aria-hidden="true">·</span>
                        <span className="truncate">{row.importer}</span>
                        {row.documents.length ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="truncate">
                              {row.documents.map(documentTypeLabel).join(" / ")}
                            </span>
                          </>
                        ) : null}
                      </p>
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap">
                      <Mono
                        className={row.money_at_risk_unpriced ? "text-amber-800" : "text-stone-900"}
                        title={
                          row.money_at_risk_unpriced
                            ? "No valuation or exchange rate on file, so this exposure is unknown — not zero."
                            : undefined
                        }
                      >
                        {moneyLabel(row)}
                      </Mono>
                      {row.duty_at_risk || row.demurrage_at_risk ? (
                        <p className="mt-0.5 text-[10px] text-stone-500">
                          {row.duty_at_risk ? `duty ${row.duty_at_risk}` : null}
                          {row.duty_at_risk && row.demurrage_at_risk ? " + " : null}
                          {row.demurrage_at_risk ? `storage ${row.demurrage_at_risk}` : null}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap">
                      <StatusPill tone={toneFor(row)}>
                        <Mono className="text-[11px]">{freeDaysLabel(row)}</Mono>
                      </StatusPill>
                    </td>
                    <td className="px-2 py-2">
                      {row.customer_tier ? (
                        <StatusPill tone={row.customer_tier === "A" ? "indigo" : "neutral"}>
                          {row.customer_tier}
                        </StatusPill>
                      ) : (
                        <span className="text-[11px] text-stone-400">—</span>
                      )}
                    </td>
                    <td className="px-2 py-2">
                      {row.recommended_action ? (
                        <div className="flex flex-col items-start gap-1">
                          <Button
                            disabled={busy !== null || !row.resolvable}
                            onClick={(event) => {
                              event.stopPropagation();
                              void acceptRecommendation(row);
                            }}
                            size="xs"
                            variant="subtle"
                          >
                            {busy === row.exception_key ? (
                              <Loader2 aria-hidden="true" className="animate-spin" />
                            ) : (
                              <CheckCheck aria-hidden="true" />
                            )}
                            Accept {row.recommendation_confidence}
                          </Button>
                          <span className="max-w-[220px] text-[10px] leading-[1.4] text-stone-500">
                            {row.recommended_action.reason}
                          </span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1">
                          <Button
                            onClick={(event) => {
                              event.stopPropagation();
                              openDrawer(row, "view");
                            }}
                            size="xs"
                            variant="outline"
                          >
                            <TriangleAlert aria-hidden="true" />
                            Resolve
                          </Button>
                          <Button
                            aria-label={`Open ${row.shipment_ref} in the audit workbench`}
                            onClick={(event) => {
                              event.stopPropagation();
                              navigate(`/shipments/${row.shipment_id}/verify`);
                            }}
                            size="icon-xs"
                            variant="ghost"
                          >
                            <MousePointerClick aria-hidden="true" />
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-[11px] text-stone-500">
        Press <kbd className="rounded border border-stone-300 bg-stone-50 px-1 font-mono">?</kbd>{" "}
        for the key map. Rows are ordered by the server, so two clerks see the same top row.
      </p>

      <QueueRowDrawer
        intent={drawer?.intent ?? "view"}
        onClose={() => setDrawer(null)}
        onResolved={refresh}
        row={drawerRow}
      />
    </div>
  );
}
