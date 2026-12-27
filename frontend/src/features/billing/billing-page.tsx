import { AreaChart, BadgeDelta } from "@tremor/react";
import { CreditCard, Download, FileWarning } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { Mono } from "../../components/data/mono";
import { EmptyState, LoadingState } from "../../components/data/states";
import { StatusPill } from "../../components/data/status-pill";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table";
import { getBillingUsage } from "../../lib/api";
import type { BillingUsage } from "../../lib/types";
import { formatShortDate, formatTimestamp } from "../../lib/utils";

const BILLING_LABELS: Record<string, string> = {
  included: "Included in subscription",
  per_shipment: "Billed per shipment",
  unconfigured: "Pricing not configured",
};

const DAY_MS = 24 * 60 * 60 * 1000;

interface CyclePoint {
  day: string;
  "Processed shipments": number;
}

/** Cumulative processed shipments per day of the cycle, from the register itself. */
function buildCycleSeries(usage: BillingUsage): CyclePoint[] {
  const start = new Date(`${usage.cycle.start}T00:00:00`);
  const end = new Date(`${usage.cycle.end}T00:00:00`);
  const today = new Date();
  const last = end.getTime() > today.getTime() ? today : end;
  const counts = new Map<string, number>();
  for (const row of usage.shipments) {
    const key = row.processed_at.slice(0, 10);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const points: CyclePoint[] = [];
  let running = 0;
  for (let time = start.getTime(); time <= last.getTime(); time += DAY_MS) {
    const cursor = new Date(time);
    const iso = `${cursor.getFullYear()}-${`${cursor.getMonth() + 1}`.padStart(2, "0")}-${`${cursor.getDate()}`.padStart(2, "0")}`;
    running += counts.get(iso) ?? 0;
    points.push({
      day: new Intl.DateTimeFormat("en-KE", { day: "2-digit", month: "short" }).format(cursor),
      "Processed shipments": running,
    });
  }
  return points;
}

/** Plan, this cycle's register, and the fee the workspace configured. */
export function BillingPage() {
  const [usage, setUsage] = useState<BillingUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const load = useCallback(
    (signal?: AbortSignal) =>
      getBillingUsage(signal)
        .then((response) => {
          setUsage(response);
          setError(null);
        })
        .catch((requestError: unknown) => {
          if (signal?.aborted) return;
          setError(
            requestError instanceof Error ? requestError.message : "Could not read billing usage.",
          );
        })
        .finally(() => {
          if (!signal?.aborted) setLoading(false);
        }),
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, nonce]);

  const series = useMemo(() => (usage ? buildCycleSeries(usage) : []), [usage]);

  function exportRegister() {
    if (!usage) return;
    const header = ["reference", "importer", "processed_at", "documents", "compliance", "billing"];
    const rows = usage.shipments.map((row) => [
      row.reference,
      row.importer_name,
      row.processed_at,
      String(row.documents_audited),
      row.compliance_status,
      row.billing_status,
    ]);
    const csv = [header, ...rows]
      .map((row) => row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `billing-register-${usage.cycle.start}-to-${usage.cycle.end}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  const comparison = usage?.comparison;
  const previousCount = comparison?.previous_cycle.processed_shipments ?? 0;
  const deltaType =
    !comparison || comparison.delta === 0
      ? "unchanged"
      : comparison.delta > 0
        ? "increase"
        : "decrease";
  const deltaCopy = comparison
    ? previousCount === 0
      ? `${comparison.delta >= 0 ? "+" : ""}${comparison.delta} vs 0`
      : `${comparison.delta >= 0 ? "+" : ""}${Math.round((comparison.delta / previousCount) * 100)}%`
    : "";

  return (
    <div className="w-full px-3 py-3">
      <div className="flex flex-wrap items-end justify-between gap-2 px-1">
        <div>
          <h1 className="text-[16px] font-semibold tracking-tight text-stone-900">
            Billing &amp; Usage
          </h1>
          <p className="mt-0.5 text-[12px] text-stone-500">
            {usage?.workspace ? usage.workspace.name : "Workspace"} · plan and processed-shipment
            register
          </p>
        </div>
        <Button
          disabled={!usage || usage.shipments.length === 0}
          onClick={exportRegister}
          size="small"
          variant="outline"
        >
          <Download aria-hidden="true" />
          Export register
        </Button>
      </div>

      <div className="mt-3 space-y-2">
        {loading && !usage ? (
          <Card>
            <LoadingState label="Reading the billing register…" />
          </Card>
        ) : error && !usage ? (
          <div className="flex items-start justify-between gap-3 rounded-lg border border-red-300 bg-red-50 p-4 text-red-900" role="alert">
            <div>
              <p className="text-[13px] font-semibold">Billing register unavailable</p>
              <p className="mt-0.5 text-[12px]">{error}</p>
            </div>
            <Button onClick={() => setNonce((value) => value + 1)} size="small" variant="outline">
              Retry Request
            </Button>
          </div>
        ) : usage ? (
          <>
            <div className="grid grid-cols-1 gap-2 lg:grid-cols-3">
              <Card className="p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                    Plan
                  </p>
                  <StatusPill tone={usage.plan.configured ? "indigo" : "amber"}>
                    {usage.plan.configured ? usage.plan.label : "Not configured"}
                  </StatusPill>
                </div>
                <Mono className="mt-1 block text-[20px] font-semibold text-stone-900">
                  {usage.plan.subscription_amount
                    ? `${usage.plan.currency ?? ""} ${usage.plan.subscription_amount}`
                    : "—"}
                </Mono>
                <p className="mt-0.5 text-[11px] text-stone-500">
                  {usage.plan.per_shipment_amount
                    ? `plus ${usage.plan.currency ?? ""} ${usage.plan.per_shipment_amount} per processed shipment`
                    : "No per-shipment price configured"}
                </p>
              </Card>

              <Card className="p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                    This cycle
                  </p>
                  {comparison ? (
                    <BadgeDelta deltaType={deltaType} isIncreasePositive size="xs">
                      {deltaCopy}
                    </BadgeDelta>
                  ) : null}
                </div>
                <Mono className="mt-1 block text-[20px] font-semibold text-stone-900">
                  {usage.cycle.processed_shipments}
                </Mono>
                <p className="mt-0.5 font-mono text-[11px] tabular-nums text-stone-500">
                  {formatShortDate(usage.cycle.start)} → {formatShortDate(usage.cycle.end)}
                  {comparison
                    ? ` · prev ${comparison.previous_cycle.processed_shipments}`
                    : ""}
                </p>
              </Card>

              <Card className="p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  Cycle fee
                </p>
                <Mono className="mt-1 block text-[20px] font-semibold text-stone-900">
                  {usage.fee.total ? `${usage.fee.currency ?? ""} ${usage.fee.total}` : "—"}
                </Mono>
                <p className="mt-0.5 text-[11px] text-stone-500">{usage.fee.message}</p>
              </Card>
            </div>

            {!usage.fee.configured ? (
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
                <FileWarning aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-700" />
                <div>
                  <p className="text-[12px] font-semibold text-amber-900">
                    No plan pricing is stored for this workspace
                  </p>
                  <p className="mt-0.5 text-[11px] text-amber-800">
                    Nothing is invented: the register below is complete, and only the money is
                    withheld until pricing is configured.
                  </p>
                </div>
              </div>
            ) : null}

            <Card className="p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                    Shipment count over the billing cycle
                  </h2>
                  <p className="mt-0.5 text-[11px] text-stone-500">
                    Cumulative packets processed, counted from this cycle&apos;s register.
                  </p>
                </div>
                <Mono className="text-[11px] text-stone-500">
                  {usage.cycle.processed_shipments} total
                </Mono>
              </div>
              <div className="mt-2">
                <AreaChart
                  categories={["Processed shipments"]}
                  className="h-52"
                  color="indigo"
                  data={series}
                  index="day"
                  showAnimation={false}
                  showGridLines
                  showLegend={false}
                  yAxisWidth={28}
                />
              </div>
            </Card>

            <Card className="overflow-hidden">
              <header className="flex items-center justify-between gap-2 border-b border-stone-200 px-3 py-2">
                <h2 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  Processed shipments this cycle
                </h2>
                <span className="font-mono text-[10px] tabular-nums text-stone-500">
                  {usage.shipments.length} record{usage.shipments.length === 1 ? "" : "s"}
                </span>
              </header>
              {usage.shipments.length === 0 ? (
                <div className="p-3">
                  <EmptyState
                    description="Nothing has been processed in this cycle yet. Filed packets appear here the moment they are audited."
                    title="No shipments this cycle"
                  />
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Reference</TableHead>
                      <TableHead>Importer</TableHead>
                      <TableHead>Processed</TableHead>
                      <TableHead className="text-right">Docs</TableHead>
                      <TableHead>Compliance</TableHead>
                      <TableHead>Billing</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {usage.shipments.map((row) => (
                      <TableRow key={row.id}>
                        <TableCell>
                          <Link
                            className="font-mono text-[11px] tabular-nums text-indigo-700 hover:underline"
                            to={`/shipments/${row.id}/verify`}
                          >
                            {row.reference}
                          </Link>
                        </TableCell>
                        <TableCell className="text-[12px] text-stone-800">
                          {row.importer_name}
                        </TableCell>
                        <TableCell>
                          <Mono className="text-[10px] text-stone-500">
                            {formatTimestamp(row.processed_at)}
                          </Mono>
                        </TableCell>
                        <TableCell className="text-right">
                          <Mono className="text-[11px]">{row.documents_audited}</Mono>
                        </TableCell>
                        <TableCell>
                          <StatusPill
                            tone={
                              row.compliance_status === "ready"
                                ? "emerald"
                                : row.compliance_status === "blocked"
                                  ? "red"
                                  : "neutral"
                            }
                          >
                            {row.compliance_status.replaceAll("_", " ")}
                          </StatusPill>
                        </TableCell>
                        <TableCell className="text-[11px] text-stone-600">
                          {BILLING_LABELS[row.billing_status] ?? row.billing_status}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </Card>

            <p className="flex items-center gap-1.5 px-1 text-[11px] text-stone-500">
              <CreditCard aria-hidden="true" className="size-3.5 text-stone-400" />
              No card is charged here: amounts are configuration, and the register is the source of
              truth for the cycle.
            </p>
          </>
        ) : null}
      </div>
    </div>
  );
}
