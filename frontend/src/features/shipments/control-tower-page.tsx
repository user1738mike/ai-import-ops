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
  CircleSlash,
  Copy,
  FileSearch,
  Loader2,
  Plane,
  RefreshCw,
  Search,
  Ship,
  TrainFront,
  Truck,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { useShellActions } from "../../components/layout/shell-actions";
import { Alert } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { Input } from "../../components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "../../components/ui/tabs";
import { exportShipmentsCsv, getShipmentPage } from "../../lib/api";
import { useTriageSummary } from "../../lib/summary-store";
import type {
  ClearanceStage,
  PaginationMeta,
  Shipment,
  ShipmentListResponse,
  TriageCounts,
  TriageStatus,
} from "../../lib/types";
import { clearanceStageLabels, formatShortDate, transportModeLabels } from "../../lib/utils";

const SEARCH_DEBOUNCE_MS = 250;

const BUCKETS: { value: TriageStatus; label: string; key: keyof TriageCounts }[] = [
  { value: "all", label: "All active", key: "all_active" },
  { value: "missing_paperwork", label: "Missing paperwork", key: "missing_paperwork" },
  { value: "data_mismatches", label: "Data mismatches", key: "data_mismatches" },
  { value: "demurrage_risk", label: "Demurrage risk", key: "demurrage_risk" },
  { value: "ready_to_lodge", label: "Ready to lodge", key: "ready_to_lodge" },
];

const MODE_ICONS = { sea: Ship, air: Plane, road: Truck, rail: TrainFront };

const PAGE_SIZES = [10, 25, 50];

interface Filters {
  status: TriageStatus;
  search: string;
  transportMode: string;
  portOfDischarge: string;
  clearanceStage: string;
}

const INITIAL_FILTERS: Filters = {
  status: "all",
  search: "",
  transportMode: "",
  portOfDischarge: "",
  clearanceStage: "",
};

function freeDaysCell(shipment: Shipment) {
  const free = shipment.free_days;
  if (free.status === "awaiting_ata" || free.free_days_remaining === null) {
    return <span className="text-[11px] text-slate-400">No ATA recorded</span>;
  }
  if (free.status === "overdue") {
    return (
      <span className="flex flex-col gap-0.5">
        <span className="font-mono text-[12px] font-semibold tabular-nums text-red-700">
          {free.days_overdue}d over
        </span>
        <span className="text-[11px] text-slate-500">{free.free_days_allowed} free days</span>
      </span>
    );
  }
  return (
    <span className="flex flex-col gap-0.5">
      <span
        className={[
          "font-mono text-[12px] font-semibold tabular-nums",
          free.status === "tight" ? "text-amber-700" : "text-slate-900",
        ].join(" ")}
      >
        {free.free_days_remaining}d left
      </span>
      <span className="text-[11px] text-slate-500">
        ATA {formatShortDate(free.ata_date)}
      </span>
    </span>
  );
}

function auditCell(shipment: Shipment) {
  const { audit_status: audit } = shipment;
  if (!audit.has_check) {
    return <Badge tone="outline">Not audited</Badge>;
  }
  return (
    <span className="flex flex-wrap items-center gap-1">
      {audit.missing_document_types.length ? (
        <Badge tone="amber">{audit.missing_document_types.length} missing</Badge>
      ) : null}
      {audit.unresolved_mismatch_count ? (
        <Badge tone="red">{audit.unresolved_mismatch_count} mismatch</Badge>
      ) : null}
      {audit.unextractable_document_types.length ? (
        <Badge tone="amber">
          {audit.unextractable_document_types.length} unreadable
        </Badge>
      ) : null}
      {!audit.missing_document_types.length &&
      !audit.unresolved_mismatch_count &&
      !audit.unextractable_document_types.length ? (
        <Badge tone="emerald">Clean</Badge>
      ) : null}
      {audit.unresolved_count > 0 ? (
        <span className="font-mono text-[11px] tabular-nums text-slate-500">
          {audit.unresolved_count} open
        </span>
      ) : null}
    </span>
  );
}

/** Exception-first landing: five live buckets over one audited register. */
export function ControlTowerPage() {
  const navigate = useNavigate();
  const { openIntake } = useShellActions();
  const summary = useTriageSummary();
  const [filters, setFilters] = useState<Filters>(INITIAL_FILTERS);
  const [searchDraft, setSearchDraft] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [data, setData] = useState<ShipmentListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setFilters((current) =>
        current.search === searchDraft.trim()
          ? current
          : { ...current, search: searchDraft.trim() },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchDraft]);

  useEffect(() => {
    setPage(1);
  }, [filters.status, filters.search, filters.transportMode, filters.portOfDischarge, filters.clearanceStage]);

  const load = useCallback(
    (signal: AbortSignal) => {
      setLoading(true);
      return getShipmentPage(
        {
          status: filters.status,
          search: filters.search,
          transport_mode: filters.transportMode,
          port_of_discharge: filters.portOfDischarge,
          clearance_stage: filters.clearanceStage,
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
      filters.clearanceStage,
      filters.search,
      filters.status,
      filters.transportMode,
      filters.portOfDischarge,
      page,
      pageSize,
    ],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, refreshNonce]);

  const counts = data?.summary ?? summary.counts;

  const columns = useMemo<ColumnDef<Shipment>[]>(
    () => [
      {
        accessorKey: "reference",
        header: "Shipment",
        cell: ({ row }) => (
          <span className="flex flex-col gap-0.5">
            <Link
              className="font-mono text-[12px] font-semibold text-indigo-700 hover:underline"
              to={`/shipments/${row.original.id}/verify`}
            >
              {row.original.reference}
            </Link>
            <span className="font-mono text-[11px] tabular-nums text-slate-400">
              {formatShortDate(row.original.created_at)}
            </span>
          </span>
        ),
      },
      {
        accessorKey: "importer_name",
        header: "Importer",
        cell: ({ row }) => (
          <span className="flex flex-col gap-0.5">
            <span className="truncate text-[13px] text-slate-900">{row.original.importer_name}</span>
            <span className="text-[11px] text-slate-500">
              {clearanceStageLabels[row.original.clearance_stage] ?? row.original.clearance_stage}
            </span>
          </span>
        ),
      },
      {
        accessorKey: "bill_or_awb_number",
        header: "B/L or AWB",
        cell: ({ row }) => (
          <span className="font-mono text-[12px] tabular-nums text-slate-700">
            {row.original.bill_or_awb_number || "—"}
          </span>
        ),
      },
      {
        accessorKey: "transport_mode",
        header: "Mode",
        cell: ({ row }) => {
          const mode = row.original.transport_mode;
          const Icon = MODE_ICONS[mode as keyof typeof MODE_ICONS];
          return (
            <span className="flex items-center gap-1.5 text-[12px] text-slate-600">
              {Icon ? <Icon aria-hidden="true" className="h-3.5 w-3.5 text-slate-400" /> : null}
              {transportModeLabels[mode] ?? "Unset"}
            </span>
          );
        },
      },
      {
        accessorKey: "port_of_discharge",
        header: "POD",
        cell: ({ row }) => (
          <span className="font-mono text-[12px] uppercase tabular-nums text-slate-700">
            {row.original.port_of_discharge || "—"}
          </span>
        ),
      },
      {
        id: "free_days",
        header: "Free days",
        cell: ({ row }) => freeDaysCell(row.original),
      },
      {
        id: "audit_status",
        header: "Audit",
        cell: ({ row }) => auditCell(row.original),
      },
      {
        id: "ready",
        header: "Lodgement",
        cell: ({ row }) =>
          row.original.audit_status.ready_to_lodge ? (
            <Badge tone="emerald">Ready</Badge>
          ) : (
            <Badge tone="red">Blocked</Badge>
          ),
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) => (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button aria-label={`Actions for ${row.original.reference}`} size="icon" variant="ghost">
                <span className="text-[15px] leading-none">···</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onSelect={() => navigate(`/shipments/${row.original.id}/verify`)}>
                <FileSearch aria-hidden="true" className="h-3.5 w-3.5" />
                Open document audit
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => void navigator.clipboard?.writeText(row.original.reference)}
              >
                <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                Copy reference
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ),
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

  const pagination: PaginationMeta | null = data?.pagination ?? null;
  const filtersActive =
    filters.search !== "" ||
    filters.transportMode !== "" ||
    filters.portOfDischarge !== "" ||
    filters.clearanceStage !== "";

  async function handleExport() {
    setExporting(true);
    setExportError(null);
    try {
      const blob = await exportShipmentsCsv({
        status: filters.status,
        search: filters.search,
        transport_mode: filters.transportMode,
        port_of_discharge: filters.portOfDischarge,
        clearance_stage: filters.clearanceStage,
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

  const exceptions = counts.missing_paperwork + counts.data_mismatches;
  const blocked = Math.max(0, counts.all_active - counts.ready_to_lodge);
  const readyShare = counts.all_active
    ? Math.round((counts.ready_to_lodge / counts.all_active) * 100)
    : 0;

  const stats = [
    { label: "Active packets", value: counts.all_active, caption: "In the register now" },
    { label: "Ready to lodge", value: counts.ready_to_lodge, caption: `${readyShare}% of active` },
    { label: "Blocked packets", value: blocked, caption: "Cannot lodge yet" },
    { label: "Exceptions", value: exceptions, caption: "Paperwork + mismatch" },
    { label: "Demurrage risk", value: counts.demurrage_risk, caption: "Free time running out" },
  ];

  return (
    <div className="mx-auto w-full max-w-[1400px] px-4 pt-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[17px] font-semibold tracking-tight text-slate-900">Control Tower</h1>
          <p className="mt-0.5 text-[13px] text-slate-500">
            Every packet, ranked by what stops it from lodging.
          </p>
        </div>
        {pagination ? (
          <p className="font-mono text-[11px] tabular-nums text-slate-500">
            {pagination.count} packet{pagination.count === 1 ? "" : "s"} under this filter
          </p>
        ) : null}
      </div>

      <section aria-label="Register posture" className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-4">
        {stats.map((stat) => (
          <Card className="px-3 py-2.5" key={stat.label}>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              {stat.label}
            </p>
            <p className="mt-1 font-mono text-[20px] font-semibold tabular-nums leading-none text-slate-900">
              {loading && !data ? "—" : stat.value}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">{stat.caption}</p>
          </Card>
        ))}
      </section>

      <Card className="mt-3 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2">
          <Tabs
            onValueChange={(value) =>
              setFilters((current) => ({ ...current, status: value as TriageStatus }))
            }
            value={filters.status}
          >
            <TabsList>
              {BUCKETS.map((bucket) => (
                <TabsTrigger key={bucket.value} value={bucket.value}>
                  {bucket.label}
                  <span
                    className={[
                      "rounded-full px-1.5 py-0.5 font-mono text-[10px] tabular-nums",
                      filters.status === bucket.value
                        ? "bg-indigo-100 text-indigo-800"
                        : "bg-slate-100 text-slate-600",
                    ].join(" ")}
                  >
                    {counts[bucket.key]}
                  </span>
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <div className="flex items-center gap-1.5">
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
            <Button
              aria-label="Refresh register"
              disabled={loading}
              onClick={() => setRefreshNonce((value) => value + 1)}
              size="small"
              variant="ghost"
            >
              {loading ? (
                <Loader2 aria-hidden="true" className="animate-spin" />
              ) : (
                <RefreshCw aria-hidden="true" />
              )}
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 bg-slate-50/60 px-3 py-2">
          <label className="relative w-72" htmlFor="tower-search">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
            />
            <Input
              className="pl-7"
              id="tower-search"
              onChange={(event) => setSearchDraft(event.currentTarget.value)}
              placeholder="Reference, B/L, invoice, container, importer"
              value={searchDraft}
            />
            <span className="sr-only">Search shipments</span>
          </label>
          <Select
            onValueChange={(value) =>
              setFilters((current) => ({ ...current, transportMode: value === "all" ? "" : value }))
            }
            value={filters.transportMode || "all"}
          >
            <SelectTrigger aria-label="Filter by transport mode" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All modes</SelectItem>
              <SelectItem value="sea">Sea</SelectItem>
              <SelectItem value="air">Air</SelectItem>
              <SelectItem value="road">Road</SelectItem>
              <SelectItem value="rail">Rail</SelectItem>
            </SelectContent>
          </Select>
          <Input
            aria-label="Filter by port of discharge"
            className="w-32 font-mono text-[12px] uppercase"
            maxLength={5}
            onChange={(event) =>
              setFilters((current) => ({
                ...current,
                portOfDischarge: event.currentTarget.value.toUpperCase(),
              }))
            }
            placeholder="POD"
            value={filters.portOfDischarge}
          />
          <Select
            onValueChange={(value) =>
              setFilters((current) => ({
                ...current,
                clearanceStage: value === "all" ? "" : value,
              }))
            }
            value={filters.clearanceStage || "all"}
          >
            <SelectTrigger aria-label="Filter by clearance stage" className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All stages</SelectItem>
              {(Object.keys(clearanceStageLabels) as ClearanceStage[]).map((stage) => (
                <SelectItem key={stage} value={stage}>
                  {clearanceStageLabels[stage]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {filtersActive || filters.status !== "all" ? (
            <Button
              onClick={() => {
                setFilters(INITIAL_FILTERS);
                setSearchDraft("");
              }}
              size="small"
              variant="ghost"
            >
              <X aria-hidden="true" />
              Clear
            </Button>
          ) : null}
        </div>

        {exportError ? (
          <div className="px-3 pt-2">
            <Alert tone="error" title="Export failed">
              {exportError}
            </Alert>
          </div>
        ) : null}

        {error ? (
          <div className="p-3">
            <Alert
              action={
                <Button onClick={() => setRefreshNonce((value) => value + 1)} size="small" variant="outline">
                  Retry
                </Button>
              }
              title="Register unavailable"
              tone="error"
            >
              {error}
            </Alert>
          </div>
        ) : loading && !data ? (
          <div className="flex items-center justify-center gap-2 px-3 py-16 text-[13px] text-slate-500" role="status">
            <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
            Auditing the register…
          </div>
        ) : table.getRowModel().rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-4 py-14 text-center">
            <span className="grid h-10 w-10 place-items-center rounded-lg border border-slate-200 bg-slate-50">
              <CircleSlash aria-hidden="true" className="h-4 w-4 text-slate-400" />
            </span>
            <p className="text-[13px] font-medium text-slate-800">
              {filtersActive || filters.status !== "all"
                ? "No packet matches this filter"
                : "No shipment packets yet"}
            </p>
            <p className="max-w-sm text-[12px] text-slate-500">
              {filtersActive || filters.status !== "all"
                ? "Widen the filter, or clear it to see the whole register."
                : "File the first packet to start auditing invoices, packing lists, and transport documents against each other."}
            </p>
            <div className="mt-1 flex gap-2">
              {filtersActive || filters.status !== "all" ? (
                <Button
                  onClick={() => {
                    setFilters(INITIAL_FILTERS);
                    setSearchDraft("");
                  }}
                  size="small"
                  variant="outline"
                >
                  Clear filters
                </Button>
              ) : null}
              <Button onClick={openIntake} size="small">
                New shipment packet
              </Button>
            </div>
          </div>
        ) : (
          <div className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
            <Table>
              <TableHeader>
                {table.getHeaderGroups().map((headerGroup) => (
                  <TableRow key={headerGroup.id}>
                    {headerGroup.headers.map((header) => {
                      const sortable = header.column.getCanSort() && header.column.id !== "actions";
                      return (
                        <TableHead key={header.id}>
                          {sortable ? (
                            <Button
                              className="-ml-2 h-7 px-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                              onClick={header.column.getToggleSortingHandler()}
                              variant="ghost"
                            >
                              {flexRender(header.column.columnDef.header, header.getContext())}
                              <ArrowUpDown aria-hidden="true" className="h-3 w-3" />
                            </Button>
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
                  <TableRow key={row.id}>
                    {row.getVisibleCells().map((cell) => (
                      <TableCell key={cell.id} className="py-2">
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-3 py-2">
          <p className="font-mono text-[11px] tabular-nums text-slate-500" aria-live="polite">
            {pagination && pagination.count > 0
              ? `Showing ${pagination.showing_from}–${pagination.showing_to} of ${pagination.count}`
              : "Nothing to show"}
          </p>
          <div className="flex items-center gap-1.5">
            <Select
              onValueChange={(value) => {
                setPageSize(Number(value));
                setPage(1);
              }}
              value={String(pageSize)}
            >
              <SelectTrigger aria-label="Rows per page" className="w-[104px]">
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
              onClick={() => setPage((value) => Math.max(1, value - 1))}
              size="icon"
              variant="outline"
            >
              <ChevronLeft aria-hidden="true" />
            </Button>
            <span className="min-w-14 text-center font-mono text-[11px] tabular-nums text-slate-600">
              {pagination ? `${pagination.page} / ${pagination.total_pages || 1}` : "— / —"}
            </span>
            <Button
              aria-label="Next page"
              disabled={
                !pagination || pagination.page >= pagination.total_pages || loading
              }
              onClick={() => setPage((value) => value + 1)}
              size="icon"
              variant="outline"
            >
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
        </div>
      </Card>

      <p className="mt-2 px-1 text-[11px] text-slate-500">
        A packet needs a commercial invoice, a packing list, and the transport document for its
        mode: bill of lading by sea, airway bill by air.
      </p>
    </div>
  );
}
