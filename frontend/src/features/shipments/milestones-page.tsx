import { ProgressBar } from "@tremor/react";
import { Check, ChevronRight, CircleAlert, Clock, Loader2, UploadCloud } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useOutletContext } from "react-router-dom";

import { Mono } from "../../components/data/mono";
import { ErrorState, LoadingState } from "../../components/data/states";
import { StatusPill } from "../../components/data/status-pill";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { DateField } from "../../components/ui/date-field";
import { Label } from "../../components/ui/label";
import { NumberInput } from "../../components/ui/number-input";
import {
  advanceStage,
  getDemurrageSettings,
  getMilestones,
  updateDemurrageSettings,
} from "../../lib/api";
import type {
  DemurragePayload,
  DocumentType,
  MilestonePayload,
  ShipmentDocument,
} from "../../lib/types";
import { documentTypeLabel, formatTimestamp } from "../../lib/utils";
import type { ShipmentFileContext } from "./shipment-file-shell";

function demurrageTone(status: DemurragePayload["status"]) {
  if (status === "overdue") return "red" as const;
  if (status === "tight" || status === "awaiting_ata") return "amber" as const;
  return "emerald" as const;
}

function DemurrageCard({
  shipmentId,
  onChanged,
}: {
  shipmentId: number;
  onChanged: () => void;
}) {
  const [data, setData] = useState<DemurragePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [ataDate, setAtaDate] = useState("");
  const [freeDays, setFreeDays] = useState("");
  const [rate, setRate] = useState("");

  const load = useCallback(
    (signal?: AbortSignal) =>
      getDemurrageSettings(shipmentId, signal)
        .then((response) => {
          setData(response);
          setAtaDate(response.ata_date ?? "");
          setFreeDays(response.free_days_allowed?.toString() ?? "");
          setRate(response.daily_demurrage_rate ?? "");
          setError(null);
        })
        .catch((requestError: unknown) => {
          if (signal?.aborted) return;
          setError(
            requestError instanceof Error
              ? requestError.message
              : "Could not read the demurrage settings.",
          );
        })
        .finally(() => {
          if (!signal?.aborted) setLoading(false);
        }),
    [shipmentId],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const parsedFreeDays = freeDays.trim() === "" ? null : Number(freeDays);
      const response = await updateDemurrageSettings(shipmentId, {
        ata_date: ataDate.trim() || null,
        free_days_allowed:
          parsedFreeDays === null || Number.isNaN(parsedFreeDays) ? null : parsedFreeDays,
        daily_demurrage_rate: rate.trim() || null,
      });
      setData(response);
      onChanged();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Could not save the demurrage settings.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="overflow-hidden">
      <header className="flex items-center justify-between gap-2 border-b border-stone-200 px-4 py-2.5">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
          Demurrage clock
        </h2>
        {data ? <StatusPill tone={demurrageTone(data.status)}>{data.status.replaceAll("_", " ")}</StatusPill> : null}
      </header>

      {loading ? (
        <LoadingState label="Reading the free-time clock…" />
      ) : error && !data ? (
        <div className="p-3">
          <ErrorState message={error} onRetry={() => void load()} />
        </div>
      ) : data ? (
        <div className="space-y-3 p-4">
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-md border border-stone-200 bg-stone-50 p-2">
              <p className="text-[10px] uppercase tracking-wider text-stone-500">
                Free days remaining
              </p>
              <Mono className="mt-0.5 block text-[20px] font-semibold text-stone-900">
                {data.free_days_remaining === null ? "—" : data.free_days_remaining}
              </Mono>
              <p className="text-[10px] text-stone-500">
                {data.free_days_allowed === null
                  ? "Free time not set"
                  : `${data.free_days_allowed} free days from ATA`}
              </p>
              {data.free_days_allowed && data.free_days_remaining !== null ? (
                <div className="mt-1.5">
                  <ProgressBar
                    color={
                      data.status === "overdue"
                        ? "red"
                        : data.status === "tight"
                          ? "amber"
                          : "emerald"
                    }
                    showAnimation={false}
                    value={Math.max(
                      0,
                      Math.min(
                        100,
                        Math.round((data.free_days_remaining / data.free_days_allowed) * 100),
                      ),
                    )}
                  />
                  <p className="mt-0.5 font-mono text-[10px] tabular-nums text-stone-500">
                    {Math.max(0, data.free_days_remaining)} / {data.free_days_allowed} days left
                  </p>
                </div>
              ) : null}
            </div>
            <div className="rounded-md border border-stone-200 bg-stone-50 p-2">
              <p className="text-[10px] uppercase tracking-wider text-stone-500">Days overdue</p>
              <Mono className="mt-0.5 block text-[20px] font-semibold text-stone-900">
                {data.days_overdue}
              </Mono>
              <p className="text-[10px] text-stone-500">
                {data.monetary_demurrage
                  ? `${data.monetary_demurrage.currency} ${data.monetary_demurrage.amount} at ${data.monetary_demurrage.daily_rate}/day`
                  : "No daily rate configured"}
              </p>
            </div>
          </div>

          <p className="text-[12px] text-stone-600">{data.notice}</p>

          {data.status === "tight" || data.status === "overdue" ? (
            <Alert tone="warning" title="Escalate clearance now">
              Free time is running out. Lodge the entry and pay duties before the clock reaches
              zero; the register records the date the container stopped being free.
            </Alert>
          ) : null}

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor="ata-date">ATA (actual time of arrival)</Label>
              <DateField
                ariaLabel="ATA (actual time of arrival)"
                id="ata-date"
                onChange={setAtaDate}
                placeholder="Select ATA"
                value={ataDate}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="free-days">Free days allowed</Label>
              <NumberInput
                decimals={0}
                id="free-days"
                max={60}
                min={0}
                onValueChange={setFreeDays}
                placeholder="4"
                value={freeDays}
              />
            </div>
            <div className="col-span-2 space-y-1">
              <Label htmlFor="daily-rate">Daily demurrage rate (optional)</Label>
              <NumberInput
                decimals={2}
                id="daily-rate"
                onValueChange={setRate}
                placeholder="Leave blank: the fee is never estimated"
                value={rate}
              />
              <p className="text-[10px] text-stone-500">
                Money appears only when the shipping line's contracted rate is entered. Without
                it this panel shows the clock, not a fee.
              </p>
            </div>
          </div>

          {error ? <Alert tone="error">{error}</Alert> : null}

          <Button disabled={saving} onClick={() => void save()} size="small">
            {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
            Save demurrage settings
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

export function MilestonesPage() {
  const { shipment, status, refresh, openUpload } = useOutletContext<ShipmentFileContext>();
  const [milestones, setMilestones] = useState<MilestonePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [advancing, setAdvancing] = useState(false);
  const [blockers, setBlockers] = useState<{ code: string; message: string }[]>([]);

  const load = useCallback(
    (signal?: AbortSignal) =>
      getMilestones(shipment.id, signal)
        .then((response) => {
          setMilestones(response);
          setBlockers(response.blockers);
          setError(null);
        })
        .catch((requestError: unknown) => {
          if (signal?.aborted) return;
          setError(
            requestError instanceof Error
              ? requestError.message
              : "Could not read the clearance milestones.",
          );
        })
        .finally(() => {
          if (!signal?.aborted) setLoading(false);
        }),
    [shipment.id],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function advance() {
    setAdvancing(true);
    setError(null);
    setBlockers([]);
    try {
      const response = await advanceStage(shipment.id);
      setMilestones(response);
      setBlockers(response.blockers);
      refresh();
    } catch {
      // A gated advance answers 409 with the blocker list; re-read to show it.
      await load();
      setError(null);
    } finally {
      setAdvancing(false);
    }
  }

  const checklist = status?.missing_document_checklist ?? [];
  const filedByType = new Map<string, ShipmentDocument>();
  for (const document of shipment.documents) {
    if (!filedByType.has(document.document_type)) {
      filedByType.set(document.document_type, document);
    }
  }

  return (
    <div className="grid grid-cols-1 gap-3 p-3 xl:grid-cols-[minmax(0,1fr)_23rem]">
      <div className="space-y-3">
        <Card className="overflow-hidden">
          <header className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-4 py-2.5">
            <div>
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                Clearance milestones
              </h2>
              <p className="mt-0.5 text-[11px] text-stone-500">
                Six stages, one record per stage. Only the audit gate advances the chain by
                itself.
              </p>
            </div>
            <Button
              disabled={advancing || !milestones?.next_stage}
              onClick={() => void advance()}
              size="small"
            >
              {advancing ? (
                <Loader2 aria-hidden="true" className="animate-spin" />
              ) : (
                <ChevronRight aria-hidden="true" />
              )}
              {milestones?.is_final ? "Gate-out recorded" : "Advance stage"}
            </Button>
          </header>

          {loading ? (
            <LoadingState label="Loading the milestone chain…" />
          ) : error && !milestones ? (
            <div className="p-3">
              <ErrorState message={error} onRetry={() => void load()} />
            </div>
          ) : milestones ? (
            <div className="p-4">
              <ol className="grid grid-cols-1 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                {milestones.stages.map((stage, index) => (
                  <li
                    className={[
                      "rounded-md border p-2",
                      stage.status === "current"
                        ? "border-indigo-300 bg-indigo-50"
                        : stage.status === "completed"
                          ? "border-emerald-200 bg-emerald-50/60"
                          : "border-stone-200 bg-white",
                    ].join(" ")}
                    key={stage.stage}
                  >
                    <div className="flex items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className={[
                          "flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-semibold",
                          stage.status === "completed"
                            ? "bg-emerald-600 text-white"
                            : stage.status === "current"
                              ? "bg-indigo-600 text-white"
                              : "bg-stone-200 text-stone-600",
                        ].join(" ")}
                      >
                        {stage.status === "completed" ? (
                          <Check className="h-3 w-3" />
                        ) : (
                          index + 1
                        )}
                      </span>
                      <span className="text-[11px] font-semibold text-stone-800">
                        {stage.label}
                      </span>
                    </div>
                    <p className="mt-1 truncate font-mono text-[10px] text-stone-500">
                      {stage.occurred_at ? formatTimestamp(stage.occurred_at) : "Not reached"}
                    </p>
                    <p className="truncate text-[10px] text-stone-500">
                      {stage.actor ?? (stage.status === "current" ? "In progress" : "—")}
                    </p>
                  </li>
                ))}
              </ol>

              <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-stone-600">
                <Clock aria-hidden="true" className="h-3.5 w-3.5 text-stone-400" />
                <span>
                  <Mono className="text-[11px]">{milestones.days_in_stage}</Mono> day
                  {milestones.days_in_stage === 1 ? "" : "s"} in{" "}
                  {milestones.current_stage.replaceAll("_", " ")}
                </span>
                {milestones.check ? (
                  <StatusPill tone={milestones.check.passed ? "emerald" : "red"}>
                    Audit {milestones.check.passed ? "passed" : "blocked"} ·{" "}
                    {milestones.check.rules_version}
                  </StatusPill>
                ) : (
                  <StatusPill tone="amber">Never audited</StatusPill>
                )}
              </div>

              {blockers.length ? (
                <div className="mt-2 space-y-1">
                  {blockers.map((blocker) => (
                    <Alert key={blocker.code} tone="warning">
                      <span className="flex items-start gap-1.5">
                        <CircleAlert aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        {blocker.message}
                      </span>
                    </Alert>
                  ))}
                </div>
              ) : null}

              {milestones.history.length ? (
                <div className="mt-3 border-t border-stone-100 pt-2">
                  <p className="text-[10px] uppercase tracking-wider text-stone-500">History</p>
                  <ul className="mt-1 space-y-1">
                    {milestones.history.map((row) => (
                      <li className="flex flex-wrap items-baseline gap-1.5 text-[11px]" key={`${row.stage}-${row.occurred_at}`}>
                        <Mono className="text-stone-500">{formatTimestamp(row.occurred_at)}</Mono>
                        <span className="font-medium text-stone-800">{row.label}</span>
                        <span className="text-stone-500">{row.actor ?? "system"}</span>
                        {row.note ? (
                          <span className="text-stone-500">· {row.note}</span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}
        </Card>

        <Card className="overflow-hidden">
          <header className="border-b border-stone-200 px-4 py-2.5">
            <h2 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
              Document checklist
            </h2>
            <p className="mt-0.5 text-[11px] text-stone-500">
              The nine canonical types for this packet's transport mode. A missing type is
              repaired by filing the document — never by acknowledging it.
            </p>
          </header>
          <ul className="divide-y divide-stone-100">
            {checklist.map((item) => {
              const filed = filedByType.get(item.document_type);
              return (
                <li
                  className="flex flex-wrap items-center gap-2 px-3 py-2"
                  key={item.document_type}
                >
                  <StatusPill tone={item.uploaded ? "emerald" : "amber"}>
                    {item.uploaded ? "Filed" : "Missing"}
                  </StatusPill>
                  <span className="text-[12px] font-medium text-stone-800">
                    {documentTypeLabel(item.document_type)}
                  </span>
                  {filed ? (
                    <Mono className="min-w-0 flex-1 truncate text-[10px] text-stone-500">
                      {filed.original_filename}
                    </Mono>
                  ) : (
                    <span className="flex-1 text-[11px] text-stone-500">
                      Not yet in the packet
                    </span>
                  )}
                  {item.uploaded ? (
                    <span className="font-mono text-[10px] text-stone-400">
                      {filed ? filed.file_hash.slice(0, 10) : ""}
                    </span>
                  ) : (
                    <Button
                      onClick={() => openUpload(item.document_type as DocumentType)}
                      size="small"
                      variant="outline"
                    >
                      <UploadCloud aria-hidden="true" />
                      Upload
                    </Button>
                  )}
                </li>
              );
            })}
            {checklist.length === 0 ? (
              <li className="px-3 py-4 text-[12px] text-stone-500">
                Run the audit to produce the checklist for this packet.
              </li>
            ) : null}
          </ul>
        </Card>
      </div>

      <DemurrageCard onChanged={refresh} shipmentId={shipment.id} />
    </div>
  );
}
