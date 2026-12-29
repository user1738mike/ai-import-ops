import { ArrowRight, ChevronRight, Download, Loader2, Play, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { Mono } from "../../components/data/mono";
import { StatusPill } from "../../components/data/status-pill";
import { Alert } from "../../components/ui/alert";
import { Button, buttonVariants } from "../../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { advanceStage, downloadExportPack, runComplianceCheck } from "../../lib/api";
import type { QueueRow } from "../../lib/types";
import { documentTypeLabel, formatShortDate } from "../../lib/utils";

const STAGE_ORDER = [
  "packet_received",
  "verified",
  "entry_lodged",
  "duties_paid",
  "customs_release",
  "gate_out",
] as const;

function nextStage(stage: string): string | null {
  const index = STAGE_ORDER.indexOf(stage as (typeof STAGE_ORDER)[number]);
  if (index < 0 || index === STAGE_ORDER.length - 1) return null;
  return STAGE_ORDER[index + 1] ?? null;
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * The row's detail, and the four things a clerk can actually do about it.
 *
 * Every action maps to an endpoint that exists; where the server refuses (an
 * export pack gated on a clean packet, a stage move with blockers) the refusal
 * is shown verbatim rather than softened into a generic failure.
 */
export function QueueRowDrawer({
  row,
  onChanged,
}: {
  row: QueueRow;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<"audit" | "csv" | "stage" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const target = nextStage(row.clearance_stage);

  async function run(action: "audit" | "csv" | "stage", work: () => Promise<string>) {
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      setNotice(await work());
      onChanged();
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "The action did not complete.",
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <Mono className="block truncate text-[13px] font-semibold text-stone-900">
            {row.reference}
          </Mono>
          <p className="mt-0.5 truncate text-[12px] text-stone-600">{row.importer_name}</p>
          <p className="mt-0.5 font-mono text-[10px] uppercase tracking-wide text-stone-500">
            {row.clearance_stage_label}
            {row.bill_or_awb_number ? ` · ${row.bill_or_awb_number}` : ""}
          </p>
        </div>
        <StatusPill tone={urgencyTone(row.urgency)}>{row.urgency_label}</StatusPill>
      </div>

      {error ? (
        <Alert title="Action refused" tone="error">
          {error}
        </Alert>
      ) : null}
      {notice ? (
        <p className="text-[11px] font-medium text-emerald-700" role="status">
          {notice}
        </p>
      ) : null}

      <section className="space-y-1">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
          Why it is here
        </h3>
        <ul className="space-y-1">
          {row.reasons.map((reason) => (
            <li className="flex items-start gap-1.5 text-[12px] text-stone-700" key={reason}>
              <ChevronRight aria-hidden="true" className="mt-0.5 size-3 shrink-0 text-stone-400" />
              {reason}
            </li>
          ))}
        </ul>
      </section>

      <section className="grid grid-cols-2 gap-2">
        <div className="rounded-md border border-stone-200 bg-stone-50 p-2">
          <p className="text-[10px] uppercase tracking-wider text-stone-500">Free time</p>
          <Mono
            className={[
              "mt-0.5 block text-[13px] font-semibold",
              row.days_overdue > 0
                ? "text-red-700"
                : row.free_days_remaining !== null && row.free_days_remaining <= 2
                  ? "text-amber-700"
                  : "text-stone-900",
            ].join(" ")}
          >
            {row.free_days_remaining === null
              ? "Awaiting ATA"
              : row.days_overdue > 0
                ? `${row.days_overdue}d over`
                : `${row.free_days_remaining}d left`}
          </Mono>
          <p className="mt-0.5 font-mono text-[10px] tabular-nums text-stone-500">
            ATA {formatShortDate(row.ata_date)} · {row.free_days_allowed ?? "—"} allowed
          </p>
        </div>
        <div className="rounded-md border border-stone-200 bg-stone-50 p-2">
          <p className="text-[10px] uppercase tracking-wider text-stone-500">Demurrage accrued</p>
          <Mono
            className={[
              "mt-0.5 block text-[13px] font-semibold",
              row.demurrage_amount ? "text-red-700" : "text-stone-900",
            ].join(" ")}
          >
            {row.demurrage_amount && row.demurrage_currency
              ? `${row.demurrage_currency} ${row.demurrage_amount}`
              : "—"}
          </Mono>
          <p className="mt-0.5 text-[10px] text-stone-500">
            {row.days_overdue > 0 && !row.demurrage_amount
              ? "No daily rate on file — exposure not priced"
              : row.daily_demurrage_rate
                ? `${row.daily_demurrage_rate} ${row.demurrage_currency ?? ""}/day`
                : "Not overdue"}
          </p>
        </div>
      </section>

      <section className="space-y-1">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
          Paperwork
        </h3>
        <dl className="space-y-1 text-[11px]">
          <div className="flex items-baseline justify-between gap-2">
            <dt className="text-stone-500">Audit</dt>
            <dd className="font-mono text-stone-800">
              {row.has_check ? "Run" : "Never run"}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <dt className="text-stone-500">Unresolved findings</dt>
            <dd className="font-mono tabular-nums text-stone-800">{row.unresolved_findings}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <dt className="text-stone-500">Mismatches</dt>
            <dd className="font-mono tabular-nums text-stone-800">{row.unresolved_mismatches}</dd>
          </div>
        </dl>
        {row.missing_document_types.length ? (
          <p className="flex flex-wrap gap-1">
            {row.missing_document_types.map((documentType) => (
              <StatusPill key={documentType} tone="red">
                {documentTypeLabel(documentType)}
              </StatusPill>
            ))}
          </p>
        ) : (
          <p className="text-[11px] text-emerald-700">Mandatory packet complete.</p>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-1.5 border-t border-stone-100 pt-2">
        <Link
          className={buttonVariants({ size: "small" })}
          to={`/shipments/${row.shipment_id}/verify`}
        >
          Open shipment file
          <ArrowRight aria-hidden="true" />
        </Link>
        <Button
          disabled={busy !== null}
          onClick={() =>
            void run("audit", async () => {
              await runComplianceCheck(row.shipment_id);
              return "Audit run — the row has been re-scored.";
            })
          }
          size="small"
          variant="outline"
        >
          {busy === "audit" ? (
            <Loader2 aria-hidden="true" className="animate-spin" />
          ) : (
            <Play aria-hidden="true" />
          )}
          Run audit
        </Button>
        <Button
          disabled={busy !== null}
          onClick={() =>
            void run("csv", async () => {
              const blob = await downloadExportPack(row.shipment_id, "customs_entry_csv");
              saveBlob(blob, `${row.reference}-customs-entry.csv`);
              return "Customs entry CSV downloaded.";
            })
          }
          size="small"
          variant="outline"
        >
          {busy === "csv" ? (
            <Loader2 aria-hidden="true" className="animate-spin" />
          ) : (
            <Download aria-hidden="true" />
          )}
          Entry CSV
        </Button>
        {target ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button disabled={busy !== null} size="small" variant="outline">
                {busy === "stage" ? (
                  <Loader2 aria-hidden="true" className="animate-spin" />
                ) : (
                  <TriangleAlert aria-hidden="true" />
                )}
                Advance stage
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuLabel>Move to {target.replaceAll("_", " ")}</DropdownMenuLabel>
              <DropdownMenuItem
                onSelect={() =>
                  void run("stage", async () => {
                    await advanceStage(row.shipment_id, { target_stage: target });
                    return `Advanced to ${target.replaceAll("_", " ")}.`;
                  })
                }
              >
                Confirm the move
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    </div>
  );
}

export function urgencyTone(urgency: QueueRow["urgency"]): "red" | "amber" | "emerald" | "neutral" {
  if (urgency === "overdue") return "red";
  if (urgency === "demurrage" || urgency === "blocked") return "amber";
  if (urgency === "ready") return "emerald";
  return "neutral";
}
