import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Check, ChevronsLeft, ChevronsRight, ChevronLeft, ChevronRight, FileWarning, RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import { Document as PdfDocument, Page, pdfjs } from "react-pdf";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { getShipment, reviewField, runComplianceCheck } from "../../lib/api";
import { documentTypeLabel } from "../../lib/utils";
import type { Shipment, ShipmentDocument } from "../../lib/types";
import { readSidebarCollapsed, writeSidebarCollapsed } from "../../lib/sidebar-state";
import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();

function reviewedValue(document: ShipmentDocument, fieldName: string, extractedValue: unknown) {
  const reviews = (document.field_verifications ?? []).filter((review) => review.field_name === fieldName);
  return reviews.length ? reviews[reviews.length - 1].verified_value : extractedValue;
}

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
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed);

  function toggleSidebar() {
    setSidebarCollapsed((current) => {
      const next = !current;
      writeSidebarCollapsed(next);
      return next;
    });
  }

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
      .then((result) => { setShipment(result); setSelectedDocumentId(result.documents[0]?.id ?? null); })
      .catch((requestError: unknown) => { if (!controller.signal.aborted) setError(requestError instanceof Error ? requestError.message : "Could not load shipment."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [id]);

  const selectedDocument = useMemo(() => shipment?.documents.find((document) => document.id === selectedDocumentId) ?? null, [selectedDocumentId, shipment]);
  const fieldResults = shipment?.latest_check?.result.field_results ?? [];
  const discrepancies = fieldResults.filter((field) => field.failures.some((failure) => failure.code === "mismatch"));
  const fields = selectedDocument?.latest_extraction?.fields ?? {};
  const fileUrl = selectedDocument ? `/api/documents/${selectedDocument.id}/file/` : undefined;

  async function submitReview(document: ShipmentDocument, fieldName: string, action: "confirm" | "correct" | "override") {
    setError(null);
    setSubmittingField(`${document.id}:${fieldName}:${action}`);
    try {
      if (action === "confirm") {
        await reviewField(document.id, fieldName, action);
      } else {
        const value = editValues[`${document.id}:${fieldName}`] ?? String(document.latest_extraction?.fields[fieldName]?.value ?? "");
        const reason = reasons[`${document.id}:${fieldName}`]?.trim() ?? "";
        if (!value.trim() || !reason) throw new Error("Enter a value and an audit reason before saving.");
        await reviewField(document.id, fieldName, action, { verified_value: value, reason });
      }
      await refresh();
    } catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Could not save review."); }
    finally { setSubmittingField(null); }
  }

  async function acceptDiscrepancyValue(fieldName: string, sourceType: string) {
    const sourceValue = shipment?.latest_check?.result.field_results.find((field) => field.field_name === fieldName)?.values[sourceType];
    const sourceDocument = shipment?.documents.find((document) => document.document_type === sourceType);
    if (!shipment || !sourceDocument || sourceValue === undefined) return;
    setError(null);
    setSubmittingField(`${fieldName}:accept:${sourceType}`);
    try {
      const conflictingDocuments = shipment.documents.filter((document) => {
        const existing = shipment.latest_check?.result.field_results.find((field) => field.field_name === fieldName)?.values[document.document_type];
        return existing !== undefined && String(existing) !== String(sourceValue);
      });
      for (const document of conflictingDocuments) {
        await reviewField(document.id, fieldName, "override", {
          verified_value: sourceValue,
          reason: `Accepted ${documentTypeLabel(sourceType)} as the source value for ${fieldName.replaceAll("_", " ")}.`,
        });
      }
      await refresh();
    } catch (requestError) {
      await refresh().catch(() => undefined);
      setError(requestError instanceof Error ? requestError.message : "Could not accept the selected document value.");
    } finally {
      setSubmittingField(null);
    }
  }

  async function runCheck() {
    setError(null);
    setChecking(true);
    try { await runComplianceCheck(id); await refresh(); }
    catch (requestError) { setError(requestError instanceof Error ? requestError.message : "Could not run the compliance check."); }
    finally { setChecking(false); }
  }

  if (!Number.isInteger(id) || id < 1) return <main className="p-8">Invalid shipment ID.</main>;
  if (loading) return <main aria-busy="true" className="min-h-screen bg-[#F4F6FA] p-8 text-sm text-slate-500" role="status">Loading shipment evidence…</main>;
  if (!shipment) return <main className="min-h-screen bg-[#F4F6FA] p-8"><p className="text-sm text-red-700">{error ?? "Shipment not found."}</p><Button onClick={() => window.location.assign("/shipments")} variant="outline">Back to Control Tower</Button></main>;

  return <div className="audit-app-shell"><aside className={`audit-sidebar ${sidebarCollapsed ? "audit-sidebar-collapsed" : ""}`}><Link aria-label="METIS Control Tower" className="audit-sidebar-brand" to="/shipments"><img alt="METIS" className="h-9 w-auto object-contain" src="/metis-logo.png" /></Link>{!sidebarCollapsed && <p className="sidebar-overline">WORKSPACE</p>}<Link aria-label="Control Tower" className="sidebar-link sidebar-link-active" title={sidebarCollapsed ? "Control Tower" : undefined} to="/shipments"><ArrowLeft aria-hidden="true" className="h-[18px] w-[18px]" />{!sidebarCollapsed && "Control Tower"}</Link><div className="sidebar-spacer" />{!sidebarCollapsed && <p className="audit-sidebar-note">Shipment document review stays linked to source files and reviewer history.</p>}<Button aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} className="mt-4 self-start text-white hover:bg-white/10" onClick={toggleSidebar} size="icon" title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} type="button" variant="ghost">{sidebarCollapsed ? <ChevronsRight aria-hidden="true" className="h-4 w-4" /> : <ChevronsLeft aria-hidden="true" className="h-4 w-4" />}</Button></aside><div className={`audit-main-column ${sidebarCollapsed ? "audit-main-column-collapsed" : ""}`}><main className="min-h-screen bg-[#F4F6FA] text-slate-900">
    <header className="audit-header"><Link className="back-link" to="/shipments"><ArrowLeft aria-hidden="true" className="h-4 w-4" />Control Tower</Link><div className="min-w-0 flex-1"><h1 className="truncate text-sm font-semibold">{shipment.reference}</h1><p className="text-[11px] text-slate-500">Document audit · {shipment.documents.length} source PDFs</p></div><span className={`semantic-pill ${shipment.latest_check?.passed ? "semantic-ready" : discrepancies.length ? "semantic-critical" : "semantic-warning"}`}>{shipment.latest_check?.passed ? "Verified" : discrepancies.length ? "Mismatch" : "Review required"}</span><Button disabled={checking} onClick={() => void runCheck()} size="small">{checking ? "Checking…" : shipment.latest_check ? "Run check" : "Process Packet"}</Button></header>
    <div className="audit-layout">
      <section aria-label="PDF source viewer" className="pdf-pane">
        <div className="document-tabs">{shipment.documents.map((document) => <Button className={document.id === selectedDocumentId ? "border-b-2 border-[#1E2E68] text-[#1E2E68]" : "text-slate-500"} key={document.id} onClick={() => { setSelectedDocumentId(document.id); setPage(1); }} size="small" variant="ghost">{documentTypeLabel(document.document_type)}</Button>)}</div>
        {selectedDocument && fileUrl ? <>
          <div className="pdf-toolbar"><Button aria-label="Previous PDF page" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))} size="icon" variant="outline"><ChevronLeft className="h-4 w-4" /></Button><label className="flex items-center gap-2 text-xs text-slate-500">Page <Input aria-label="PDF page" className="h-8 w-14 px-2 text-center tabular-nums" max={pageCount || undefined} min={1} onChange={(event) => setPage(Math.max(1, Number(event.currentTarget.value) || 1))} type="number" value={page} /> of <span className="tabular-nums">{pageCount || "—"}</span></label><Button aria-label="Next PDF page" disabled={pageCount > 0 && page >= pageCount} onClick={() => setPage((value) => Math.min(pageCount || value + 1, value + 1))} size="icon" variant="outline"><ChevronRight className="h-4 w-4" /></Button><span className="pdf-toolbar-divider" /><Button aria-label="Zoom out" disabled={zoom <= 0.7} onClick={() => setZoom((value) => Math.max(0.7, value - 0.1))} size="icon" variant="outline"><ZoomOut className="h-4 w-4" /></Button><span className="w-10 text-center text-xs tabular-nums text-slate-500">{Math.round(zoom * 100)}%</span><Button aria-label="Zoom in" disabled={zoom >= 1.6} onClick={() => setZoom((value) => Math.min(1.6, value + 0.1))} size="icon" variant="outline"><ZoomIn className="h-4 w-4" /></Button><Button aria-label="Rotate PDF" onClick={() => setRotation((value) => (value + 90) % 360)} size="icon" variant="outline"><RotateCw className="h-4 w-4" /></Button></div>
          <div className="pdf-canvas"> <PdfDocument file={{ url: fileUrl }} loading={<div className="p-8 text-sm text-slate-500">Loading source PDF…</div>} onLoadError={(pdfError) => setError(pdfError.message)} onLoadSuccess={({ numPages }) => { setPageCount(numPages); setPage((value) => Math.min(value, numPages)); }} options={{ withCredentials: true }}><Page pageNumber={page} rotate={rotation} scale={zoom} /></PdfDocument></div>
        </> : <div className="pdf-empty"><FileWarning aria-hidden="true" className="h-7 w-7 text-slate-400" /><p>{shipment.documents.length ? "Select a source document." : "No source PDF has been uploaded."}</p></div>}
      </section>

      <section aria-label="Field review and discrepancies" className="review-pane">
        <div className="review-heading"><div><p className="eyebrow">SOURCE-GROUNDED REVIEW</p><h2>Document comparison</h2></div><span className="text-xs text-slate-400">Rules {shipment.latest_check?.rules_version ?? "not run"}</span></div>
        {error && <div className="error-banner mb-4" role="alert">{error}</div>}
        {discrepancies.length > 0 ? <div className="space-y-3"><h3 className="section-label">Discrepancies · {discrepancies.length}</h3>{discrepancies.map((field) => <article className="discrepancy-card" key={field.field_name}><div className="flex items-center justify-between"><h4 className="text-sm font-semibold text-slate-900">{field.field_name.replaceAll("_", " ")}</h4><span className="semantic-pill semantic-critical">Mismatch</span></div><div className="mt-2 flex flex-wrap gap-1.5">{Object.entries(field.values).slice(0, 2).map(([sourceType]) => <Button aria-label={`Accept ${documentTypeLabel(sourceType)} value for ${field.field_name}`} className="h-7 px-2 text-[10px]" disabled={submittingField !== null} key={sourceType} onClick={() => void acceptDiscrepancyValue(field.field_name, sourceType)} size="small" variant="outline">Accept {documentTypeLabel(sourceType)}</Button>)}</div><div className="mt-3 grid grid-cols-2 gap-2">{Object.entries(field.values).map(([documentType, value]) => <Button className="source-value-card" key={documentType} onClick={() => { const document = shipment.documents.find((item) => item.document_type === documentType); if (document) { setSelectedDocumentId(document.id); const fieldData = document.latest_extraction?.fields[field.field_name]; if (fieldData?.page_number) setPage(fieldData.page_number); } }} type="button" variant="ghost"><span>{documentTypeLabel(documentType)}</span><strong className="data-mono">{String(value)}</strong></Button>)}</div>{shipment.documents.filter((document) => Object.hasOwn(field.values, document.document_type)).map((document) => <div className="mt-3 border-t border-red-100 pt-3" key={document.id}><label className="field-label" htmlFor={`override-${document.id}-${field.field_name}`}>Accepted value</label><Input id={`override-${document.id}-${field.field_name}`} onChange={(event) => setEditValues((values) => ({ ...values, [`${document.id}:${field.field_name}`]: event.currentTarget.value }))} value={editValues[`${document.id}:${field.field_name}`] ?? String(field.values[document.document_type])} /><Input aria-label={`Reason for ${field.field_name} override`} className="mt-2" onChange={(event) => setReasons((values) => ({ ...values, [`${document.id}:${field.field_name}`]: event.currentTarget.value }))} placeholder="Reason for override" value={reasons[`${document.id}:${field.field_name}`] ?? ""} /><Button className="mt-2" disabled={submittingField !== null} onClick={() => void submitReview(document, field.field_name, "override")} size="small">{submittingField === `${document.id}:${field.field_name}:override` ? "Saving…" : "Override with reason"}</Button></div>)}</article>)}</div> : <div className="rounded-xl border border-green-200 bg-green-50 p-4"><p className="flex items-center gap-2 text-sm font-semibold text-green-800"><Check aria-hidden="true" className="h-4 w-4" />No document mismatches in the latest check</p></div>}

        <div className="mt-6"><h3 className="section-label">Fields · {selectedDocument ? documentTypeLabel(selectedDocument.document_type) : "Select a document"}</h3>{selectedDocument && <div className="mt-2 space-y-2">{Object.entries(fields).map(([fieldName, field]) => { const status = selectedDocument.verification_status?.[fieldName] ?? "unconfirmed"; const actionKey = `${selectedDocument.id}:${fieldName}:confirm`; const value = reviewedValue(selectedDocument, fieldName, field.value); return <article className="field-review-card" key={fieldName}><div className="flex items-start justify-between gap-3"><div><h4 className="text-xs font-semibold text-slate-800">{fieldName.replaceAll("_", " ")}</h4><Button className="mt-1 h-auto px-0 py-0 text-left text-sm font-medium text-slate-900 hover:text-blue-700" onClick={() => field.page_number && setPage(field.page_number)} type="button" variant="ghost">{value === null ? "No value extracted" : String(value)}</Button>{field.source_snippet && <p className="mt-1 line-clamp-2 text-[11px] text-slate-500">{field.source_snippet}{field.page_number ? ` · page ${field.page_number}` : ""}</p>}</div><span className={`semantic-pill ${status === "confirmed" ? "semantic-ready" : status === "overridden" ? "semantic-transit" : "semantic-warning"}`}>{status}</span></div><div className="mt-3 flex items-center gap-2"><span className="text-[11px] text-slate-500">Confidence</span><span className="data-mono">{field.confidence === undefined ? "—" : `${Math.round(field.confidence * 100)}%`}</span>{value !== null && <Button className="ml-auto" disabled={submittingField !== null || status === "confirmed"} onClick={() => void submitReview(selectedDocument, fieldName, "confirm")} size="small" variant="outline"><Check aria-hidden="true" className="h-3.5 w-3.5" />{submittingField === actionKey ? "Saving…" : "Confirm"}</Button>}</div>{value === null && <div className="mt-3 space-y-2"><Input aria-label={`Manual value for ${fieldName}`} onChange={(event) => setEditValues((values) => ({ ...values, [`${selectedDocument.id}:${fieldName}`]: event.currentTarget.value }))} placeholder="Enter value from the source PDF" value={editValues[`${selectedDocument.id}:${fieldName}`] ?? ""} /><Input aria-label={`Reason for ${fieldName} correction`} onChange={(event) => setReasons((values) => ({ ...values, [`${selectedDocument.id}:${fieldName}`]: event.currentTarget.value }))} placeholder="Reason for manual entry" value={reasons[`${selectedDocument.id}:${fieldName}`] ?? ""} /><Button disabled={submittingField !== null} onClick={() => void submitReview(selectedDocument, fieldName, "correct")} size="small">Save verified value</Button></div>}</article>; })}</div>}</div>
      </section>
    </div>
  </main></div></div>;
}
