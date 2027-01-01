import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import {
  ArrowDownToLine,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  FileSearch,
  FileStack,
  Loader2,
  Plane,
  RefreshCw,
  Ship,
  TrainFront,
  Truck,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

import { CopyButton } from "../../components/data/copy-button";
import { Mono } from "../../components/data/mono";
import { StatusPill, type PillTone } from "../../components/data/status-pill";
import { useShellActions } from "../../components/layout/shell-actions";
import { Badge } from "../../components/ui/badge";
import { Button, buttonVariants } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { NumberTicker } from "../../components/ui/number-ticker";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table";
import { exportShipmentsCsv, getShipmentFacets, getShipmentPage } from "../../lib/api";
import { ManageDocumentsDialog } from "./manage-documents-dialog";
import { getShipmentListVersion, subscribeShipmentList } from "../../lib/shipment-list-store";
import { useTriageSummary } from "../../lib/summary-store";
import type {
  ClearanceStage,
  Shipment,
  ShipmentFacets,
  ShipmentListResponse,
  TriageCounts,
  TriageStatus,
} from "../../lib/types";
import { clearanceStageLabels, formatShortDate, transportModeLabels } from "../../lib/utils";
import { useClientFilter } from "../../lib/workspace-store";

const MODE_ICONS = { sea: Ship, air: Plane, road: Truck, rail: TrainFront };

const PAGE_SIZES = [10, 25, 50];

const STAGE_TONES: Record<ClearanceStage, PillTone> = {
  packet_received: "indigo",
  verified: "emerald",
  entry_lodged: "indigo",
  duties_paid: "emerald",
  customs_release: "emerald",
  gate_out: "neutral",
};

interface TriageCard {
  value: TriageStatus;
  label: string;
  key: keyof TriageCounts;
  pill: string;
  tone: PillTone;
  test: (value: number) => PillTone;
}

const TRIAGE_CARDS: TriageCard[] = [
  {
    value: "all",
    label: "All Active",
    key: "all_active",
    pill: "In register",
    tone: "neutral",
    test: () => "neutral",
  },
  {
    value: "missing_paperwork",
    label: "Missing Paperwork",
    key: "missing_paperwork",
    pill: "Needs filing",
    tone: "amber",
    test: () => "amber",
  },
  {
    value: "data_mismatches",
    label: "Data Mismatches",
    key: "data_mismatches",
    pill: "Unresolved",
    tone: "red",
    test: () => "red",
  },
  {
    value: "demurrage_risk",
    label: "Demurrage Risk ≤48h",
    key: "demurrage_risk",
    pill: "Free time",
    tone: "red",
    test: (value) => (value > 0 ? "red" : "emerald"),
  },
  {
    value: "ready_to_lodge",
    label: "Ready to Lodge",
    key: "ready_to_lodge",
    pill: "Lodgeable",
    tone: "emerald",
    test: () => "emerald",
  },
];

function grossWeightLabel(shipment: Shipment): string {
  const fieldValues = shipment.latest_check?.result?.field_values ?? {};
  for (const values of Object.values(fieldValues)) {
    const weight = values?.["gross_weight"];
    if (weight === null || weight === undefined || weight === "") continue;
    const numeric = Number(weight);
    if (Number.isFinite(numeric)) return `${numeric.toLocaleString("en-KE")} KG`;
    return `${String(weight)}`;
  }
  const documents = shipment.documents.length;
  return `${documents} doc${documents === 1 ? "" : "s"}`;
}

function freeDaysCell(shipment: Shipment) {
  const free = shipment.free_days;
  if (free.status === "awaiting_ata" || free.free_days_remaining === null) {
    return (
      <span className="text-[11px] text-stone-400" title="No arrival date has been recorded">
        No ATA
      </span>
    );
  }
  const remaining = free.free_days_remaining;
  const tone: PillTone = remaining <= 0 ? "red" : remaining <= 3 ? "amber" : "emerald";
  const label = remaining > 0 ? `${remaining}d Free Left` : `Overdue +${free.days_overdue}d`;
  return (
    <span className="flex flex-col items-start gap-0.5">
      <span
        className={[
          "inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums",
          tone === "red"
            ? "border-red-200 bg-red-50 text-red-800"
            : tone === "amber"
              ? "border-amber-200 bg-amber-50 text-amber-800"
              : "border-emerald-200 bg-emerald-50 text-emerald-800",
        ].join(" ")}
      >
        {label}
      </span>
      <span className="font-mono text-[10px] tabular-nums text-stone-400">
        ATA {formatShortDate(free.ata_date)}
      </span>
    </span>
  );
}

function auditExceptionsCell(shipment: Shipment) {
  const audit = shipment.audit_status;
  if (!audit.has_check) {
    return <Badge tone="outline">Not audited</Badge>;
  }
  const missing = audit.missing_document_types.length;
  const mismatches = audit.unresolved_mismatch_count;
  const unreadable = audit.unextractable_document_types.length;
  if (!missing && !mismatches && !unreadable) {
    return <Badge tone="emerald">Verified · Ready</Badge>;
  }
  return (
    <span className="flex flex-wrap items-center gap-1">
      {mismatches ? (
        <Badge tone="red">
          {mismatches} Mismatch{mismatches === 1 ? "" : "es"}
        </Badge>
      ) : null}
      {missing ? (
        <Badge tone="amber">
          {missing} Missing Doc{missing === 1 ? "" : "s"}
        </Badge>
      ) : null}
      {unreadable ? <Badge tone="amber">{unreadable} Unreadable</Badge> : null}
    </span>
  );
}

/** Exception-first landing: five live buckets over one audited register. */
export function ControlTowerPage() {
  const navigate = useNavigate();
  const { openIntake } = useShellActions();
  const summary = useTriageSummary();
  const { clientFilter } = useClientFilter();
  const [params, setParams] = useSearchParams();

  const status = (params.get("status") as TriageStatus | null) ?? "all";
  const transportMode = params.get("transport_mode") ?? "";
  const portOfDischarge = params.get("port_of_discharge") ?? "";
  const clearanceStage = params.get("clearance_stage") ?? "";
  const page = Math.max(1, Number(params.get("page") ?? 1) || 1);
  const pageSize = PAGE_SIZES.includes(Number(params.get("page_size")))
    ? Number(params.get("page_size"))
    : 25;

  const [data, setData] = useState<ShipmentListResponse | null>(null);
  const [facets, setFacets] = useState<ShipmentFacets | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const shipmentListVersion = useSyncExternalStore(subscribeShipmentList, getShipmentListVersion);
  const [documentsShipment, setDocumentsShipment] = useState<Shipment | null>(null);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const setParam = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(params);
      for (const [key, value] of Object.entries(patch)) {
        if (!value) next.delete(key);
        else next.set(key, value);
      }
      next.delete("page");
      setParams(next, { replace: true });
    },
    [params, setParams],
  );

  useEffect(() => {
    const controller = new AbortController();
    getShipmentFacets(controller.signal)
      .then(setFacets)
      .catch(() => {
        // The toolbar degrades to "no options"; the register itself still loads.
      });
    return () => controller.abort();
  }, [clientFilter?.id]);

  const load = useCallback(
    (signal: AbortSignal) => {
      setLoading(true);
      return getShipmentPage(
        {
          status,
          transport_mode: transportMode,
          port_of_discharge: portOfDischarge,
          clearance_stage: clearanceStage,
          importer_client: clientFilter?.id ?? null,
          page,
          page_size: pageSize,
        },
        signal,
      )
        .then((response) => {
          setData(response);
          setError(null);
        })
        .catch((requestError: unknown) => {
          if (signal.aborted) return;
          setError(
            requestError instanceof Error
              ? requestError.message
              : "Could not load the shipment register.",
          );
        })
        .finally(() => {
          if (!signal.aborted) setLoading(false);
        });
    },
    [
      clearanceStage,
      clientFilter?.id,
      page,
      pageSize,
      portOfDischarge,
      status,
      transportMode,
    ],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, refreshNonce, shipmentListVersion]);

  const counts = data?.summary ?? summary.counts;

  const columns = useMemo<ColumnDef<Shipment>[]>(
    () => [
      {
        accessorKey: "reference",
        header: "Shipment Ref",
        cell: ({ row }) => (
          <span className="flex flex-col items-start gap-1 leading-tight">
            <Link
              className="font-mono text-[12px] font-semibold tabular-nums text-indigo-700 hover:underline"
              to={`/shipments/${row.original.id}/verify`}
            >
              {row.original.reference}
            </Link>
            {row.original.created_from_inbox &&
            (row.original.clearance_stage === "packet_received" ||
              row.original.clearance_stage === "verified") ? (
              <StatusPill className="px-1.5 text-[10px]" tone="amber">
                Auto-created: Needs Review
              </StatusPill>
            ) : null}
          </span>
        ),
      },
      {
        accessorKey: "importer_name",
        header: "Importer / Client",
        cell: ({ row }) => (
          <span className="flex min-w-0 flex-col leading-tight">
            <span className="max-w-52 truncate text-[13px] font-medium text-stone-900">
              {row.original.importer_name}
            </span>
            <Mono className="text-[10px] text-stone-500">{grossWeightLabel(row.original)}</Mono>
          </span>
        ),
      },
      {
        accessorKey: "bill_or_awb_number",
        header: "B/L or AWB",
        cell: ({ row }) =>
          row.original.bill_or_awb_number ? (
            <span className="flex items-center gap-0.5">
              <Mono className="text-[11px] text-stone-700">{row.original.bill_or_awb_number}</Mono>
              <CopyButton
                className="h-5 w-5 opacity-0 transition-opacity group-hover/row:opacity-100"
                label="B/L or AWB"
                value={row.original.bill_or_awb_number}
              />
            </span>
          ) : (
            <span className="text-[11px] text-stone-400">—</span>
          ),
      },
      {
        accessorKey: "transport_mode",
        header: "Mode & Route",
        cell: ({ row }) => {
          const mode = row.original.transport_mode;
          const Icon = MODE_ICONS[mode as keyof typeof MODE_ICONS];
          return (
            <span className="flex flex-col gap-0.5">
              <span className="flex items-center gap-1.5">
                {Icon ? (
                  <Icon aria-hidden="true" className="size-3.5 shrink-0 text-stone-400" />
                ) : null}
                <Mono className="text-[11px] text-stone-700">
                  {row.original.port_of_loading || "—"} → {row.original.port_of_discharge || "—"}
                </Mono>
              </span>
              <span className="flex items-center gap-1 text-[10px] text-stone-500">
                {transportModeLabels[mode] ?? "Unset"}
                {row.original.incoterm ? (
                  <Badge className="px-1.5 py-0 text-[10px]" tone="outline">
                    {row.original.incoterm}
                  </Badge>
                ) : null}
              </span>
            </span>
          );
        },
      },
      {
        accessorKey: "clearance_stage",
        header: "Clearance Stage",
        cell: ({ row }) => {
          const stage = row.original.clearance_stage;
          return (
            <StatusPill tone={STAGE_TONES[stage] ?? "indigo"}>
              {clearanceStageLabels[stage] ?? stage}
            </StatusPill>
          );
        },
      },
      {
        id: "audit",
        header: "Audit Exceptions",
        cell: ({ row }) => auditExceptionsCell(row.original),
      },
      {
        id: "free_days",
        header: "Port Free Days / ATA",
        cell: ({ row }) => freeDaysCell(row.original),
      },
      {
        id: "action",
        header: "Action",
        cell: ({ row }) => {
          const flagged = !row.original.audit_status.ready_to_lodge;
          return (
            <span className="flex items-center gap-1">
              <Button
                onClick={() => navigate(`/shipments/${row.original.id}/verify`)}
                size="xs"
                variant={flagged ? "primary" : "outline"}
              >
                <FileSearch aria-hidden="true" />
                {flagged ? "Verify Docs" : "Open File"}
              </Button>
              <Button
                aria-label={`Manage documents for ${row.original.reference}`}
                onClick={() => setDocumentsShipment(row.original)}
                size="xs"
                variant="outline"
              >
                <FileStack aria-hidden="true" />
                Documents
              </Button>
            </span>
          );
        },
      },
    ],
    [navigate],
  );

  const table = useReactTable({
    data: data?.results ?? [],
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const pagination = data?.pagination ?? null;
  const filtersActive =
    transportMode !== "" || portOfDischarge !== "" || clearanceStage !== "" || status !== "all";

  async function handleExport() {
    setExporting(true);
    setExportError(null);
    try {
      const blob = await exportShipmentsCsv({
        status,
        transport_mode: transportMode,
        port_of_discharge: portOfDischarge,
        clearance_stage: clearanceStage,
        importer_client: clientFilter?.id ?? null,
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `shipments-${new Date().toISOString().slice(0, 10)}.csv`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (requestError) {
      setExportError(
        requestError instanceof Error ? requestError.message : "Could not export the register.",
      );
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="w-full px-3 py-3">
      <div className="flex flex-wrap items-end justify-between gap-2 px-1">
        <div>
          <h1 className="text-[16px] font-semibold tracking-tight text-stone-900">Control Tower</h1>
          <p className="mt-0.5 text-[12px] text-stone-500">
            Every packet ranked by what stops it from lodging
            {clientFilter ? ` · ${clientFilter.name}` : ""}.
          </p>
        </div>
        {pagination ? (
          <p className="font-mono text-[11px] tabular-nums text-stone-500">
            {pagination.count} packet{pagination.count === 1 ? "" : "s"} under this filter
          </p>
        ) : null}
      </div>

      <section aria-label="Triage strip" className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-5">
        {TRIAGE_CARDS.map((card) => {
          const count = counts[card.key];
          const active = status === card.value;
          return (
            <button
              aria-pressed={active}
              className={[
                "rounded-lg border border-stone-200 bg-white p-4 text-left shadow-[0_1px_2px_rgba(28,25,23,0.04)] transition-shadow hover:border-stone-300",
                active ? "ring-2 ring-indigo-600 ring-offset-0" : "",
              ].join(" ")}
              key={card.value}
              onClick={() =>
                setParam({
                  status: card.value === "all" || card.value === status ? null : card.value,
                })
              }
              type="button"
            >
              <span className="block text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                {card.label}
              </span>
              <span className="mt-1.5 flex items-baseline justify-between gap-2">
                <span className="text-[24px] font-semibold leading-none text-stone-900">
                  {loading && !data ? (
                    <span className="text-stone-300">—</span>
                  ) : (
                    <NumberTicker value={count} />
                  )}
                </span>
                <StatusPill tone={card.test(count)}>{card.pill}</StatusPill>
              </span>
            </button>
          );
        })}
      </section>

      <Card className="mt-3 overflow-hidden">
        <div className="flex flex-wrap items-center gap-1.5 border-b border-stone-200 px-3 py-2">
          <Select
            onValueChange={(value) =>
              setParam({ transport_mode: value === "all" ? null : value })
            }
            value={transportMode || "all"}
          >
            <SelectTrigger aria-label="Filter by transport mode" className="h-7 w-[136px] text-xs">
              <SelectValue placeholder="All modes" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All modes</SelectItem>
              {(facets?.transport_modes ?? []).map((mode) => (
                <SelectItem key={mode.value} value={mode.value}>
                  {mode.label} · {mode.shipments}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            onValueChange={(value) =>
              setParam({ port_of_discharge: value === "all" ? null : value })
            }
            value={portOfDischarge || "all"}
          >
            <SelectTrigger aria-label="Filter by port of discharge" className="h-7 w-[168px] text-xs">
              <SelectValue placeholder="All ports" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All ports of discharge</SelectItem>
              {(facets?.ports_of_discharge ?? []).map((port) => (
                <SelectItem key={port.code} value={port.code}>
                  {port.code} · {port.shipments}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            onValueChange={(value) =>
              setParam({ clearance_stage: value === "all" ? null : value })
            }
            value={clearanceStage || "all"}
          >
            <SelectTrigger aria-label="Filter by clearance stage" className="h-7 w-[168px] text-xs">
              <SelectValue placeholder="All stages" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All clearance stages</SelectItem>
              {(facets?.clearance_stages ?? []).map((stage) => (
                <SelectItem key={stage.value} value={stage.value}>
                  {stage.label} · {stage.shipments}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {filtersActive ? (
            <Button
              onClick={() =>
                setParam({
                  status: null,
                  transport_mode: null,
                  port_of_discharge: null,
                  clearance_stage: null,
                })
              }
              size="xs"
              variant="ghost"
            >
              <X aria-hidden="true" />
              Clear filters
            </Button>
          ) : null}

          <div className="ml-auto flex items-center gap-1.5">
            <Button
              aria-label="Refresh register"
              disabled={loading}
              onClick={() => setRefreshNonce((value) => value + 1)}
              size="xs"
              variant="ghost"
            >
              <RefreshCw aria-hidden="true" className={loading ? "animate-spin" : ""} />
            </Button>
            <Button
              disabled={exporting || loading}
              onClick={() => void handleExport()}
              size="small"
              variant="outline"
            >
              {exporting ? (
                <Loader2 aria-hidden="true" className="animate-spin" />
              ) : (
                <ArrowDownToLine aria-hidden="true" />
              )}
              Export CSV
            </Button>
            {/* The register is for browsing; the queue is where work gets closed. */}
            <Link className={buttonVariants({ size: "small", variant: "primary" })} to="/queue">
              Open Exception Queue
            </Link>
          </div>
        </div>

        {exportError ? (
          <div className="border-b border-red-200 bg-red-50 px-3 py-2 text-[12px] text-red-900">
            Export failed: {exportError}
          </div>
        ) : null}

        {error ? (
          <div className="p-3">
            <div
              className="flex items-start justify-between gap-3 rounded-lg border border-red-300 bg-red-50 p-4 text-red-900"
              role="alert"
            >
              <div>
                <p className="text-[13px] font-semibold">Register unavailable</p>
                <p className="mt-0.5 text-[12px]">{error}</p>
              </div>
              <Button
                onClick={() => setRefreshNonce((value) => value + 1)}
                size="small"
                variant="outline"
              >
                Retry Request
              </Button>
            </div>
          </div>
        ) : loading && !data ? (
          <div
            className="flex items-center justify-center gap-2 px-3 py-16 text-[13px] text-stone-500"
            role="status"
          >
            <Loader2 aria-hidden="true" className="size-4 animate-spin text-indigo-600" />
            Fetching shipment compliance matrix…
          </div>
        ) : table.getRowModel().rows.length === 0 ? (
          <div className="p-3">
            <div className="rounded-lg border border-dashed border-stone-300 bg-white/60 p-8 text-center">
              <p className="text-[13px] font-semibold text-stone-800">
                {filtersActive ? "No packet matches these filters" : "No shipment packets yet"}
              </p>
              <p className="mx-auto mt-1 max-w-md text-[12px] leading-relaxed text-stone-500">
                {filtersActive
                  ? "Widen the filter, or reset it to see the whole register."
                  : "File the first packet to start auditing invoices, packing lists, and transport documents against each other."}
              </p>
              <div className="mt-3 flex justify-center gap-2">
                {filtersActive ? (
                  <Button
                    onClick={() =>
                      setParam({
                        status: null,
                        transport_mode: null,
                        port_of_discharge: null,
                        clearance_stage: null,
                      })
                    }
                    size="small"
                    variant="outline"
                  >
                    Reset Filters
                  </Button>
                ) : null}
                <Button onClick={openIntake} size="small">
                  New shipment packet
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
            <Table>
              <TableHeader>
                {table.getHeaderGroups().map((headerGroup) => (
                  <TableRow key={headerGroup.id}>
                    {headerGroup.headers.map((header) => {
                      const sortable =
                        header.column.getCanSort() &&
                        header.column.id !== "action" &&
                        header.column.id !== "audit" &&
                        header.column.id !== "free_days";
                      return (
                        <TableHead key={header.id}>
                          {sortable ? (
                            <button
                              className="-ml-1 inline-flex items-center gap-1 rounded px-1 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-stone-500 transition-colors hover:text-stone-800"
                              onClick={header.column.getToggleSortingHandler()}
                              type="button"
                            >
                              {flexRender(header.column.columnDef.header, header.getContext())}
                              <ArrowUpDown aria-hidden="true" className="size-3 text-stone-300" />
                            </button>
                          ) : (
                            flexRender(header.column.columnDef.header, header.getContext())
                          )}
                        </TableHead>
                      );
                    })}
                  </TableRow>
                ))}
              </TableHeader>
              <TableBody>
                {table.getRowModel().rows.map((row) => (
                  <TableRow className="group/row" key={row.id}>
                    {row.getVisibleCells().map((cell) => (
                      <TableCell key={cell.id}>
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-200 px-3 py-2">
          <p aria-live="polite" className="font-mono text-[11px] tabular-nums text-stone-500">
            {pagination && pagination.count > 0
              ? `Showing ${pagination.showing_from}–${pagination.showing_to} of ${pagination.count}`
              : "Nothing to show"}
          </p>
          <div className="flex items-center gap-1.5">
            <Select
              onValueChange={(value) => {
                const next = new URLSearchParams(params);
                next.set("page_size", value);
                next.delete("page");
                setParams(next, { replace: true });
              }}
              value={String(pageSize)}
            >
              <SelectTrigger aria-label="Rows per page" className="h-7 w-[112px] text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PAGE_SIZES.map((size) => (
                  <SelectItem key={size} value={String(size)}>
                    {size} / page
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              aria-label="Previous page"
              disabled={!pagination || pagination.page <= 1 || loading}
              onClick={() => {
                const next = new URLSearchParams(params);
                next.set("page", String(Math.max(1, page - 1)));
                setParams(next, { replace: true });
              }}
              size="icon-xs"
              variant="outline"
            >
              <ChevronLeft aria-hidden="true" />
            </Button>
            <span className="min-w-14 text-center font-mono text-[11px] tabular-nums text-stone-600">
              {pagination ? `${pagination.page} / ${pagination.total_pages || 1}` : "— / —"}
            </span>
            <Button
              aria-label="Next page"
              disabled={!pagination || pagination.page >= pagination.total_pages || loading}
              onClick={() => {
                const next = new URLSearchParams(params);
                next.set("page", String(page + 1));
                setParams(next, { replace: true });
              }}
              size="icon-xs"
              variant="outline"
            >
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
        </div>
      </Card>

      <p className="mt-2 px-1 text-[11px] text-stone-500">
        A packet needs a commercial invoice, a packing list, and the transport document for its
        mode: bill of lading by sea, airway bill by air.
      </p>

      <ManageDocumentsDialog
        onDeleted={async () => {
          await load(new AbortController().signal);
          summary.refresh();
        }}
        onOpenChange={(next) => {
          if (!next) setDocumentsShipment(null);
        }}
        open={documentsShipment !== null}
        shipment={documentsShipment}
      />
    </div>
  );
}
