import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  FileWarning,
  Loader2,
  RotateCw,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Document as PdfDocument, Page, pdfjs } from "react-pdf";

import { Alert } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Textarea } from "../../components/ui/textarea";
import { getShipment, reviewField, runComplianceCheck } from "../../lib/api";
import type { Shipment, ShipmentDocument } from "../../lib/types";
import { documentTypeLabel, formatTimestamp } from "../../lib/utils";
import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).toString();

function reviewedValue(document: ShipmentDocument, fieldName: string, extractedValue: unknown) {
  const reviews = (document.field_verifications ?? []).filter(
    (review) => review.field_name === fieldName,
  );
  return reviews.length ? reviews[reviews.length - 1]?.verified_value : extractedValue;
}

/**
 * Source-grounded review: the PDF on the left, the audit outcome on the right.
 * Block D grows this into the full 50/50 workbench with the three badge tabs.
 */
export function ShipmentAuditPage() {
  const { shipmentId } = useParams();
  const id = Number(shipmentId);
  const [shipment, setShipment] = useState<Shipment | null>(null);
  const [selectedDocumentId, setSelectedDocumentId] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submittingField, setSubmittingField] = useState<string | null>(null);
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [checking, setChecking] = useState(false);

  const refresh = useCallback(async () => {
    const result = await getShipment(id);
    setShipment(result);
    setSelectedDocumentId((current) => current ?? result.documents[0]?.id ?? null);
    return result;
  }, [id]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    getShipment(id, controller.signal)
      .then((result) => {
        setShipment(result);
        setSelectedDocumentId(result.documents[0]?.id ?? null);
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          requestError instanceof Error ? requestError.message : "Could not load shipment.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [id]);

  const selectedDocument = useMemo(
    () => shipment?.documents.find((document) => document.id === selectedDocumentId) ?? null,
    [selectedDocumentId, shipment],
  );
  const fieldResults = shipment?.latest_check?.result.field_results ?? [];
  const discrepancies = fieldResults.filter((field) =>
    field.failures.some((failure) => failure.code === "mismatch"),
  );
  const fields = selectedDocument?.latest_extraction?.fields ?? {};
  const fileUrl = selectedDocument ? `/api/documents/${selectedDocument.id}/file/` : undefined;

  async function submitReview(
    document: ShipmentDocument,
    fieldName: string,
    action: "confirm" | "correct" | "override",
  ) {
    setError(null);
    setSubmittingField(`${document.id}:${fieldName}:${action}`);
    try {
      if (action === "confirm") {
        await reviewField(document.id, fieldName, action);
      } else {
        const value =
          editValues[`${document.id}:${fieldName}`] ??
          String(document.latest_extraction?.fields[fieldName]?.value ?? "");
        const reason = reasons[`${document.id}:${fieldName}`]?.trim() ?? "";
        if (!value.trim() || !reason) {
          throw new Error("Enter a value and an audit reason before saving.");
        }
        await reviewField(document.id, fieldName, action, {
          verified_value: value,
          reason,
        });
      }
      await refresh();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not save review.");
    } finally {
      setSubmittingField(null);
    }
  }

  async function runCheck() {
    setError(null);
    setChecking(true);
    try {
      await runComplianceCheck(id);
      await refresh();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Could not run the compliance check.",
      );
    } finally {
      setChecking(false);
    }
  }

  if (!Number.isInteger(id) || id < 1) {
    return <p className="p-6 text-[13px] text-slate-600">Invalid shipment ID.</p>;
  }

  if (loading) {
    return (
      <div
        className="flex min-h-[calc(100vh-3rem)] items-center justify-center gap-2 text-[13px] text-slate-500"
        role="status"
      >
        <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
        Loading shipment evidence…
      </div>
    );
  }

  if (!shipment) {
    return (
      <div className="p-6">
        <Alert
          action={
            <Link className="text-[13px] font-medium text-indigo-700 hover:underline" to="/shipments">
              Back to Control Tower
            </Link>
          }
          title="Shipment unavailable"
          tone="error"
        >
          {error ?? "This shipment does not exist in your workspace."}
        </Alert>
      </div>
    );
  }

  const audit = shipment.audit_status;

  return (
    <div>
      <header className="sticky top-12 z-10 flex h-[56px] items-center gap-3 border-b border-slate-200 bg-white px-4">
        <Link
          className="inline-flex items-center gap-1.5 text-[12px] font-medium text-indigo-700 hover:underline"
          to="/shipments"
        >
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
          Control Tower
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-mono text-[13px] font-semibold text-slate-900">
            {shipment.reference}
          </h1>
          <p className="text-[11px] text-slate-500">
            Document audit · {shipment.documents.length} source PDFs ·{" "}
            {shipment.latest_check
              ? formatTimestamp(shipment.latest_check.created_at)
              : "never audited"}
          </p>
        </div>
        {audit.ready_to_lodge ? (
          <Badge tone="emerald">Ready to lodge</Badge>
        ) : audit.unresolved_mismatch_count ? (
          <Badge tone="red">{audit.unresolved_mismatch_count} mismatch</Badge>
        ) : (
          <Badge tone="amber">Blocked</Badge>
        )}
        <Button disabled={checking} onClick={() => void runCheck()} size="small">
          {checking ? (
            <>
              <Loader2 aria-hidden="true" className="animate-spin" />
              Checking…
            </>
          ) : shipment.latest_check ? (
            "Run check"
          ) : (
            "Process packet"
          )}
        </Button>
      </header>

      {error ? (
        <div className="px-4 pt-3">
          <Alert tone="error" title="Action failed">
            {error}
          </Alert>
        </div>
      ) : null}

      <div className="grid min-h-[calc(100vh-3rem-56px)] grid-cols-1 xl:grid-cols-2">
        <section
          aria-label="PDF source viewer"
          className="flex min-h-[420px] flex-col border-b border-slate-200 bg-slate-100 xl:border-b-0 xl:border-r"
        >
          <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-200 bg-white px-2 py-1">
            {shipment.documents.map((document) => (
              <Button
                className={
                  document.id === selectedDocumentId
                    ? "bg-indigo-100 text-indigo-800 hover:bg-indigo-200"
                    : ""
                }
                key={document.id}
                onClick={() => {
                  setSelectedDocumentId(document.id);
                  setPage(1);
                }}
                size="small"
                variant={document.id === selectedDocumentId ? "subtle" : "ghost"}
              >
                {documentTypeLabel(document.document_type)}
              </Button>
            ))}
            {shipment.documents.length === 0 ? (
              <span className="px-2 py-1 text-[12px] text-slate-500">No documents filed</span>
            ) : null}
          </div>

          {selectedDocument && fileUrl ? (
            <>
              <div className="flex items-center justify-center gap-1 border-b border-slate-200 bg-white px-2 py-1.5">
                <Button
                  aria-label="Previous PDF page"
                  disabled={page <= 1}
                  onClick={() => setPage((value) => Math.max(1, value - 1))}
                  size="icon"
                  variant="ghost"
                >
                  <ChevronLeft aria-hidden="true" />
                </Button>
                <Label className="flex items-center gap-1.5 text-slate-500" htmlFor="pdf-page">
                  Page
                </Label>
                <Input
                  aria-label="PDF page"
                  className="h-7 w-14 px-1 text-center font-mono tabular-nums"
                  id="pdf-page"
                  max={pageCount || undefined}
                  min={1}
                  onChange={(event) => setPage(Math.max(1, Number(event.currentTarget.value) || 1))}
                  type="number"
                  value={page}
                />
                <span className="font-mono text-[11px] tabular-nums text-slate-500">
                  of {pageCount || "—"}
                </span>
                <Button
                  aria-label="Next PDF page"
                  disabled={pageCount > 0 && page >= pageCount}
                  onClick={() => setPage((value) => Math.min(pageCount || value + 1, value + 1))}
                  size="icon"
                  variant="ghost"
                >
                  <ChevronRight aria-hidden="true" />
                </Button>
                <span className="mx-1.5 h-5 w-px bg-slate-200" />
                <Button
                  aria-label="Zoom out"
                  disabled={zoom <= 0.7}
                  onClick={() => setZoom((value) => Math.max(0.7, value - 0.1))}
                  size="icon"
                  variant="ghost"
                >
                  <ZoomOut aria-hidden="true" />
                </Button>
                <span className="w-10 text-center font-mono text-[11px] tabular-nums text-slate-500">
                  {Math.round(zoom * 100)}%
                </span>
                <Button
                  aria-label="Zoom in"
                  disabled={zoom >= 1.6}
                  onClick={() => setZoom((value) => Math.min(1.6, value + 0.1))}
                  size="icon"
                  variant="ghost"
                >
                  <ZoomIn aria-hidden="true" />
                </Button>
                <Button
                  aria-label="Rotate PDF clockwise"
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
              </div>
              <div className="flex-1 overflow-auto p-4 text-center">
                <PdfDocument
                  file={{ url: fileUrl }}
                  loading={<p className="p-6 text-[13px] text-slate-500">Loading source PDF…</p>}
                  onLoadError={(pdfError) => setError(pdfError.message)}
                  onLoadSuccess={({ numPages }) => {
                    setPageCount(numPages);
                    setPage((value) => Math.min(value, numPages));
                  }}
                  options={{ withCredentials: true }}
                >
                  <Page pageNumber={page} rotate={rotation} scale={zoom} />
                </PdfDocument>
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-[13px] text-slate-500">
              <FileWarning aria-hidden="true" className="h-6 w-6 text-slate-400" />
              <p>
                {shipment.documents.length
                  ? "Select a source document."
                  : "No source PDF has been filed for this packet."}
              </p>
            </div>
          )}
        </section>

        <section aria-label="Field review and discrepancies" className="max-h-[calc(100vh-3rem-56px)] overflow-y-auto p-4">
          <div className="flex items-end justify-between gap-2">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Source-grounded review
              </p>
              <h2 className="mt-1 text-[15px] font-semibold text-slate-900">Document comparison</h2>
            </div>
            <span className="font-mono text-[11px] text-slate-400">
              Rules {shipment.latest_check?.rules_version ?? "not run"}
            </span>
          </div>

          <div className="mt-3 space-y-2">
            {audit.missing_document_types.length ? (
              <Alert tone="error" title="Mandatory documents missing">
                {audit.missing_document_types.map(documentTypeLabel).join(", ")}
              </Alert>
            ) : null}
            {audit.unextractable_document_types.length ? (
              <Alert tone="error" title="Unreadable extractions">
                {audit.unextractable_document_types.map(documentTypeLabel).join(", ")}
              </Alert>
            ) : null}
            {!audit.has_check ? (
              <Alert tone="info" title="Not audited yet">
                Run the check to compare the packet field by field.
              </Alert>
            ) : null}
            {audit.has_check &&
            !audit.missing_document_types.length &&
            !audit.unextractable_document_types.length &&
            !audit.unresolved_mismatch_count ? (
              <Alert tone="success" title="No open findings">
                Every mandatory document is present and every comparison agrees.
              </Alert>
            ) : null}
          </div>

          <h3 className="mt-4 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Discrepancies · {discrepancies.length}
          </h3>
          <div className="mt-1.5 space-y-2">
            {discrepancies.length === 0 ? (
              <p className="text-[12px] text-slate-500">
                No cross-document mismatch in the latest check.
              </p>
            ) : (
              discrepancies.map((field) => (
                <Card className="p-3" key={field.field_name}>
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-[13px] font-semibold text-slate-900">
                      {field.field_name.replaceAll("_", " ")}
                    </h4>
                    <Badge tone="red">Mismatch</Badge>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-1.5">
                    {Object.entries(field.values).map(([documentType, value]) => (
                      <Button
                        className="flex min-w-0 flex-col items-start gap-0.5 border border-red-200 bg-red-50 px-2 py-1.5 text-left hover:bg-red-100"
                        key={documentType}
                        onClick={() => {
                          const document = shipment.documents.find(
                            (item) => item.document_type === documentType,
                          );
                          if (!document) return;
                          setSelectedDocumentId(document.id);
                          const fieldData =
                            document.latest_extraction?.fields[field.field_name];
                          if (fieldData?.page_number) setPage(fieldData.page_number);
                        }}
                        variant="ghost"
                      >
                        <span className="text-[10px] text-slate-500">
                          {documentTypeLabel(documentType)}
                        </span>
                        <strong className="w-full truncate font-mono text-[11px] tabular-nums text-red-800">
                          {String(value)}
                        </strong>
                      </Button>
                    ))}
                  </div>
                  {shipment.documents
                    .filter((document) => Object.hasOwn(field.values, document.document_type))
                    .map((document) => (
                      <div
                        className="mt-2 space-y-1.5 border-t border-red-100 pt-2"
                        key={document.id}
                      >
                        <Label htmlFor={`override-${document.id}-${field.field_name}`}>
                          Accepted value · {documentTypeLabel(document.document_type)}
                        </Label>
                        <Input
                          id={`override-${document.id}-${field.field_name}`}
                          onChange={(event) =>
                            setEditValues((values) => ({
                              ...values,
                              [`${document.id}:${field.field_name}`]: event.currentTarget.value,
                            }))
                          }
                          value={
                            editValues[`${document.id}:${field.field_name}`] ??
                            String(field.values[document.document_type])
                          }
                        />
                        <Textarea
                          aria-label={`Reason for ${field.field_name} override`}
                          className="min-h-[52px]"
                          onChange={(event) =>
                            setReasons((values) => ({
                              ...values,
                              [`${document.id}:${field.field_name}`]: event.currentTarget.value,
                            }))
                          }
                          placeholder="Reason for override"
                          value={reasons[`${document.id}:${field.field_name}`] ?? ""}
                        />
                        <Button
                          disabled={submittingField !== null}
                          onClick={() =>
                            void submitReview(document, field.field_name, "override")
                          }
                          size="small"
                          variant="outline"
                        >
                          {submittingField === `${document.id}:${field.field_name}:override`
                            ? "Saving…"
                            : "Override with reason"}
                        </Button>
                      </div>
                    ))}
                </Card>
              ))
            )}
          </div>

          <h3 className="mt-4 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Fields ·{" "}
            {selectedDocument ? documentTypeLabel(selectedDocument.document_type) : "Select a document"}
          </h3>
          <div className="mt-1.5 space-y-2">
            {selectedDocument ? (
              Object.entries(fields).map(([fieldName, field]) => {
                const status = selectedDocument.verification_status?.[fieldName] ?? "unconfirmed";
                const actionKey = `${selectedDocument.id}:${fieldName}:confirm`;
                const value = reviewedValue(selectedDocument, fieldName, field.value);
                return (
                  <Card className="p-3" key={fieldName}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h4 className="text-[12px] font-semibold text-slate-800">
                          {fieldName.replaceAll("_", " ")}
                        </h4>
                        <Button
                          className="h-auto max-w-full justify-start px-0 py-0 text-left font-mono text-[12px] font-medium tabular-nums text-slate-900 hover:text-indigo-700"
                          onClick={() => {
                            if (field.page_number) setPage(field.page_number);
                          }}
                          variant="ghost"
                        >
                          <span className="truncate">
                            {value === null ? "No value extracted" : String(value)}
                          </span>
                        </Button>
                        {field.source_snippet ? (
                          <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-500">
                            {field.source_snippet}
                            {field.page_number ? ` · page ${field.page_number}` : ""}
                          </p>
                        ) : null}
                      </div>
                      <Badge
                        tone={
                          status === "confirmed"
                            ? "emerald"
                            : status === "overridden"
                              ? "indigo"
                              : "amber"
                        }
                      >
                        {status}
                      </Badge>
                    </div>
                    <div className="mt-2 flex items-center gap-1.5">
                      <span className="text-[11px] text-slate-500">Confidence</span>
                      <span className="font-mono text-[11px] tabular-nums text-slate-700">
                        {field.confidence === undefined
                          ? "—"
                          : `${Math.round(field.confidence * 100)}%`}
                      </span>
                      {value !== null ? (
                        <Button
                          className="ml-auto"
                          disabled={submittingField !== null || status === "confirmed"}
                          onClick={() => void submitReview(selectedDocument, fieldName, "confirm")}
                          size="small"
                          variant="outline"
                        >
                          <Check aria-hidden="true" className="h-3.5 w-3.5" />
                          {submittingField === actionKey ? "Saving…" : "Confirm"}
                        </Button>
                      ) : null}
                    </div>
                    {value === null ? (
                      <div className="mt-2 space-y-1.5">
                        <Input
                          aria-label={`Manual value for ${fieldName}`}
                          onChange={(event) =>
                            setEditValues((values) => ({
                              ...values,
                              [`${selectedDocument.id}:${fieldName}`]: event.currentTarget.value,
                            }))
                          }
                          placeholder="Enter the value from the source PDF"
                          value={editValues[`${selectedDocument.id}:${fieldName}`] ?? ""}
                        />
                        <Input
                          aria-label={`Reason for ${fieldName} manual entry`}
                          onChange={(event) =>
                            setReasons((values) => ({
                              ...values,
                              [`${selectedDocument.id}:${fieldName}`]: event.currentTarget.value,
                            }))
                          }
                          placeholder="Reason for manual entry"
                          value={reasons[`${selectedDocument.id}:${fieldName}`] ?? ""}
                        />
                        <Button
                          disabled={submittingField !== null}
                          onClick={() => void submitReview(selectedDocument, fieldName, "correct")}
                          size="small"
                        >
                          Save verified value
                        </Button>
                      </div>
                    ) : null}
                  </Card>
                );
              })
            ) : (
              <p className="text-[12px] text-slate-500">Select a document to review its fields.</p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
