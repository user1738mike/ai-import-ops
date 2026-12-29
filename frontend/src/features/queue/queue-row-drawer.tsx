import { ArrowLeftRight, Check, Loader2, PencilLine, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { Mono } from "../../components/data/mono";
import { StatusPill } from "../../components/data/status-pill";
import { Alert } from "../../components/ui/alert";
import { Button, buttonVariants } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Sheet } from "../../components/ui/sheet";
import {
  bulkAcceptQueue,
  getShipment,
  resolveDiscrepancy,
  reviewField,
} from "../../lib/api";
import type { BulkAcceptResult, ExceptionRow, Shipment } from "../../lib/types";
import { documentTypeLabel } from "../../lib/utils";

export type DrawerIntent = "view" | "edit" | "override";

interface QueueRowDrawerProps {
  row: ExceptionRow | null;
  intent: DrawerIntent;
  onClose: () => void;
  onResolved: () => void;
}

function confidenceValue(row: ExceptionRow): number {
  return row.recommendation_confidence === null ? 0 : Number(row.recommendation_confidence);
}

function confidenceTone(value: number): "emerald" | "amber" {
  return value > 0.8 ? "emerald" : "amber";
}

/**
 * The inline resolve drawer: the same evidence the workbench shows, sized for one
 * exception.
 *
 * Everything here is one of the three decisions the API actually accepts —
 * accept a source, override with a reason, or correct the value on the source
 * document — so nothing in the drawer is decorative. A row that cannot be
 * resolved (missing paperwork, an unreadable file, an audit that has not run)
 * says which file-level action repairs it instead of offering buttons that
 * would fail.
 */
export function QueueRowDrawer({ row, intent, onClose, onResolved }: QueueRowDrawerProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<BulkAcceptResult | null>(null);
  const [reason, setReason] = useState("");
  const [editOpen, setEditOpen] = useState(false);
  const [editDocument, setEditDocument] = useState("");
  const [editValue, setEditValue] = useState("");
  const [shipment, setShipment] = useState<Shipment | null>(null);
  const reasonRef = useRef<HTMLTextAreaElement | null>(null);
  const editRef = useRef<HTMLInputElement | null>(null);

  const isDiscrepancy = row?.exception_type === "discrepancy";

  // The evidence names document *types*; correcting a value needs the document
  // ids, so the file is fetched only when the drawer is opened on a conflict.
  useEffect(() => {
    setBusy(null);
    setError(null);
    setOutcome(null);
    setReason("");
    setEditOpen(intent === "edit");
    setEditDocument("");
    setEditValue("");
    setShipment(null);
    if (!row || !isDiscrepancy) return;
    const controller = new AbortController();
    getShipment(row.shipment_id, controller.signal)
      .then((loaded) => {
        setShipment(loaded);
        const first = row.documents[0] ?? "";
        setEditDocument(first);
        const values = row.values;
        setEditValue(values[first] ?? "");
      })
      .catch(() => {
        if (!controller.signal.aborted) setShipment(null);
      });
    return () => controller.abort();
  }, [intent, isDiscrepancy, row]);

  // E and O are open-the-right-control keys: they put the caret where the action
  // is instead of asking the clerk to hunt for the field.
  useEffect(() => {
    if (!row) return;
    if (intent === "override") reasonRef.current?.focus();
    if (intent === "edit") editRef.current?.focus();
  }, [intent, row]);

  const acceptRecommendation = useCallback(async () => {
    if (!row) return;
    setBusy("recommendation");
    setError(null);
    setOutcome(null);
    try {
      const response = await bulkAcceptQueue([row.exception_key]);
      const result = response.results[0] ?? null;
      setOutcome(result);
      if (result?.status === "accepted") onResolved();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "The recommendation was not applied.",
      );
    } finally {
      setBusy(null);
    }
  }, [onResolved, row]);

  const acceptSource = useCallback(
    async (action: "accept_source_a" | "accept_source_b") => {
      if (!row) return;
      setBusy(action);
      setError(null);
      try {
        await resolveDiscrepancy(row.shipment_id, row.exception_key, {
          resolution_action: action,
        });
        onResolved();
        onClose();
      } catch (requestError) {
        setError(
          requestError instanceof Error ? requestError.message : "The source was not accepted.",
        );
      } finally {
        setBusy(null);
      }
    },
    [onClose, onResolved, row],
  );

  const override = useCallback(async () => {
    if (!row) return;
    const trimmed = reason.trim();
    if (!trimmed) {
      setError("An override needs a reason: the next clerk has to know why.");
      reasonRef.current?.focus();
      return;
    }
    setBusy("override");
    setError(null);
    try {
      await resolveDiscrepancy(row.shipment_id, row.exception_key, {
        resolution_action: "override",
        reason: trimmed,
      });
      onResolved();
      onClose();
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "The override was not recorded.",
      );
    } finally {
      setBusy(null);
    }
  }, [onClose, onResolved, reason, row]);

  const correctValue = useCallback(async () => {
    if (!row || !shipment) return;
    const document = shipment.documents.find(
      (candidate) => candidate.document_type === editDocument,
    );
    if (!document) {
      setError("That document is not on the file any more. Reload the queue.");
      return;
    }
    if (!editValue.trim()) {
      setError("A corrected value cannot be empty.");
      editRef.current?.focus();
      return;
    }
    setBusy("correct");
    setError(null);
    try {
      await reviewField(document.id, row.field_name ?? "", "correct", {
        verified_value: editValue.trim(),
        reason: "Corrected from the exception queue",
      });
      onResolved();
      onClose();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "The value was not corrected.",
      );
    } finally {
      setBusy(null);
    }
  }, [editDocument, editValue, onClose, onResolved, row, shipment]);

  if (!row) return null;

  const confidence = confidenceValue(row);
  const recommendation = row.recommended_action;
  const repair = row.exception_type === "missing_document"
    ? {
        title: "Upload the missing document",
        body: "A missing document is repaired by filing it, not by accepting a value.",
      }
    : row.exception_type === "unextractable_document"
      ? {
          title: "Replace the unreadable file",
          body: "The extractor could not read this file, so there is nothing to compare.",
        }
      : {
          title: "Run the audit",
          body: "Nothing has been compared yet. Running the audit turns this into findings.",
        };

  return (
    <Sheet
      description={`${row.shipment_ref} · ${row.importer}`}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
      title={row.exception_label}
      width="wide"
      footer={
        <>
          <Link
            className={buttonVariants({ size: "small", variant: "ghost" })}
            to={`/shipments/${row.shipment_id}/verify`}
          >
            Open the file
          </Link>
          <Button onClick={onClose} size="small" variant="outline">
            Close
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {error ? (
          <Alert title="That did not work" tone="error">
            {error}
          </Alert>
        ) : null}
        {outcome ? (
          <Alert
            title={outcome.status === "accepted" ? "Recommendation applied" : "Nothing applied"}
            tone={outcome.status === "accepted" ? "success" : "warning"}
          >
            {outcome.message}
          </Alert>
        ) : null}

        <div className="rounded-md border border-stone-200 bg-stone-50 p-3">
          <p className="text-[13px] leading-[1.5] text-stone-800">{row.detail}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-stone-500">
            {row.field_name ? <Mono>{row.field_name}</Mono> : null}
            <span aria-hidden="true">·</span>
            <span>
              {row.money_at_risk
                ? `${row.money_at_risk_currency} ${row.money_at_risk} at risk`
                : row.money_at_risk_unpriced
                  ? "Exposure not priced"
                  : "No money at risk"}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {row.days_overdue > 0
                ? `${row.days_overdue} day(s) overdue`
                : `${row.free_days_remaining ?? "—"} free day(s) left`}
            </span>
            {row.customer_tier ? (
              <StatusPill tone="indigo">Tier {row.customer_tier}</StatusPill>
            ) : null}
          </div>
        </div>

        {isDiscrepancy && row.documents.length > 0 ? (
          <section aria-label="Evidence" className="rounded-md border border-stone-200">
            <h3 className="border-b border-stone-200 bg-stone-50 px-3 py-1.5 text-[11px] font-semibold tracking-wider text-stone-500 uppercase">
              Evidence
            </h3>
            <ul className="divide-y divide-stone-100">
              {row.documents.map((document, index) => (
                <li className="flex items-center gap-2 px-3 py-2" key={document}>
                  <span className="min-w-0 flex-1 truncate text-[12px] text-stone-700">
                    {documentTypeLabel(document)}
                  </span>
                  <Mono className="text-stone-900">{row.values[document] ?? "—"}</Mono>
                  {row.resolvable ? (
                    <Button
                      aria-label={`Accept the value from ${documentTypeLabel(document)}`}
                      disabled={busy !== null}
                      onClick={() =>
                        acceptSource(index === 0 ? "accept_source_a" : "accept_source_b")
                      }
                      size="xs"
                      variant="ghost"
                    >
                      <Check aria-hidden="true" />
                      Accept
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {recommendation ? (
          <section
            aria-label="Recommendation"
            className="rounded-md border border-indigo-200 bg-indigo-50/60 p-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[12px] font-semibold text-indigo-900">
                  Accept {documentTypeLabel(recommendation.document)}
                </p>
                <p className="mt-0.5 text-[11px] leading-[1.5] text-indigo-800">
                  {recommendation.reason}
                </p>
              </div>
              <StatusPill tone={confidenceTone(confidence)}>
                <Mono className="text-[11px]">{recommendation.confidence}</Mono>
              </StatusPill>
            </div>
            <div className="mt-2 flex items-center gap-2">
              <Button
                disabled={busy !== null || !row.resolvable}
                onClick={() => void acceptRecommendation()}
                size="small"
              >
                {busy === "recommendation" ? (
                  <Loader2 aria-hidden="true" className="animate-spin" />
                ) : (
                  <Check aria-hidden="true" />
                )}
                Apply recommendation
              </Button>
              {confidence <= 0.8 ? (
                <span className="text-[11px] text-amber-800">
                  Below the bulk threshold: a clerk decides this one.
                </span>
              ) : null}
            </div>
          </section>
        ) : null}

        {row.exception_type === "discrepancy" ? (
          <>
            <section aria-label="Override" className="rounded-md border border-stone-200 p-3">
              <Label htmlFor="override-reason">Override with a reason</Label>
              <textarea
                className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1.5 text-[12px] outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                id="override-reason"
                onChange={(event) => setReason(event.target.value)}
                placeholder="Why is this conflict acceptable?"
                ref={reasonRef}
                rows={2}
                value={reason}
              />
              <div className="mt-2 flex items-center gap-2">
                <Button
                  disabled={busy !== null}
                  onClick={() => void override()}
                  size="small"
                  variant="outline"
                >
                  {busy === "override" ? (
                    <Loader2 aria-hidden="true" className="animate-spin" />
                  ) : (
                    <ArrowLeftRight aria-hidden="true" />
                  )}
                  Record override
                </Button>
                <span className="font-mono text-[10px] text-stone-400">O</span>
              </div>
            </section>

            <section aria-label="Correct a source value" className="rounded-md border border-stone-200 p-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[11px] font-semibold tracking-wider text-stone-500 uppercase">
                  Correct the source value
                </h3>
                <Button
                  aria-expanded={editOpen}
                  onClick={() => setEditOpen((open) => !open)}
                  size="xs"
                  variant="ghost"
                >
                  <PencilLine aria-hidden="true" />
                  {editOpen ? "Hide" : "Edit"}
                </Button>
              </div>
              {editOpen ? (
                <div className="mt-2 space-y-2">
                  <div>
                    <Label htmlFor="edit-document">Document</Label>
                    <select
                      className="mt-1 w-full rounded-md border border-stone-300 bg-white px-2 py-1.5 text-[12px]"
                      id="edit-document"
                      onChange={(event) => {
                        setEditDocument(event.target.value);
                        setEditValue(row.values[event.target.value] ?? "");
                      }}
                      value={editDocument}
                    >
                      {row.documents.map((document) => (
                        <option key={document} value={document}>
                          {documentTypeLabel(document)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <Label htmlFor="edit-value">Corrected value</Label>
                    <Input
                      id="edit-value"
                      onChange={(event) => setEditValue(event.target.value)}
                      ref={editRef}
                      value={editValue}
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      disabled={busy !== null || !shipment}
                      onClick={() => void correctValue()}
                      size="small"
                      variant="outline"
                    >
                      {busy === "correct" ? (
                        <Loader2 aria-hidden="true" className="animate-spin" />
                      ) : (
                        <Check aria-hidden="true" />
                      )}
                      Save correction
                    </Button>
                    {!shipment ? (
                      <span className="flex items-center gap-1 text-[11px] text-stone-500">
                        <Loader2 aria-hidden="true" className="size-3 animate-spin" />
                        Loading the file…
                      </span>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </section>
          </>
        ) : (
          <div className="rounded-md border border-amber-200 bg-amber-50 p-3">
            <p className="flex items-center gap-1.5 text-[12px] font-semibold text-amber-900">
              <TriangleAlert aria-hidden="true" className="size-3.5" />
              {repair.title}
            </p>
            <p className="mt-0.5 text-[11px] text-amber-800">{repair.body}</p>
            <Link
              className={`${buttonVariants({ size: "small", variant: "outline" })} mt-2`}
              to={`/shipments/${row.shipment_id}/verify`}
            >
              Repair it on the file
            </Link>
          </div>
        )}
      </div>
    </Sheet>
  );
}
