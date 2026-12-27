import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Check, ChevronLeft, ChevronRight, ExternalLink, FileWarning, Loader2, Menu, RotateCw, ZoomIn, ZoomOut } from "lucide-react";
import { Document as PdfDocument, Page, pdfjs } from "react-pdf";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { getShipment, reviewField, runComplianceCheck } from "../../lib/api";
import { documentTypeLabel } from "../../lib/utils";
import type { Shipment, ShipmentDocument } from "../../lib/types";
import { readSidebarCollapsed, writeSidebarCollapsed } from "../../lib/sidebar-state";
import { Sidebar, SidebarContent } from "../../components/ui/sidebar";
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
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [pinnedCitation, setPinnedCitation] = useState<{ fieldName: string; page: number } | null>(null);
  const [fieldFilter, setFieldFilter] = useState<"all" | "needs_review" | "unconfirmed" | "manual">("all");
  const [focusedFieldName, setFocusedFieldName] = useState<string | null>(null);
  const [focusedDiscrepancy, setFocusedDiscrepancy] = useState<string | null>(null);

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
  const fields = useMemo(() => selectedDocument?.latest_extraction?.fields ?? {}, [selectedDocument]);
  const fileUrl = selectedDocument ? `/api/documents/${selectedDocument.id}/file/` : undefined;

  function jumpToField(document: ShipmentDocument, fieldName: string) {
    const field = document.latest_extraction?.fields[fieldName];
    setSelectedDocumentId(document.id);
    setFocusedFieldName(fieldName);
    if (field?.page_number) {
      setPage(field.page_number);
      setPinnedCitation({ fieldName, page: field.page_number });
    }
  }

  const isFieldVisible = useCallback((fieldName: string, field: NonNullable<ShipmentDocument["latest_extraction"]>["fields"][string]) => {
    const status = selectedDocument?.verification_status?.[fieldName] ?? "unconfirmed";
    if (fieldFilter === "needs_review") return status !== "confirmed" && (field.confidence ?? 0) < 0.8;
    if (fieldFilter === "unconfirmed") return status === "unconfirmed";
    if (fieldFilter === "manual") return field.method === "manual";
    return true;
  }, [fieldFilter, selectedDocument]);

  useEffect(() => {
    if (!selectedDocument || !Object.keys(fields).length) return;
    function handleFieldShortcut(event: KeyboardEvent) {
      const target = event.target as HTMLElement;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      const visibleFieldNames = Object.entries(fields).filter(([fieldName, field]) => isFieldVisible(fieldName, field)).map(([fieldName]) => fieldName);
      if (!visibleFieldNames.length) return;
      const currentIndex = focusedFieldName ? visibleFieldNames.indexOf(focusedFieldName) : -1;
      if (event.key.toLowerCase() === "j" || event.key.toLowerCase() === "k") {
        event.preventDefault();
        const step = event.key.toLowerCase() === "j" ? 1 : -1;
        const nextIndex = (currentIndex + step + visibleFieldNames.length) % visibleFieldNames.length;
        setFocusedFieldName(visibleFieldNames[nextIndex]);
        const nextField = fields[visibleFieldNames[nextIndex]];
        if (nextField.page_number) {
          setPage(nextField.page_number);
          setPinnedCitation({ fieldName: visibleFieldNames[nextIndex], page: nextField.page_number });
        }
      }
      if (event.key === "Enter" && focusedFieldName) {
        const field = fields[focusedFieldName];
        if (field?.page_number) setPage(field.page_number);
      }
    }
    window.addEventListener("keydown", handleFieldShortcut);
    return () => window.removeEventListener("keydown", handleFieldShortcut);
  }, [fields, focusedFieldName, isFieldVisible, selectedDocument]);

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
  if (loading) return <main aria-busy="true" className="grid min-h-screen place-items-center bg-[#FAFAF9] p-8 text-sm text-stone-600" role="status"><span className="flex items-center gap-2"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin text-indigo-600" />Fetching shipment evidence…</span></main>;
  if (!shipment) return <main className="min-h-screen bg-[#FAFAF9] p-8"><div className="error-banner"><p>{error ?? "Shipment not found."}</p><Button className="mt-3" onClick={() => window.location.assign("/shipments")} variant="outline">Back to Control Tower</Button></div></main>;

  return <div className="audit-app-shell"><Sidebar collapsed={sidebarCollapsed} mobileOpen={mobileSidebarOpen}><SidebarContent><Link aria-label="METIS Control Tower" className="audit-sidebar-brand" to="/shipments"><img alt="METIS" className="h-9 w-auto object-contain" src="/metis-logo.png" /></Link>{!sidebarCollapsed && <p className="sidebar-overline">WORKSPACE</p>}<Link aria-label="Control Tower" className="sidebar-link sidebar-link-active" title={sidebarCollapsed ? "Control Tower" : undefined} to="/shipments"><ArrowLeft aria-hidden="true" className="h-[18px] w-[18px]" />{!sidebarCollapsed && "Control Tower"}</Link>{!sidebarCollapsed && <p className="audit-sidebar-note">Shipment document review stays linked to source files and reviewer history.</p>}<Button aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} className="audit-sidebar-toggle" onClick={toggleSidebar} size="icon" title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} type="button" variant="ghost">{sidebarCollapsed ? <ChevronRight aria-hidden="true" className="h-4 w-4" /> : <ChevronLeft aria-hidden="true" className="h-4 w-4" />}</Button></SidebarContent></Sidebar><div className={`audit-main-column ${sidebarCollapsed ? "audit-main-column-collapsed" : ""}`}><main className="min-h-screen bg-[#F4F6FA] text-slate-900">
    <header className="audit-header"><Button aria-label="Open navigation" className="sidebar-mobile-trigger" onClick={() => setMobileSidebarOpen(true)} size="icon" type="button" variant="ghost"><Menu aria-hidden="true" className="h-4 w-4" /></Button><Link className="back-link" to="/shipments"><ArrowLeft aria-hidden="true" className="h-4 w-4" />Control Tower</Link><div className="min-w-0 flex-1"><h1 className="truncate text-sm font-semibold">{shipment.reference}</h1><p className="text-[11px] text-slate-500">Document audit · {shipment.documents.length} source PDFs</p></div><span className={`semantic-pill ${shipment.latest_check?.passed ? "semantic-ready" : discrepancies.length ? "semantic-critical" : "semantic-warning"}`}>{shipment.latest_check?.passed ? "Verified" : discrepancies.length ? "Mismatch" : "Review required"}</span><Button disabled={checking} onClick={() => void runCheck()} size="small">{checking ? "Checking…" : shipment.latest_check ? "Run check" : "Process Packet"}</Button></header>
    <div className="audit-layout">
      <section aria-label="PDF source viewer" className="pdf-pane">
        <div className="document-tabs">{shipment.documents.map((document) => { const hasMismatch = discrepancies.some((field) => field.failures.some((failure) => failure.documents.includes(document.document_type))); const statusDot = hasMismatch ? "document-dot-critical" : document.latest_extraction?.extractor_used === "none" ? "document-dot-warning" : document.verification_status && Object.values(document.verification_status).length > 0 && Object.values(document.verification_status).every((status) => status === "confirmed") ? "document-dot-ready" : "document-dot-neutral"; return <Button className={document.id === selectedDocumentId ? "document-tab-active" : ""} key={document.id} onClick={() => { setSelectedDocumentId(document.id); setPage(1); setPinnedCitation(null); }} size="small" variant="ghost"><span className={`document-status-dot ${statusDot}`} />{documentTypeLabel(document.document_type)}</Button>; })}</div>
        {selectedDocument && fileUrl ? <>
          <div className="pdf-toolbar"><Button aria-label="Previous PDF page" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))} size="icon" variant="outline"><ChevronLeft className="h-4 w-4" /></Button><label className="flex items-center gap-2 text-xs text-slate-500">Page <Input aria-label="PDF page" className="h-8 w-14 px-2 text-center tabular-nums" max={pageCount || undefined} min={1} onChange={(event) => setPage(Math.max(1, Number(event.currentTarget.value) || 1))} type="number" value={page} /> of <span className="tabular-nums">{pageCount || "—"}</span></label><Button aria-label="Next PDF page" disabled={pageCount > 0 && page >= pageCount} onClick={() => setPage((value) => Math.min(pageCount || value + 1, value + 1))} size="icon" variant="outline"><ChevronRight className="h-4 w-4" /></Button><span className="pdf-toolbar-divider" /><Button aria-label="Zoom out" disabled={zoom <= 0.7} onClick={() => setZoom((value) => Math.max(0.7, value - 0.1))} size="icon" variant="outline"><ZoomOut className="h-4 w-4" /></Button><span className="w-10 text-center text-xs tabular-nums text-slate-500">{Math.round(zoom * 100)}%</span><Button aria-label="Zoom in" disabled={zoom >= 1.6} onClick={() => setZoom((value) => Math.min(1.6, value + 0.1))} size="icon" variant="outline"><ZoomIn className="h-4 w-4" /></Button><Button aria-label="Rotate PDF" onClick={() => setRotation((value) => (value + 90) % 360)} size="icon" variant="outline"><RotateCw className="h-4 w-4" /></Button>{fileUrl && <a className="open-raw-link" href={fileUrl} rel="noreferrer" target="_blank"><ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />Open raw file</a>}</div>
          <div className="pdf-canvas"> <PdfDocument file={{ url: fileUrl }} loading={<div className="p-8 text-sm text-slate-500">Loading source PDF…</div>} onLoadError={(pdfError) => setError(pdfError.message)} onLoadSuccess={({ numPages }) => { setPageCount(numPages); setPage((value) => Math.min(value, numPages)); }} options={{ withCredentials: true }}><Page pageNumber={page} rotate={rotation} scale={zoom} /></PdfDocument></div>
        </> : <div className="pdf-empty"><FileWarning aria-hidden="true" className="h-7 w-7 text-slate-400" /><p>{shipment.documents.length ? "Select a source document." : "No source PDF has been uploaded."}</p></div>}
      </section>

      <section aria-label="Field review and discrepancies" className="review-pane">
        <div className="review-heading"><div><p className="eyebrow">SOURCE-GROUNDED REVIEW</p><h2>Document comparison</h2></div><span className="flex items-center gap-2 text-xs text-stone-500">{pinnedCitation && <Button aria-label={`Jump to page ${pinnedCitation.page}`} className="semantic-pill semantic-transit" onClick={() => setPage(pinnedCitation.page)} size="small" type="button" variant="ghost">Pinned: {pinnedCitation.fieldName.replaceAll("_", " ")} · p.{pinnedCitation.page}</Button>}<span>Rules {shipment.latest_check?.rules_version ?? "not run"}</span></span></div>
        {error && <div className="error-banner mb-4" role="alert">{error}</div>}
        {discrepancies.length > 0 ? <div className="space-y-3"><h3 className="section-label">Discrepancies · {discrepancies.length}</h3>{discrepancies.map((field) => <article className={`discrepancy-card ${focusedDiscrepancy === field.field_name ? "discrepancy-card-focused" : ""}`} key={field.field_name} onFocus={() => setFocusedDiscrepancy(field.field_name)}><div className="flex items-center justify-between"><h4 className="text-sm font-semibold text-slate-900">{field.field_name.replaceAll("_", " ")}</h4><span className="semantic-pill semantic-critical">Mismatch</span></div><div className="mt-2 flex flex-wrap gap-1.5">{Object.entries(field.values).slice(0, 2).map(([sourceType]) => <Button aria-label={`Accept ${documentTypeLabel(sourceType)} value for ${field.field_name}`} className="h-7 px-2 text-[10px]" disabled={submittingField !== null} key={sourceType} onClick={() => void acceptDiscrepancyValue(field.field_name, sourceType)} size="small" variant="outline">Accept {documentTypeLabel(sourceType)}</Button>)}</div><div className="mt-3 grid grid-cols-2 gap-2">{Object.entries(field.values).map(([documentType, value]) => <Button className="source-value-card" key={documentType} onClick={() => { setFocusedDiscrepancy(field.field_name); const document = shipment.documents.find((item) => item.document_type === documentType); if (document) jumpToField(document, field.field_name); }} type="button" variant="ghost"><span>{documentTypeLabel(documentType)}</span><strong className="data-mono">{String(value)}</strong></Button>)}</div>{shipment.documents.filter((document) => Object.hasOwn(field.values, document.document_type)).map((document) => <div className="mt-3 border-t border-red-100 pt-3" key={document.id}><label className="field-label" htmlFor={`override-${document.id}-${field.field_name}`}>Accepted value</label><Input id={`override-${document.id}-${field.field_name}`} onChange={(event) => setEditValues((values) => ({ ...values, [`${document.id}:${field.field_name}`]: event.currentTarget.value }))} value={editValues[`${document.id}:${field.field_name}`] ?? String(field.values[document.document_type])} /><Input aria-label={`Reason for ${field.field_name} override`} className="mt-2" onChange={(event) => setReasons((values) => ({ ...values, [`${document.id}:${field.field_name}`]: event.currentTarget.value }))} placeholder="Reason for override" value={reasons[`${document.id}:${field.field_name}`] ?? ""} /><Button className="mt-2" disabled={submittingField !== null} onClick={() => void submitReview(document, field.field_name, "override")} size="small">{submittingField === `${document.id}:${field.field_name}:override` ? "Saving…" : "Override with reason"}</Button></div>)}</article>)}</div> : <div className="rounded-xl border border-green-200 bg-green-50 p-4"><p className="flex items-center gap-2 text-sm font-semibold text-green-800"><Check aria-hidden="true" className="h-4 w-4" />No document mismatches in the latest check</p></div>}

        {selectedDocument && <div className="field-inspector-toolbar"><div className="field-filter-pills" role="group" aria-label="Filter extracted fields">{(["all", "needs_review", "unconfirmed", "manual"] as const).map((filter) => <Button className={fieldFilter === filter ? "field-filter-active" : "field-filter"} key={filter} onClick={() => setFieldFilter(filter)} size="small" type="button" variant="ghost">{filter === "all" ? "All" : filter === "needs_review" ? "Needs review" : filter === "unconfirmed" ? "Unconfirmed" : "Manual entries"}</Button>)}</div><span className="keyboard-hint">J / K navigate · Enter jump</span></div>}
        <div className="mt-6"><h3 className="section-label">Fields · {selectedDocument ? documentTypeLabel(selectedDocument.document_type) : "Select a document"}</h3>{selectedDocument && <div className="mt-2 space-y-2">{Object.entries(fields).filter(([fieldName, field]) => isFieldVisible(fieldName, field)).map(([fieldName, field]) => { const status = selectedDocument.verification_status?.[fieldName] ?? "unconfirmed"; const actionKey = `${selectedDocument.id}:${fieldName}:confirm`; const value = reviewedValue(selectedDocument, fieldName, field.value); return <article className={`field-review-card ${focusedFieldName === fieldName ? "field-review-card-focused" : ""}`} key={fieldName}><div className="flex items-start justify-between gap-3"><div><h4 className="text-xs font-semibold text-slate-800">{fieldName.replaceAll("_", " ")}</h4><Button className="mt-1 h-auto px-0 py-0 text-left text-sm font-medium text-slate-900 hover:text-indigo-700" onClick={() => jumpToField(selectedDocument, fieldName)} type="button" variant="ghost">{value === null ? "No value extracted" : String(value)}</Button>{field.source_snippet && <p className="mt-1 line-clamp-2 text-[11px] text-slate-500">{field.source_snippet}{field.page_number ? ` · page ${field.page_number}` : ""}</p>}</div><span className={`semantic-pill ${status === "confirmed" ? "semantic-ready" : status === "overridden" ? "semantic-transit" : "semantic-warning"}`}>{status}</span></div><div className="mt-3 flex items-center gap-2"><span className="text-[11px] text-slate-500">Confidence</span><span className="data-mono">{field.confidence === undefined ? "—" : `${Math.round(field.confidence * 100)}%`}</span>{field.page_number && <Button className="source-page-badge" onClick={() => jumpToField(selectedDocument, fieldName)} size="small" type="button" variant="outline">p.{field.page_number} · {Math.round(field.confidence * 100)}%</Button>}{value !== null && <Button className="ml-auto" disabled={submittingField !== null || status === "confirmed"} onClick={() => void submitReview(selectedDocument, fieldName, "confirm")} size="small" variant="outline"><Check aria-hidden="true" className="h-3.5 w-3.5" />{submittingField === actionKey ? "Saving…" : "Confirm"}</Button>}</div>{value === null && <div className="mt-3 space-y-2"><Input aria-label={`Manual value for ${fieldName}`} onChange={(event) => setEditValues((values) => ({ ...values, [`${selectedDocument.id}:${fieldName}`]: event.currentTarget.value }))} placeholder="Enter value from the source PDF" value={editValues[`${selectedDocument.id}:${fieldName}`] ?? ""} /><Input aria-label={`Reason for ${fieldName} correction`} onChange={(event) => setReasons((values) => ({ ...values, [`${selectedDocument.id}:${fieldName}`]: event.currentTarget.value }))} placeholder="Reason for manual entry" value={reasons[`${selectedDocument.id}:${fieldName}`] ?? ""} /><Button disabled={submittingField !== null} onClick={() => void submitReview(selectedDocument, fieldName, "correct")} size="small">Save verified value</Button></div>}</article>; })}</div>}</div>
        <section className="audit-trail" aria-labelledby="audit-trail-heading"><div className="audit-trail-heading"><div><h3 className="section-label" id="audit-trail-heading">Immutable audit trail</h3><p className="mt-1 text-xs text-stone-500">Field reviews recorded against this source document.</p></div><span className="data-mono">{selectedDocument?.field_verifications?.length ?? 0} events</span></div>{selectedDocument?.field_verifications?.length ? <div className="audit-trail-list">{[...selectedDocument.field_verifications].reverse().map((review) => <details className="audit-trail-entry" key={review.id}><summary><span className="data-mono">{new Date(review.reviewed_at).toLocaleString("en-KE", { dateStyle: "short", timeStyle: "short" })}</span><span className="semantic-pill semantic-transit">{review.status}</span><span className="font-medium">{review.field_name.replaceAll("_", " ")}</span></summary><div className="audit-trail-detail"><span>{review.reviewed_by_username ?? "Reviewer"}</span><span className="data-mono">{String(review.extracted_value ?? "—")} → {String(review.verified_value ?? "—")}</span>{review.reason && <p>{review.reason}</p>}</div></details>)}</div> : <p className="audit-trail-empty">No field review events recorded yet.</p>}</section>
      </section>
    </div>
  </main></div>{mobileSidebarOpen && <Button aria-label="Close navigation" className="sidebar-mobile-backdrop" onClick={() => setMobileSidebarOpen(false)} type="button" variant="ghost" />}</div>;
}
