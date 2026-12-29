import { ArrowDownToLine, CheckCircle2, CircleSlash, Loader2, MapPin, Play } from "lucide-react";
import { useState } from "react";

import { Mono } from "../../components/data/mono";
import { StatusPill } from "../../components/data/status-pill";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Dialog, DialogContent } from "../../components/ui/dialog";
import { downloadPreflightReport } from "../../lib/api";
import type {
  PreflightFinding,
  PreflightOverallStatus,
  PreflightReport,
} from "../../lib/types";
import { documentTypeLabel, formatTimestamp } from "../../lib/utils";

/** Where a report row jumps to, when the check cited a page on the file. */
export interface PreflightTarget {
  documentType: string;
  fieldName: string;
  pageNumber: number | null;
}

interface PreflightReportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  report: PreflightReport | null;
  reference: string;
  shipmentId: number;
  running: boolean;
  error: string | null;
  onRun: () => void;
  onJump: (target: PreflightTarget) => void;
}

const VERDICT: Record<
  PreflightOverallStatus,
  { label: string; tone: "emerald" | "amber" | "red" }
> = {
  clear: { label: "Clear", tone: "emerald" },
  warned: { label: "Warned", tone: "amber" },
  blocked: { label: "Blocked", tone: "red" },
};

const CHECKS_TONE = {
  pass: "emerald",
  warn: "amber",
  fail: "red",
  skipped: "neutral",
} as const;

/** A row is jumpable only when the check cited a page on a real document. */
function targetOf(finding: PreflightFinding): PreflightTarget | null {
  if (!finding.page_number || finding.page_number < 1) return null;
  if (finding.document_type === "shipment") return null;
  if (!finding.field_name) return null;
  return {
    documentType: finding.document_type,
    fieldName: finding.field_name,
    pageNumber: finding.page_number,
  };
}

function FindingRow({
  finding,
  onJump,
}: {
  finding: PreflightFinding;
  onJump: (target: PreflightTarget) => void;
}) {
  const target = targetOf(finding);
  return (
    <li className="flex items-start gap-2 border-b border-stone-100 px-3 py-2 last:border-b-0">
      <div className="min-w-0 flex-1">
        <p className="text-[12px] leading-[1.5] text-stone-800">{finding.message}</p>
        <p className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-stone-500">
          <span>{documentTypeLabel(finding.document_type)}</span>
          <span className="text-stone-300">·</span>
          <span>{finding.field_name.replaceAll("_", " ")}</span>
          {finding.page_number ? (
            <>
              <span className="text-stone-300">·</span>
              <span>p.{finding.page_number}</span>
            </>
          ) : null}
        </p>
      </div>
      {target ? (
        <Button
          aria-label={`Open page ${finding.page_number} and highlight the field`}
          onClick={() => onJump(target)}
          size="xs"
          variant="ghost"
        >
          <MapPin aria-hidden="true" />
          Page {finding.page_number}
        </Button>
      ) : null}
    </li>
  );
}

/** The eight checks, the three verdicts, and the citation behind every row. */
export function PreflightReportDialog({
  open,
  onOpenChange,
  report,
  reference,
  shipmentId,
  running,
  error,
  onRun,
  onJump,
}: PreflightReportDialogProps) {
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  async function download() {
    setDownloading(true);
    setDownloadError(null);
    try {
      const blob = await downloadPreflightReport(shipmentId);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${reference}-preflight-report.json`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (requestError) {
      setDownloadError(
        requestError instanceof Error ? requestError.message : "Download failed.",
      );
    } finally {
      setDownloading(false);
    }
  }

  const verdict = report ? VERDICT[report.overall_status] : null;

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="w-[min(96vw,880px)]"
        description={
          report
            ? `Eight deterministic checks against ${reference}. Every row names the document and the field it was read from.`
            : `Eight deterministic checks that decide whether ${reference} can be lodged at KRA.`
        }
        title="KRA pre-flight report"
      >
        <div className="space-y-3 px-4 py-4">
          <div className="flex flex-wrap items-center gap-2">
            {report && verdict ? (
              <StatusPill tone={verdict.tone}>Pre-flight: {verdict.label}</StatusPill>
            ) : (
              <StatusPill tone="neutral">Pre-flight: not run</StatusPill>
            )}
            {report ? (
              <span className="font-mono text-[11px] text-stone-500">
                Rules {report.rules_version} · {report.created_by ?? "system"} ·{" "}
                {formatTimestamp(report.created_at)}
              </span>
            ) : null}
            <div className="ml-auto flex items-center gap-2">
              <Button
                disabled={downloading || !report}
                onClick={() => void download()}
                size="small"
                variant="outline"
              >
                {downloading ? (
                  <Loader2 aria-hidden="true" className="animate-spin" />
                ) : (
                  <ArrowDownToLine aria-hidden="true" />
                )}
                Download pre-flight report
              </Button>
              <Button disabled={running} onClick={onRun} size="small">
                {running ? (
                  <Loader2 aria-hidden="true" className="animate-spin" />
                ) : (
                  <Play aria-hidden="true" />
                )}
                {report ? "Run again" : "Run KRA pre-flight"}
              </Button>
            </div>
          </div>

          {error ? <Alert tone="error">{error}</Alert> : null}
          {downloadError ? <Alert tone="error">{downloadError}</Alert> : null}

          {!report ? (
            <p className="rounded-md border border-dashed border-stone-300 bg-stone-50 px-3 py-8 text-center text-[12px] text-stone-600">
              No pre-flight has run for this file. Run it to see the blockers, the warnings,
              and the eight checks behind the verdict.
            </p>
          ) : (
            <>
              {report.overall_status === "clear" ? (
                <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-[12px] font-medium text-emerald-900">
                  <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0" />
                  All clear — no blockers. The entry may be exported.
                </div>
              ) : null}

              {(
                [
                  {
                    key: "blockers",
                    title: "Blockers",
                    rows: report.blockers,
                    tone: "border-red-200 bg-red-50/60",
                    label: "text-red-900",
                    empty: "No blocker.",
                  },
                  {
                    key: "warnings",
                    title: "Warnings",
                    rows: report.warnings,
                    tone: "border-amber-200 bg-amber-50/60",
                    label: "text-amber-900",
                    empty: "No warning.",
                  },
                  {
                    key: "info",
                    title: "Info",
                    rows: report.info,
                    tone: "border-indigo-200 bg-indigo-50/40",
                    label: "text-indigo-900",
                    empty: "Nothing to report.",
                  },
                ] as const
              ).map((section) => (
                <div className="rounded-md border border-stone-200" key={section.key}>
                  <div
                    className={`flex items-center justify-between border-b border-stone-200 px-3 py-1.5 ${section.tone}`}
                  >
                    <p
                      className={`text-[11px] font-semibold uppercase tracking-wider ${section.label}`}
                    >
                      {section.title}
                    </p>
                    <Mono className="text-[11px] text-stone-600">
                      {section.rows.length}
                    </Mono>
                  </div>
                  {section.rows.length === 0 ? (
                    <p className="px-3 py-2 text-[12px] text-stone-500">{section.empty}</p>
                  ) : (
                    <ul>
                      {section.rows.map((finding, index) => (
                        <FindingRow
                          finding={finding}
                          key={`${finding.check}-${index}`}
                          onJump={(target) => {
                            onOpenChange(false);
                            onJump(target);
                          }}
                        />
                      ))}
                    </ul>
                  )}
                </div>
              ))}

              <div className="rounded-md border border-stone-200">
                <p className="border-b border-stone-200 bg-stone-50 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  The eight checks
                </p>
                <ul className="divide-y divide-stone-100">
                  {report.checks.map((check) => (
                    <li className="flex items-start gap-2 px-3 py-2" key={check.key}>
                      <div className="min-w-0 flex-1">
                        <p className="text-[12px] font-medium text-stone-800">{check.label}</p>
                        <p className="text-[11px] leading-[1.45] text-stone-500">
                          {check.detail}
                        </p>
                      </div>
                      <StatusPill tone={CHECKS_TONE[check.status]}>
                        {check.status === "skipped" ? (
                          <>
                            <CircleSlash aria-hidden="true" className="h-3 w-3" />
                            Skipped
                          </>
                        ) : (
                          check.status
                        )}
                      </StatusPill>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
