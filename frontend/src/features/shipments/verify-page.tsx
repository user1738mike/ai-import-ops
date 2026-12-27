import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Loader2,
  Maximize2,
  Plus,
  RotateCcw,
  RotateCw,
  ShieldCheck,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOutletContext } from "react-router-dom";
import { Document as PdfDocument, Page, pdfjs } from "react-pdf";

import { Mono } from "../../components/data/mono";
import { StatusPill } from "../../components/data/status-pill";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Textarea } from "../../components/ui/textarea";
import { addManualField, resolveDiscrepancy, reviewField } from "../../lib/api";
import type { Discrepancy, FieldVerification, ShipmentDocument } from "../../lib/types";
import { documentTypeLabel, formatTimestamp } from "../../lib/utils";
import type { ShipmentFileContext } from "./shipment-file-shell";
import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).toString();

type FieldFilter = "all" | "needs_review" | "unconfirmed" | "manual";

const ZOOM_STEPS = [0.75, 1, 1.25, 1.5];

function latestReview(document: ShipmentDocument, fieldName: string): FieldVerification | null {
  const reviews = (document.field_verifications ?? []).filter(
    (review) => review.field_name === fieldName,
  );
  return reviews.length ? (reviews[reviews.length - 1] ?? null) : null;
}

function verificationStatus(document: ShipmentDocument, fieldName: string): string {
  return latestReview(document, fieldName)?.status ?? document.verification_status?.[fieldName] ?? "unconfirmed";
}

function statusTone(status: string) {
  if (status === "confirmed") return "emerald" as const;
  if (status === "overridden") return "red" as const;
  if (status === "manual") return "indigo" as const;
  return "amber" as const;
}

function statusLabel(status: string) {
  if (status === "confirmed") return "Confirmed";
  if (status === "overridden") return "Overridden";
  if (status === "manual") return "Manual";
  return "Unconfirmed";
}

/** 50/50 workbench: the source PDF on the left, the audit verdict on the right. */
export function VerifyPage() {
  const { shipment, status, refresh } = useOutletContext<ShipmentFileContext>();
  const [selectedDocumentId, setSelectedDocumentId] = useState<number | null>(
    shipment.documents[0]?.id ?? null,
  );
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [pdfWidth, setPdfWidth] = useState<number | null>(null);
  const [pinned, setPinned] = useState<{ field: string; page: number } | null>(null);
  const [fieldFilter, setFieldFilter] = useState<FieldFilter>("all");
  const [selectedField, setSelectedField] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [editUnit, setEditUnit] = useState("");
  const [editReason, setEditReason] = useState("");
  const [overrideReason, setOverrideReason] = useState<Record<string, string>>({});
  const [manualOpen, setManualOpen] = useState(false);
  const [manual, setManual] = useState({
    field_name: "",
    value: "",
    unit: "",
    reason: "",
    page_number: "1",
  });
  const canvasRef = useRef<HTMLDivElement>(null);

  const selectedDocument =
    shipment.documents.find((document) => document.id === selectedDocumentId) ?? null;
  const fields = useMemo(
    () => Object.entries(selectedDocument?.latest_extraction?.fields ?? {}),
    [selectedDocument],
  );

  const filteredFields = useMemo(() => {
    if (!selectedDocument) return [];
    return fields.filter(([fieldName, field]) => {
      const verification = verificationStatus(selectedDocument, fieldName);
      if (fieldFilter === "unconfirmed") return verification === "unconfirmed";
      if (fieldFilter === "manual") return verification === "manual";
      if (fieldFilter === "needs_review") {
        return verification === "unconfirmed" || field.value === null || field.confidence < 0.6;
      }
      return true;
    });
  }, [fieldFilter, fields, selectedDocument]);

  const discrepancies = status?.discrepancies ?? [];
  const openDiscrepancies = discrepancies.filter((item) => item.unresolved);
  const resolvedDiscrepancies = discrepancies.filter((item) => !item.unresolved);

  const jumpTo = useCallback(
    (documentId: number, fieldName: string, pageNumber: number | null) => {
      setSelectedDocumentId(documentId);
      if (pageNumber && pageNumber >= 1) {
        setPage(pageNumber);
        setPinned({ field: fieldName, page: pageNumber });
      }
    },
    [],
  );

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (event.key.toLowerCase() === "j") {
        setSelectedField((current) => Math.min(filteredFields.length - 1, current + 1));
      } else if (event.key.toLowerCase() === "k") {
        setSelectedField((current) => Math.max(0, current - 1));
      } else if (event.key === "Enter" && filteredFields[selectedField]) {
        const [fieldName] = filteredFields[selectedField];
        if (selectedDocument) void confirmField(fieldName);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  async function confirmField(fieldName: string) {
    if (!selectedDocument) return;
    setBusy(`confirm:${fieldName}`);
    setError(null);
    try {
      await reviewField(selectedDocument.id, fieldName, "confirm");
      refresh();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not confirm the field.");
    } finally {
      setBusy(null);
    }
  }

  async function saveField(fieldName: string, action: "correct" | "override") {
    if (!selectedDocument) return;
    if (!editValue.trim() || !editReason.trim()) {
      setError("A corrected value and an audit reason are both required.");
      return;
    }
    setBusy(`${action}:${fieldName}`);
    setError(null);
    try {
      await reviewField(selectedDocument.id, fieldName, action, {
        verified_value: editValue.trim(),
        reason: editReason.trim(),
        ...(editUnit.trim() ? { unit: editUnit.trim().toUpperCase() } : {}),
      });
      setEditing(null);
      setEditReason("");
      refresh();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not save the field.");
    } finally {
      setBusy(null);
    }
  }

  async function submitManualField() {
    if (!selectedDocument) return;
    if (!manual.field_name.trim() || !manual.value.trim() || !manual.reason.trim()) {
      setError("Field name, value, and reason are required for a manual entry.");
      return;
    }
    setBusy("manual");
    setError(null);
    try {
      await addManualField(selectedDocument.id, {
        field_name: manual.field_name.trim(),
        verified_value: manual.value.trim(),
        unit: manual.unit.trim() || undefined,
        reason: manual.reason.trim(),
        source_page_number: Number(manual.page_number) || 1,
      });
      setManual({ field_name: "", value: "", unit: "", reason: "", page_number: "1" });
      setManualOpen(false);
      refresh();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not save the manual field.");
    } finally {
      setBusy(null);
    }
  }

  async function resolve(discrepancy: Discrepancy, action: "accept_source_a" | "accept_source_b" | "override") {
    const reason = overrideReason[discrepancy.finding_key]?.trim() ?? "";
    if (action === "override" && !reason) {
      setError("An override needs a written reason before it can be recorded.");
      return;
    }
    setBusy(`resolve:${discrepancy.finding_key}`);
    setError(null);
    try {
      await resolveDiscrepancy(shipment.id, discrepancy.finding_key, {
        resolution_action: action,
        ...(action === "override" ? { reason } : {}),
      });
      setOverrideReason((current) => ({ ...current, [discrepancy.finding_key]: "" }));
      refresh();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not record the resolution.");
    } finally {
      setBusy(null);
    }
  }

  const auditEvents = useMemo(() => {
    const events: {
      key: string;
      at: string;
      actor: string;
      action: string;
      subject: string;
      change: string;
      reason: string;
    }[] = [];
    for (const document of shipment.documents) {
      for (const review of document.field_verifications ?? []) {
        events.push({
          key: `review-${review.id}`,
          at: review.reviewed_at,
          actor: review.reviewed_by_username ?? "system",
          action: review.status,
          subject: `${documentTypeLabel(document.document_type)} · ${review.field_name.replaceAll("_", " ")}`,
          change: `${String(review.extracted_value ?? "—")} → ${String(review.verified_value ?? "—")}`,
          reason: review.reason,
        });
      }
    }
    for (const resolution of status?.discrepancies ?? []) {
      if (!resolution.resolution) continue;
      events.push({
        key: `resolution-${resolution.resolution.id}`,
        at: resolution.resolution.resolved_at,
        actor: resolution.resolution.resolved_by_username ?? "system",
        action: resolution.resolution.resolution_action,
        subject: `${resolution.field_name.replaceAll("_", " ")} · ${resolution.finding_key.slice(0, 8)}`,
        change: resolution.resolution.accepted_document
          ? `accepted ${documentTypeLabel(resolution.resolution.accepted_document)}`
          : "manual override",
        reason: resolution.resolution.reason,
      });
    }
    return events.sort((left, right) => right.at.localeCompare(left.at));
  }, [shipment.documents, status]);

  return (
    <div className="grid min-h-[calc(100vh-148px)] grid-cols-1 overflow-hidden lg:grid-cols-2">
      <section aria-label="Source document" className="flex min-h-0 flex-col border-b border-stone-200 lg:border-b-0 lg:border-r">
        <div className="flex items-center gap-1 overflow-x-auto border-b border-stone-200 bg-white px-2 py-1">
          {shipment.documents.map((document) => {
            const active = document.id === selectedDocumentId;
            const hasDiscrepancy = openDiscrepancies.some((item) =>
              item.documents.includes(document.document_type),
            );
            const unreadable = shipment.audit_status.unextractable_document_types.includes(
              document.document_type,
            );
            return (
              <Button
                className={active ? "bg-indigo-50 text-indigo-800" : ""}
                key={document.id}
                onClick={() => {
                  setSelectedDocumentId(document.id);
                  setPage(1);
                  setPinned(null);
                }}
                size="small"
                variant={active ? "subtle" : "ghost"}
              >
                <span
                  aria-hidden="true"
                  className={[
                    "h-1.5 w-1.5 rounded-full",
                    unreadable ? "bg-amber-500" : hasDiscrepancy ? "bg-red-500" : "bg-emerald-500",
                  ].join(" ")}
                />
                {documentTypeLabel(document.document_type)}
              </Button>
            );
          })}
          {shipment.documents.length === 0 ? (
            <span className="px-2 py-1 text-[12px] text-stone-500">No documents filed</span>
          ) : null}
        </div>

        {selectedDocument ? (
          <>
            <div className="flex flex-wrap items-center gap-1 border-b border-stone-200 bg-white px-2 py-1.5">
              <Button
                aria-label="Previous page"
                disabled={page <= 1}
                onClick={() => setPage((value) => Math.max(1, value - 1))}
                size="icon"
                variant="ghost"
              >
                <ChevronLeft aria-hidden="true" />
              </Button>
              <span className="font-mono text-[11px] tabular-nums text-stone-600">
                Page {page} of {pageCount || "—"}
              </span>
              <Button
                aria-label="Next page"
                disabled={pageCount > 0 && page >= pageCount}
                onClick={() => setPage((value) => Math.min(pageCount || value + 1, value + 1))}
                size="icon"
                variant="ghost"
              >
                <ChevronRight aria-hidden="true" />
              </Button>
              <span className="mx-1 h-5 w-px bg-stone-200" />
              <Button
                aria-label="Zoom out"
                disabled={zoom <= ZOOM_STEPS[0]!}
                onClick={() => setZoom((value) => Math.max(ZOOM_STEPS[0]!, value - 0.25))}
                size="icon"
                variant="ghost"
              >
                <ZoomOut aria-hidden="true" />
              </Button>
              <span className="w-10 text-center font-mono text-[11px] tabular-nums text-stone-500">
                {Math.round(zoom * 100)}%
              </span>
              <Button
                aria-label="Zoom in"
                disabled={zoom >= ZOOM_STEPS[3]!}
                onClick={() => setZoom((value) => Math.min(ZOOM_STEPS[3]!, value + 0.25))}
                size="icon"
                variant="ghost"
              >
                <ZoomIn aria-hidden="true" />
              </Button>
              <Button
                aria-label="Fit width"
                onClick={() => {
                  const width = canvasRef.current?.clientWidth ?? 0;
                  if (width > 0) {
                    setPdfWidth(width - 32);
                    setZoom(1);
                  }
                }}
                size="icon"
                variant="ghost"
              >
                <Maximize2 aria-hidden="true" />
              </Button>
              <Button
                aria-label="Rotate 90 degrees"
                onClick={() => setRotation((value) => (value + 90) % 360)}
                size="icon"
                variant="ghost"
              >
                <RotateCw aria-hidden="true" />
              </Button>
              <Button
                aria-label="Reset rotation"
                disabled={rotation === 0}
                onClick={() => setRotation(0)}
                size="icon"
                variant="ghost"
              >
                <RotateCcw aria-hidden="true" />
              </Button>
              <a
                className="ml-auto inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700 hover:underline"
                href={`/api/documents/${selectedDocument.id}/file/`}
                rel="noreferrer"
                target="_blank"
              >
                <FileText aria-hidden="true" className="h-3.5 w-3.5" />
                Open raw file
              </a>
            </div>
            {pinned ? (
              <div className="border-b border-stone-200 bg-indigo-50/70 px-2 py-1">
                <StatusPill tone="indigo">
                  Pinned: {pinned.field.replaceAll("_", " ")} · Page {pinned.page}
                </StatusPill>
              </div>
            ) : null}
            <div
              className="flex-1 overflow-auto bg-stone-200/70 p-4"
              ref={canvasRef}
            >
              <div className="flex justify-center">
                <PdfDocument
                  file={{ url: `/api/documents/${selectedDocument.id}/file/` }}
                  loading={<p className="p-6 text-[13px] text-stone-600">Rendering source PDF…</p>}
                  onLoadError={(pdfError) => setError(pdfError.message)}
                  onLoadSuccess={({ numPages }) => {
                    setPageCount(numPages);
                    setPage((value) => Math.min(value, numPages));
                  }}
                  options={{ withCredentials: true }}
                >
                  <Page
                    pageNumber={page}
                    rotate={rotation}
                    scale={pdfWidth ? undefined : zoom}
                    width={pdfWidth ?? undefined}
                  />
                </PdfDocument>
              </div>
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-[13px] text-stone-500">
            <FileText aria-hidden="true" className="h-6 w-6 text-stone-400" />
            <p>No source PDF has been filed for this packet.</p>
          </div>
        )}
      </section>

      <section aria-label="Audit verdict" className="min-h-0 overflow-y-auto bg-stone-50">
        <div className="space-y-3 p-3">
          {error ? (
            <Alert tone="error" title="Action failed">
              {error}
            </Alert>
          ) : null}

          {openDiscrepancies.length === 0 ? (
            <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2.5">
              <p className="flex items-center gap-1.5 text-[13px] font-semibold text-emerald-900">
                <ShieldCheck aria-hidden="true" className="h-4 w-4" />
                No unresolved cross-document conflict
              </p>
              <p className="mt-0.5 text-[11px] text-emerald-800">
                {status?.check_run
                  ? `Every field agrees across the packet under ${status.check_run.rules_version}.`
                  : "Run the audit to compare the packet field by field."}
              </p>
            </div>
          ) : (
            openDiscrepancies.map((discrepancy) => (
              <article
                className="rounded-md border border-red-200 bg-white p-3 shadow-[0_1px_2px_rgba(28,25,23,0.04)]"
                key={discrepancy.finding_key}
              >
                <div className="flex items-center justify-between gap-2">
                  <StatusPill tone="red">
                    {discrepancy.code.replaceAll("_", " ").toUpperCase()} ·{" "}
                    {discrepancy.field_name.replaceAll("_", " ").toUpperCase()}
                  </StatusPill>
                  <span className="font-mono text-[10px] text-stone-400">
                    {discrepancy.finding_key.slice(0, 8)}
                  </span>
                </div>
                <p className="mt-1.5 text-[12px] text-stone-700">{discrepancy.message}</p>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {discrepancy.documents.map((documentType) => (
                    <StatusPill key={documentType} tone="neutral">
                      {documentTypeLabel(documentType)}
                    </StatusPill>
                  ))}
                </div>
                <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {Object.entries(discrepancy.values).map(([documentType, value]) => (
                    <Button
                      className="h-auto flex-col items-start gap-0.5 border border-red-200 bg-red-50 px-2 py-1.5 text-left hover:bg-red-100"
                      key={documentType}
                      onClick={() => {
                        const document = shipment.documents.find(
                          (item) => item.document_type === documentType,
                        );
                        if (!document) return;
                        const field = document.latest_extraction?.fields[discrepancy.field_name];
                        jumpTo(document.id, discrepancy.field_name, field?.page_number ?? null);
                      }}
                      variant="ghost"
                    >
                      <span className="text-[10px] text-stone-500">
                        {documentTypeLabel(documentType)}
                      </span>
                      <Mono className="w-full truncate text-[11px] text-red-800">
                        {String(value ?? "—")}
                      </Mono>
                    </Button>
                  ))}
                </div>
                {discrepancy.resolvable ? (
                  <div className="mt-2 space-y-1.5">
                    <div className="flex flex-wrap gap-1.5">
                      <Button
                        disabled={busy !== null}
                        onClick={() => void resolve(discrepancy, "accept_source_a")}
                        size="small"
                        variant="outline"
                      >
                        <ArrowLeftRight aria-hidden="true" className="h-3 w-3" />
                        Accept {documentTypeLabel(discrepancy.documents[0] ?? "")}
                      </Button>
                      {discrepancy.documents[1] ? (
                        <Button
                          disabled={busy !== null}
                          onClick={() => void resolve(discrepancy, "accept_source_b")}
                          size="small"
                          variant="outline"
                        >
                          Accept {documentTypeLabel(discrepancy.documents[1])}
                        </Button>
                      ) : null}
                    </div>
                    <Textarea
                      aria-label={`Override reason for ${discrepancy.field_name}`}
                      className="min-h-[48px] text-[12px]"
                      onChange={(event) =>
                        setOverrideReason((current) => ({
                          ...current,
                          [discrepancy.finding_key]: event.currentTarget.value,
                        }))
                      }
                      placeholder="Override reason (required)"
                      value={overrideReason[discrepancy.finding_key] ?? ""}
                    />
                    <Button
                      disabled={
                        busy !== null || !(overrideReason[discrepancy.finding_key] ?? "").trim()
                      }
                      onClick={() => void resolve(discrepancy, "override")}
                      size="small"
                      variant="destructive"
                    >
                      {busy === `resolve:${discrepancy.finding_key}` ? (
                        <Loader2 aria-hidden="true" className="animate-spin" />
                      ) : null}
                      Save override
                    </Button>
                  </div>
                ) : (
                  <p className="mt-2 text-[11px] text-amber-700">
                    This finding is repaired, not acknowledged: upload or correct the document.
                  </p>
                )}
              </article>
            ))
          )}

          {resolvedDiscrepancies.length ? (
            <details className="rounded-md border border-stone-200 bg-white px-3 py-2">
              <summary className="cursor-pointer text-[12px] font-medium text-stone-700">
                {resolvedDiscrepancies.length} resolved conflict
                {resolvedDiscrepancies.length === 1 ? "" : "s"}
              </summary>
              <ul className="mt-2 space-y-1.5">
                {resolvedDiscrepancies.map((discrepancy) => (
                  <li className="text-[11px] text-stone-600" key={discrepancy.finding_key}>
                    <span className="font-medium text-stone-800">
                      {discrepancy.field_name.replaceAll("_", " ")}
                    </span>{" "}
                    · {discrepancy.resolution?.resolution_action.replaceAll("_", " ")} ·{" "}
                    {discrepancy.resolution?.resolved_by_username ?? "system"} ·{" "}
                    {discrepancy.resolution ? formatTimestamp(discrepancy.resolution.resolved_at) : ""}
                    {discrepancy.resolution?.reason ? ` · “${discrepancy.resolution.reason}”` : ""}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          <div className="rounded-md border border-stone-200 bg-white">
            <div className="flex flex-wrap items-center gap-1 border-b border-stone-200 px-2 py-1.5">
              {(
                [
                  ["all", "All fields"],
                  ["needs_review", "Needs review"],
                  ["unconfirmed", "Unconfirmed"],
                  ["manual", "Manual entries"],
                ] as [FieldFilter, string][]
              ).map(([value, label]) => (
                <Button
                  key={value}
                  onClick={() => {
                    setFieldFilter(value);
                    setSelectedField(0);
                  }}
                  size="small"
                  variant={fieldFilter === value ? "subtle" : "ghost"}
                >
                  {label}
                </Button>
              ))}
              <span className="ml-auto font-mono text-[10px] text-stone-400">
                J / K · Enter confirms
              </span>
              <Button
                onClick={() => setManualOpen((value) => !value)}
                size="small"
                variant="outline"
              >
                <Plus aria-hidden="true" />
                Add manual field
              </Button>
            </div>

            {manualOpen ? (
              <div className="space-y-1.5 border-b border-stone-200 bg-stone-50 px-2.5 py-2">
                <div className="grid grid-cols-2 gap-1.5">
                  <div className="space-y-1">
                    <Label htmlFor="manual-field">Field</Label>
                    <Input
                      id="manual-field"
                      onChange={(event) =>
                        setManual({ ...manual, field_name: event.currentTarget.value })
                      }
                      placeholder="value"
                      value={manual.field_name}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="manual-value">Value</Label>
                    <Input
                      className="font-mono text-[12px]"
                      id="manual-value"
                      onChange={(event) =>
                        setManual({ ...manual, value: event.currentTarget.value })
                      }
                      placeholder="15000.00"
                      value={manual.value}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="manual-unit">Unit</Label>
                    <Input
                      id="manual-unit"
                      onChange={(event) =>
                        setManual({ ...manual, unit: event.currentTarget.value })
                      }
                      placeholder="KG"
                      value={manual.unit}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="manual-page">Source page</Label>
                    <Input
                      className="font-mono text-[12px]"
                      id="manual-page"
                      min={1}
                      onChange={(event) =>
                        setManual({ ...manual, page_number: event.currentTarget.value })
                      }
                      type="number"
                      value={manual.page_number}
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="manual-reason">Reason</Label>
                  <Input
                    id="manual-reason"
                    onChange={(event) =>
                      setManual({ ...manual, reason: event.currentTarget.value })
                    }
                    placeholder="Why this value is entered by hand"
                    value={manual.reason}
                  />
                </div>
                <Button
                  disabled={busy !== null}
                  onClick={() => void submitManualField()}
                  size="small"
                >
                  {busy === "manual" ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
                  Save manual field
                </Button>
              </div>
            ) : null}

            <ul className="divide-y divide-stone-100">
              {filteredFields.length === 0 ? (
                <li className="px-3 py-6 text-center text-[12px] text-stone-500">
                  {selectedDocument
                    ? "No field matches this filter."
                    : "Select a document to review its fields."}
                </li>
              ) : (
                filteredFields.map(([fieldName, field], index) => {
                  const verification = selectedDocument
                    ? verificationStatus(selectedDocument, fieldName)
                    : "unconfirmed";
                  const review = selectedDocument ? latestReview(selectedDocument, fieldName) : null;
                  const value = review?.verified_value ?? field.value;
                  const active = index === selectedField;
                  return (
                    <li
                      className={[
                        "px-2.5 py-2",
                        active ? "border-l-2 border-l-indigo-600 bg-indigo-50/70" : "",
                      ].join(" ")}
                      key={fieldName}
                      onClick={() => setSelectedField(index)}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                            {fieldName.replaceAll("_", " ")}
                          </p>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                            <Mono className="text-[12px] text-stone-900">
                              {value === null || value === "" ? "No value" : String(value)}
                            </Mono>
                            <Button
                              className="h-5 gap-1 px-1.5 text-[10px]"
                              disabled={!field.page_number || !selectedDocument}
                              onClick={() => {
                                if (!selectedDocument) return;
                                jumpTo(selectedDocument.id, fieldName, field.page_number);
                              }}
                              variant="outline"
                            >
                              p.{field.page_number ?? "—"} ·{" "}
                              {Math.round((field.confidence ?? 0) * 100)}%
                            </Button>
                          </div>
                          {field.source_snippet ? (
                            <p className="mt-1 line-clamp-2 text-[11px] text-stone-500">
                              {field.source_snippet}
                            </p>
                          ) : null}
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <StatusPill tone={statusTone(verification)}>
                            {statusLabel(verification)}
                          </StatusPill>
                          <div className="flex gap-1">
                            {verification !== "confirmed" ? (
                              <Button
                                disabled={busy !== null}
                                onClick={() => void confirmField(fieldName)}
                                size="small"
                                variant="outline"
                              >
                                <Check aria-hidden="true" className="h-3 w-3" />
                                Confirm
                              </Button>
                            ) : null}
                            <Button
                              onClick={() => {
                                setEditing(editing === fieldName ? null : fieldName);
                                setEditValue(String(value ?? ""));
                                setEditUnit("");
                                setEditReason("");
                              }}
                              size="small"
                              variant="ghost"
                            >
                              Edit
                            </Button>
                          </div>
                        </div>
                      </div>
                      {editing === fieldName ? (
                        <div className="mt-2 space-y-1.5 rounded-md border border-stone-200 bg-white p-2">
                          <div className="grid grid-cols-2 gap-1.5">
                            <Input
                              aria-label={`Corrected value for ${fieldName}`}
                              className="font-mono text-[12px]"
                              onChange={(event) => setEditValue(event.currentTarget.value)}
                              value={editValue}
                            />
                            <Input
                              aria-label={`Unit for ${fieldName}`}
                              onChange={(event) => setEditUnit(event.currentTarget.value)}
                              placeholder="Unit (KG, USD…)"
                              value={editUnit}
                            />
                          </div>
                          <Input
                            aria-label={`Reason for ${fieldName}`}
                            onChange={(event) => setEditReason(event.currentTarget.value)}
                            placeholder="Reason (required)"
                            value={editReason}
                          />
                          <div className="flex gap-1.5">
                            <Button
                              disabled={busy !== null}
                              onClick={() => void saveField(fieldName, "correct")}
                              size="small"
                              variant="primary"
                            >
                              Save correction
                            </Button>
                            <Button
                              disabled={busy !== null || !editReason.trim()}
                              onClick={() => void saveField(fieldName, "override")}
                              size="small"
                              variant="destructive"
                            >
                              Override
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </li>
                  );
                })
              )}
            </ul>
          </div>

          <details className="rounded-md border border-stone-200 bg-white">
            <summary className="flex cursor-pointer items-center gap-1.5 px-3 py-2 text-[12px] font-medium text-stone-700">
              <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
              Audit trail · {auditEvents.length} event{auditEvents.length === 1 ? "" : "s"}
            </summary>
            <ul className="divide-y divide-stone-100 border-t border-stone-100">
              {auditEvents.length === 0 ? (
                <li className="px-3 py-4 text-[12px] text-stone-500">
                  No review decision has been recorded yet.
                </li>
              ) : (
                auditEvents.map((event) => (
                  <li className="px-3 py-2" key={event.key}>
                    <div className="flex flex-wrap items-baseline gap-1.5">
                      <Mono className="text-[11px] text-stone-500">
                        {formatTimestamp(event.at)}
                      </Mono>
                      <span className="text-[11px] font-medium text-stone-800">{event.actor}</span>
                      <StatusPill tone="neutral">{event.action.replaceAll("_", " ")}</StatusPill>
                    </div>
                    <p className="mt-0.5 text-[12px] text-stone-700">{event.subject}</p>
                    <p className="font-mono text-[11px] text-stone-500">{event.change}</p>
                    {event.reason ? (
                      <p className="text-[11px] text-stone-500">Reason: {event.reason}</p>
                    ) : null}
                  </li>
                ))
              )}
            </ul>
          </details>
        </div>
      </section>
    </div>
  );
}
