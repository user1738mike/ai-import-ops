import { ListOrdered, Loader2, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { Mono } from "../../components/data/mono";
import { EmptyState, ErrorState, LoadingState } from "../../components/data/states";
import { StatusPill } from "../../components/data/status-pill";
import { useRegisterPageMeta } from "../../components/layout/page-meta";
import { Button, buttonVariants } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { Sheet } from "../../components/ui/sheet";
import { downloadExportPack, runComplianceCheck } from "../../lib/api";
import { useQueue } from "../../lib/queue-store";
import type { QueueRow, QueueUrgency } from "../../lib/types";
import { documentTypeLabel } from "../../lib/utils";
import { QueueRowDrawer, urgencyTone } from "./queue-row-drawer";

const FILTERS: { key: "" | QueueUrgency; label: string }[] = [
  { key: "", label: "All" },
  { key: "overdue", label: "Past free time" },
  { key: "demurrage", label: "Demurrage risk" },
  { key: "blocked", label: "Blocked" },
  { key: "ready", label: "Ready to lodge" },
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

function freeDaysLabel(row: QueueRow): string {
  if (row.free_days_remaining === null) return "—";
  if (row.days_overdue > 0) return `−${row.days_overdue}d`;
  return `${row.free_days_remaining}d`;
}

function workspaceFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * The queue: one ordered list of everything still in the clearing process.
 *
 * The server owns the order (money, then the clock, then the paperwork); this
 * screen never re-sorts, so two clerks looking at the same workspace see the
 * same top row. Keys: J/K move, Enter opens the row, O opens the shipment file,
 * E downloads the entry CSV, P runs the audit.
 */
export function QueuePage() {
  const navigate = useNavigate();
  const { rows: allRows, summary, loading, error, refresh } = useQueue();
  const [urgency, setUrgency] = useState<"" | QueueUrgency>("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [busy, setBusy] = useState<"audit" | "csv" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useRegisterPageMeta({ reference: "Queue" });

  // One ranked list, banded here — never a second server round trip that could
  // disagree with the counts in the header.
  const rows = useMemo(
    () => (urgency ? allRows.filter((row) => row.urgency === urgency) : allRows),
    [allRows, urgency],
  );
  const selectedIndex = useMemo(
    () => rows.findIndex((row) => row.shipment_id === selectedId),
    [rows, selectedId],
  );
  const selected = selectedIndex >= 0 ? rows[selectedIndex] : null;

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === "j" || key === "k") {
        event.preventDefault();
        if (!rows.length) return;
        const step = key === "j" ? 1 : -1;
        const nextIndex =
          selectedIndex < 0 ? 0 : Math.min(Math.max(selectedIndex + step, 0), rows.length - 1);
        const next = rows[nextIndex];
        if (next) setSelectedId(next.shipment_id);
        return;
      }
      if (!selected) return;
      if (event.key === "Enter") {
        event.preventDefault();
        setDrawerOpen(true);
        return;
      }
      if (key === "o") {
        event.preventDefault();
        navigate(`/shipments/${selected.shipment_id}/verify`);
        return;
      }
      if (key === "p") {
        event.preventDefault();
        setBusy("audit");
        setActionError(null);
        runComplianceCheck(selected.shipment_id)
          .then(() => refresh())
          .catch((requestError: unknown) =>
            setActionError(
              requestError instanceof Error ? requestError.message : "The audit did not run.",
            ),
          )
          .finally(() => setBusy(null));
        return;
      }
      if (key === "e") {
        event.preventDefault();
        setBusy("csv");
        setActionError(null);
        downloadExportPack(selected.shipment_id, "customs_entry_csv")
          .then((blob) => workspaceFile(blob, `${selected.reference}-customs-entry.csv`))
          .catch((requestError: unknown) =>
            setActionError(
              requestError instanceof Error
                ? requestError.message
                : "The export pack is not ready.",
            ),
          )
          .finally(() => setBusy(null));
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigate, refresh, rows, selected, selectedIndex]);

  const exposure = summary?.exposure ?? [];

  return (
    <div className="w-full px-3 py-3">
      <div className="flex flex-wrap items-end justify-between gap-2 px-1">
        <div>
          <h1 className="flex items-center gap-1.5 text-[16px] font-semibold tracking-tight text-stone-900">
            <ListOrdered aria-hidden="true" className="size-4 text-indigo-600" />
            Queue
          </h1>
          <p className="mt-0.5 text-[12px] text-stone-500">
            Every file still in the clearing process, ordered by money at risk, then the free-time
            clock, then the paperwork standing in the way of lodgement.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {summary ? (
            <Mono className="text-[11px] tabular-nums text-stone-500">
              {summary.total} active
            </Mono>
          ) : null}
          <Button disabled={loading} onClick={refresh} size="small" variant="outline">
            <RefreshCw aria-hidden="true" className={loading ? "animate-spin" : undefined} />
            Refresh
          </Button>
        </div>
      </div>

      {summary ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 px-1">
          {exposure.map((line) => (
            <StatusPill key={line.currency} tone="red">
              {line.currency} {line.amount} storage accrued
            </StatusPill>
          ))}
          {summary.unpriced_overdue > 0 ? (
            <StatusPill tone="amber">
              {summary.unpriced_overdue} overdue with no daily rate on file
            </StatusPill>
          ) : null}
          {summary.by_urgency.ready > 0 ? (
            <StatusPill tone="emerald">{summary.by_urgency.ready} ready to lodge</StatusPill>
          ) : null}
        </div>
      ) : null}

      <div className="mt-2 flex flex-wrap items-center gap-1.5 px-1" role="group" aria-label="Filter the queue">
        {FILTERS.map((filter) => {
          const active = urgency === filter.key;
          const count = filter.key
            ? (summary?.by_urgency[filter.key] ?? 0)
            : (summary?.total ?? 0);
          return (
            <Button
              aria-pressed={active}
              key={filter.label}
              onClick={() => setUrgency(filter.key)}
              size="xs"
              variant={active ? "primary" : "outline"}
            >
              {filter.label}
              <Mono className="text-[10px] tabular-nums opacity-70">{count}</Mono>
            </Button>
          );
        })}
        <span className="ml-auto font-mono text-[10px] uppercase tracking-wide text-stone-400">
          J/K move · Enter open · O file · E entry CSV · P audit
        </span>
      </div>

      {actionError ? (
        <div className="mt-2 px-1">
          <p className="rounded-md border border-red-200 bg-red-50 px-2 py-1.5 text-[11px] text-red-800" role="alert">
            {actionError}
          </p>
        </div>
      ) : null}

      <Card className="mt-2 overflow-hidden">
        {loading && !allRows.length ? (
          <LoadingState label="Ordering the queue…" />
        ) : error && !allRows.length ? (
          <div className="p-2">
            <ErrorState message={error} onRetry={refresh} title="Queue unavailable" />
          </div>
        ) : !rows.length ? (
          <EmptyState
            description={
              urgency
                ? "No file is in this band right now. Clear the filter to see the whole queue."
                : "Nothing is waiting. Files appear here the moment a packet arrives and stay until they clear the gate."
            }
            title={urgency ? "Empty in this band" : "Queue is clear — 0 active files."}
            action={
              <Link className={buttonVariants({ size: "small", variant: "outline" })} to="/shipments">
                Open Control Tower
              </Link>
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-stone-200 bg-stone-50">
                  {["Shipment", "Free time", "Blocking", "Urgency", "Score"].map((heading) => (
                    <th
                      className="px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-stone-500"
                      key={heading}
                    >
                      {heading}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const active = row.shipment_id === selectedId;
                  return (
                    <tr
                      aria-selected={active}
                      className={[
                        "cursor-pointer border-b border-stone-100 last:border-0",
                        active ? "bg-indigo-50/70" : "hover:bg-stone-50",
                      ].join(" ")}
                      key={row.shipment_id}
                      onClick={() => setSelectedId(row.shipment_id)}
                      onDoubleClick={() => {
                        setSelectedId(row.shipment_id);
                        setDrawerOpen(true);
                      }}
                    >
                      <td className="px-2 py-1.5">
                        <Mono className="block text-[12px] font-semibold text-stone-900">
                          {row.reference}
                        </Mono>
                        <span className="block max-w-56 truncate text-[11px] text-stone-600">
                          {row.importer_name}
                        </span>
                        <span className="block font-mono text-[10px] uppercase tracking-wide text-stone-400">
                          {row.clearance_stage_label}
                        </span>
                      </td>
                      <td className="px-2 py-1.5">
                        <Mono
                          className={[
                            "text-[12px] font-semibold tabular-nums",
                            row.days_overdue > 0
                              ? "text-red-700"
                              : row.free_days_remaining !== null && row.free_days_remaining <= 2
                                ? "text-amber-700"
                                : "text-stone-800",
                          ].join(" ")}
                        >
                          {freeDaysLabel(row)}
                        </Mono>
                        {row.demurrage_amount ? (
                          <Mono className="block text-[10px] text-red-700">
                            {row.demurrage_currency} {row.demurrage_amount}
                          </Mono>
                        ) : null}
                      </td>
                      <td className="px-2 py-1.5">
                        <span className="flex flex-wrap gap-1">
                          {row.missing_document_types.slice(0, 2).map((documentType) => (
                            <StatusPill key={documentType} tone="red">
                              {documentTypeLabel(documentType)}
                            </StatusPill>
                          ))}
                          {row.missing_document_types.length > 2 ? (
                            <Mono className="text-[10px] text-stone-500">
                              +{row.missing_document_types.length - 2}
                            </Mono>
                          ) : null}
                          {row.unresolved_findings > 0 ? (
                            <Mono className="text-[10px] text-stone-600">
                              {row.unresolved_findings} finding
                              {row.unresolved_findings === 1 ? "" : "s"}
                            </Mono>
                          ) : null}
                          {!row.has_check ? (
                            <Mono className="text-[10px] text-amber-700">No audit</Mono>
                          ) : null}
                          {row.ready_to_lodge ? (
                            <StatusPill tone="emerald">Clean</StatusPill>
                          ) : null}
                        </span>
                      </td>
                      <td className="px-2 py-1.5">
                        <StatusPill tone={urgencyTone(row.urgency)}>{row.urgency_label}</StatusPill>
                      </td>
                      <td className="px-2 py-1.5">
                        <Mono className="text-[12px] font-semibold tabular-nums text-stone-700">
                          {row.score}
                        </Mono>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {busy ? (
        <p className="mt-2 flex items-center gap-1.5 px-1 text-[11px] text-stone-500" role="status">
          <Loader2 aria-hidden="true" className="size-3.5 animate-spin text-indigo-600" />
          {busy === "audit" ? "Running the audit…" : "Building the export pack…"}
        </p>
      ) : null}

      <Sheet
        description="Scored from the register's own facts — never an estimate."
        footer={
          selected ? (
            <>
              <Button onClick={() => setDrawerOpen(false)} variant="ghost">
                Close
              </Button>
              <Link
                className={buttonVariants({})}
                to={`/shipments/${selected.shipment_id}/verify`}
              >
                Open shipment file
              </Link>
            </>
          ) : null
        }
        onOpenChange={setDrawerOpen}
        open={drawerOpen && Boolean(selected)}
        title={selected ? `${selected.reference} · ${selected.urgency_label}` : "Queue row"}
        width="wide"
      >
        {selected ? <QueueRowDrawer onChanged={refresh} row={selected} /> : null}
      </Sheet>
    </div>
  );
}
