import { CreditCard, Download, FileWarning } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { Mono } from "../../components/data/mono";
import { ErrorState, LoadingState } from "../../components/data/states";
import { StatusPill } from "../../components/data/status-pill";
import { Button } from "../../components/ui/button";
import { getBillingUsage } from "../../lib/api";
import type { BillingUsage } from "../../lib/types";
import { formatTimestamp } from "../../lib/utils";

const BILLING_LABELS: Record<string, string> = {
  included: "Included in subscription",
  per_shipment: "Billed per shipment",
  unconfigured: "Pricing not configured",
};

/** Plan, this cycle's register, and the fee the workspace configured. */
export function BillingPage() {
  const [usage, setUsage] = useState<BillingUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
  }, [load]);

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

  return (
    <div>
      <header className="flex h-14 items-center gap-3 border-b border-stone-200 bg-white px-4">
        <div>
          <h1 className="text-[13px] font-semibold text-stone-900">Billing</h1>
          <p className="text-[11px] text-stone-500">
            {usage?.workspace ? usage.workspace.name : "Workspace"} · plan and processed-shipment
            register
          </p>
        </div>
        <div className="ml-auto">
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
      </header>

      <div className="space-y-3 p-3">
        {loading ? (
          <LoadingState label="Reading the billing register…" />
        ) : error && !usage ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : usage ? (
          <>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
              <section className="rounded-md border border-stone-200 bg-white p-3">
                <div className="flex items-center justify-between">
                  <p className="text-[10px] uppercase tracking-wider text-stone-500">Plan</p>
                  <StatusPill tone={usage.plan.configured ? "indigo" : "amber"}>
                    {usage.plan.configured ? usage.plan.label : "Not configured"}
                  </StatusPill>
                </div>
                <Mono className="mt-1 block text-[18px] font-semibold text-stone-900">
                  {usage.plan.subscription_amount
                    ? `${usage.plan.currency ?? ""} ${usage.plan.subscription_amount}`
                    : "—"}
                </Mono>
                <p className="mt-0.5 text-[11px] text-stone-500">
                  {usage.plan.per_shipment_amount
                    ? `plus ${usage.plan.currency ?? ""} ${usage.plan.per_shipment_amount} per processed shipment`
                    : "No per-shipment price configured"}
                </p>
              </section>

              <section className="rounded-md border border-stone-200 bg-white p-3">
                <p className="text-[10px] uppercase tracking-wider text-stone-500">
                  This cycle
                </p>
                <Mono className="mt-1 block text-[18px] font-semibold text-stone-900">
                  {usage.cycle.processed_shipments}
                </Mono>
                <p className="mt-0.5 font-mono text-[11px] text-stone-500">
                  {usage.cycle.start} → {usage.cycle.end}
                </p>
              </section>

              <section className="rounded-md border border-stone-200 bg-white p-3">
                <p className="text-[10px] uppercase tracking-wider text-stone-500">
                  Cycle fee
                </p>
                <Mono className="mt-1 block text-[18px] font-semibold text-stone-900">
                  {usage.fee.total ? `${usage.fee.currency ?? ""} ${usage.fee.total}` : "—"}
                </Mono>
                <p className="mt-0.5 text-[11px] text-stone-500">{usage.fee.message}</p>
              </section>
            </div>

            {!usage.fee.configured ? (
              <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3">
                <FileWarning aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <div>
                  <p className="text-[12px] font-semibold text-amber-900">
                    No plan pricing is stored for this workspace
                  </p>
                  <p className="mt-0.5 text-[11px] text-amber-800">
                    Arena never invents a subscription or per-shipment amount. The register below
                    is still complete; only the money is withheld until pricing is configured.
                  </p>
                </div>
              </div>
            ) : null}

            <section className="rounded-md border border-stone-200 bg-white">
              <header className="flex items-center justify-between gap-2 border-b border-stone-200 px-3 py-2">
                <h2 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  Processed shipments this cycle
                </h2>
                <span className="font-mono text-[10px] text-stone-500">
                  {usage.shipments.length} record{usage.shipments.length === 1 ? "" : "s"}
                </span>
              </header>
              {usage.shipments.length === 0 ? (
                <p className="px-3 py-6 text-center text-[12px] text-stone-500">
                  Nothing has been processed in this cycle yet.
                </p>
              ) : (
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-stone-100 text-left text-[10px] uppercase tracking-wider text-stone-500">
                      <th className="px-3 py-1.5 font-semibold">Reference</th>
                      <th className="px-3 py-1.5 font-semibold">Importer</th>
                      <th className="px-3 py-1.5 font-semibold">Processed</th>
                      <th className="px-3 py-1.5 text-right font-semibold">Docs</th>
                      <th className="px-3 py-1.5 font-semibold">Compliance</th>
                      <th className="px-3 py-1.5 font-semibold">Billing</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usage.shipments.map((row) => (
                      <tr className="border-b border-stone-50 last:border-b-0" key={row.id}>
                        <td className="px-3 py-1.5">
                          <Link
                            className="font-mono text-[11px] text-indigo-700 hover:underline"
                            to={`/shipments/${row.id}/verify`}
                          >
                            {row.reference}
                          </Link>
                        </td>
                        <td className="px-3 py-1.5 text-[12px] text-stone-700">
                          {row.importer_name}
                        </td>
                        <td className="px-3 py-1.5 font-mono text-[11px] text-stone-500">
                          {formatTimestamp(row.processed_at)}
                        </td>
                        <td className="px-3 py-1.5 text-right">
                          <Mono className="text-[11px]">{row.documents_audited}</Mono>
                        </td>
                        <td className="px-3 py-1.5">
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
                        </td>
                        <td className="px-3 py-1.5 text-[11px] text-stone-600">
                          {BILLING_LABELS[row.billing_status] ?? row.billing_status}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>

            <p className="flex items-center gap-1.5 text-[11px] text-stone-500">
              <CreditCard aria-hidden="true" className="h-3.5 w-3.5 text-stone-400" />
              No card is charged here: amounts are configuration, and the register is the source
              of truth for the cycle.
            </p>
          </>
        ) : null}
      </div>
    </div>
  );
}
