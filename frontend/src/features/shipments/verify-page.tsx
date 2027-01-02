import {
  ArrowLeftRight,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  FileText,
  Flag,
  Loader2,
  Maximize2,
  Plus,
  RotateCcw,
  RotateCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  UploadCloud,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOutletContext } from "react-router-dom";

import { Mono } from "../../components/data/mono";
import { RouteBoundary, loadRoute } from "../../components/layout/route-boundary";
import { StatusPill, type PillTone } from "../../components/data/status-pill";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "../../components/ui/accordion";
import { Alert } from "../../components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { BorderBeam } from "../../components/ui/border-beam";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import {
  ApiError,
  addManualField,
  deleteDocument,
  flagDiscrepancyPattern,
  getDiscrepancyRecommendation,
  markDocumentLayout,
  resolveDiscrepancy,
  reviewField,
  runComplianceCheck,
} from "../../lib/api";
import { useToast } from "../../components/ui/toast";
import { invalidateShipmentList } from "../../lib/shipment-list-store";
import { useOptionalTriageSummary } from "../../lib/summary-store";
import type {
  Discrepancy,
  DiscrepancyRecommendation,
  FieldVerification,
  ShipmentDocument,
} from "../../lib/types";
import { documentTypeLabel, formatTimestamp } from "../../lib/utils";
import type { ShipmentFileContext } from "./shipment-file-shell";

// pdf.js arrives on demand: a viewer that cannot start must not take the
// audit screen with it (see components/pdf/source-pdf.tsx).
const SourcePdf = lazy(() =>
  loadRoute(() => import("../../components/pdf/source-pdf"), "PDF viewer"),
);

type FieldFilter = "all" | "needs_review" | "unconfirmed" | "manual";

/** The three-state contract, per conflict, for the copilot's answer. */
type RecommendationState =
  | { status: "loading" }
  | { status: "ready"; data: DiscrepancyRecommendation }
  | { status: "error"; message: string };

const ZOOM_STEPS = [0.75, 1, 1.25, 1.5];
const LOW_CONFIDENCE = 0.6;

/** Lowercase nouns for the layout badge, singular and plural side by side so
 * "1 prior invoice" and "6 prior invoices" both read correctly. */
const LAYOUT_NOUNS: Record<string, { singular: string; plural: string }> = {
  commercial_invoice: { singular: "invoice", plural: "invoices" },
  freight_invoice: { singular: "freight invoice", plural: "freight invoices" },
  bill_of_lading: { singular: "bill of lading", plural: "bills of lading" },
  airway_bill: { singular: "airway bill", plural: "airway bills" },
  packing_list: { singular: "packing list", plural: "packing lists" },
  export_declaration: { singular: "export declaration", plural: "export declarations" },
  certificate_of_origin: {
    singular: "certificate of origin",
    plural: "certificates of origin",
  },
  insurance_certificate: {
    singular: "insurance certificate",
    plural: "insurance certificates",
  },
  idf_permit: { singular: "IDF permit", plural: "IDF permits" },
};

function layoutNoun(documentType: string, count: number): string {
  const entry = LAYOUT_NOUNS[documentType];
  if (!entry) return documentType.replaceAll("_", " ");
  return count === 1 ? entry.singular : entry.plural;
}

const RULE_LABELS: Record<string, string> = {
  gross_weight_mismatch: "WEIGHT MISMATCH · KG",
  declared_value_mismatch: "TOTAL VALUE MISMATCH",
  declared_currency_mismatch: "CURRENCY CONFLICT",
  incoterm_mismatch: "INCOTERMS MISMATCH",
  package_count_mismatch: "PACKAGE COUNT MISMATCH",
  missing_document: "MISSING DOCUMENT",
  missing_transport_document: "MISSING TRANSPORT DOCUMENT",
  missing_field: "MISSING FIELD",
  field_missing: "MISSING FIELD",
  missing_weight_unit: "MISSING WEIGHT UNIT",
  hs_code_invalid: "HS CODE INVALID",
  invoice_reference_missing: "INVOICE REFERENCE MISSING",
  mismatch: "FIELD MISMATCH",
  field_mismatch: "FIELD MISMATCH",
};

function ruleLabel(discrepancy: Discrepancy): string {
  const known = RULE_LABELS[discrepancy.code];
  const field = discrepancy.field_name.replaceAll("_", " ").toUpperCase();
  if (known) {
    // A generic field mismatch still needs the field it was raised on.
    return discrepancy.code === "mismatch" || discrepancy.code === "field_mismatch"
      ? `${field} ${known}`
      : known;
  }
  return `${discrepancy.code.replaceAll("_", " ").toUpperCase()}${field ? ` · ${field}` : ""}`;
}

function latestReview(document: ShipmentDocument, fieldName: string): FieldVerification | null {
  const reviews = (document.field_verifications ?? []).filter(
    (review) => review.field_name === fieldName,
  );
  if (!reviews.length) return null;
  // The newest review event wins, regardless of payload order: pick by
  // reviewed_at, breaking ties on id. Taking the array's last element would
  // silently fall back to an older event (often the extracted value a
  // confirm recorded) if the list ever arrives newest-first.
  return reviews.reduce((newest, review) => {
    const reviewTime = Date.parse(review.reviewed_at ?? "");
    const newestTime = Date.parse(newest.reviewed_at ?? "");
    if (Number.isNaN(reviewTime)) return newest;
    if (Number.isNaN(newestTime) || reviewTime > newestTime) return review;
    if (reviewTime === newestTime && review.id > newest.id) return review;
    return newest;
  }, reviews[0] as FieldVerification);
}

function verificationStatus(document: ShipmentDocument, fieldName: string): string {
  return (
    latestReview(document, fieldName)?.status ??
    document.verification_status?.[fieldName] ??
    "unconfirmed"
  );
}

function statusTone(status: string): PillTone {
  if (status === "confirmed") return "emerald";
  if (status === "overridden") return "red";
  if (status === "manual") return "indigo";
  return "amber";
}

function statusLabel(status: string): string {
  if (status === "confirmed") return "Confirmed";
  if (status === "corrected") return "Corrected";
  if (status === "overridden") return "Overridden";
  if (status === "manual") return "Manual";
  return "Unconfirmed";
}

/** 50/50 workbench: the source PDF on the left, the audit verdict on the right. */
export function VerifyPage() {
  const { shipment, status, refresh, openUpload, preflightFocus } =
    useOutletContext<ShipmentFileContext>();
  const summary = useOptionalTriageSummary();
  const [selectedDocumentId, setSelectedDocumentId] = useState<number | null>(
    shipment.documents[0]?.id ?? null,
  );
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [fitWidth, setFitWidth] = useState<number | null>(null);
  const [pinned, setPinned] = useState<{ field: string; page: number } | null>(null);
  const [fieldFilter, setFieldFilter] = useState<FieldFilter>("all");
  const [selectedField, setSelectedField] = useState(0);
  const [focusedDiscrepancy, setFocusedDiscrepancy] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * Failure reported by the source viewer, tagged with the document it belongs
   * to. Tagging beats clearing on a document switch: a viewer that fails during
   * the same commit it mounts would otherwise have its message wiped by the
   * reset, and the pane would be blank again.
   */
  const [viewerFailure, setViewerFailure] = useState<{
    documentId: number;
    message: string;
  } | null>(null);
  /** Bumped by "try again" so a stuck viewer is actually re-created. */
  const [viewerAttempt, setViewerAttempt] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [editUnit, setEditUnit] = useState("");
  const [editReason, setEditReason] = useState("");
  const [overrideReason, setOverrideReason] = useState<Record<string, string>>({});
  const [overrideOpen, setOverrideOpen] = useState<string | null>(null);
  /**
   * One recommendation per open conflict. It is fetched rather than derived:
   * the pattern library lives on the server, and a card that guesses what the
   * copilot would say is worse than one that waits for it.
   */
  const [recommendations, setRecommendations] = useState<
    Record<string, RecommendationState>
  >({});
  const [recommendationNonce, setRecommendationNonce] = useState(0);
  const [whyOpen, setWhyOpen] = useState<string | null>(null);
  const [flagTarget, setFlagTarget] = useState<string | null>(null);
  const [flagDocument, setFlagDocument] = useState("");
  const [flagNote, setFlagNote] = useState("");
  const { pushToast } = useToast();
  const [documentToDelete, setDocumentToDelete] = useState<ShipmentDocument | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [markingLayout, setMarkingLayout] = useState(false);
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

  /** Only the failure of the document on screen deserves the pane. */
  const viewerError =
    selectedDocument && viewerFailure?.documentId === selectedDocument.id
      ? viewerFailure.message
      : null;

  const fields = useMemo(
    () => Object.entries(selectedDocument?.latest_extraction?.fields ?? {}),
    [selectedDocument],
  );

  const discrepancies = useMemo(() => status?.discrepancies ?? [], [status]);
  const openDiscrepancies = useMemo(
    () => discrepancies.filter((item) => item.unresolved),
    [discrepancies],
  );
  const resolvedDiscrepancies = useMemo(
    () => discrepancies.filter((item) => !item.unresolved),
    [discrepancies],
  );

  const filteredFields = useMemo(() => {
    if (!selectedDocument) return [];
    return fields.filter(([fieldName, field]) => {
      const verification = verificationStatus(selectedDocument, fieldName);
      if (fieldFilter === "unconfirmed") return verification === "unconfirmed";
      if (fieldFilter === "manual") return verification === "manual";
      if (fieldFilter === "needs_review") {
        return verification === "unconfirmed" || field.value === null || field.confidence < LOW_CONFIDENCE;
      }
      return true;
    });
  }, [fieldFilter, fields, selectedDocument]);

  const jumpTo = useCallback((documentId: number, fieldName: string, pageNumber: number | null) => {
    setSelectedDocumentId(documentId);
    if (pageNumber && pageNumber >= 1) {
      setPage(pageNumber);
      setPinned({ field: fieldName, page: pageNumber });
    }
  }, []);

  /**
   * A pre-flight row asked for a page. The viewer moves to that document and
   * page, and the field the check cited is selected so the audit pane shows the
   * same value the report quoted.
   */
  useEffect(() => {
    if (!preflightFocus) return;
    const document = shipment.documents.find(
      (candidate) => candidate.document_type === preflightFocus.documentType,
    );
    if (!document) return;
    jumpTo(document.id, preflightFocus.fieldName, preflightFocus.pageNumber);
    const names = Object.keys(document.latest_extraction?.fields ?? {});
    const index = names.indexOf(preflightFocus.fieldName);
    if (index >= 0) {
      setFieldFilter("all");
      setSelectedField(index);
    }
  }, [preflightFocus, shipment.documents, jumpTo]);

  const handleDocumentLoaded = useCallback((numPages: number) => {
    setPageCount(numPages);
    setPage((value) => Math.min(value, numPages));
  }, []);

  const confirmField = useCallback(async (fieldName: string) => {
    if (!selectedDocument) return;
    setBusy(`confirm:${fieldName}`);
    setError(null);
    try {
      await reviewField(selectedDocument.id, fieldName, "confirm");
      await refresh();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not confirm the field.");
    } finally {
      setBusy(null);
    }
  }, [refresh, selectedDocument]);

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
      await refresh();
      setEditing(null);
      setEditReason("");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not save the field.");
    } finally {
      setBusy(null);
    }
  }

  /**
   * Remove the document chosen for deletion, whether it is on screen or not.
   *
   * Deleting evidence changes the packet the audit was run against, so the
   * report is re-run afterwards: a workbench that still cites a file the clerk
   * just deleted is worse than one that takes a second longer. A failed
   * re-audit never hides the deletion that already happened.
   */
  /**
   * Teach the layout library from the document on screen. Only offered when
   * the extraction is unsure (below the review confidence floor) and no
   * layout carried it; the server refuses documents it cannot attribute to
   * a supplier, and says why, rather than learning from a guess.
   */
  async function markAsSupplierLayout() {
    if (!selectedDocument) return;
    setMarkingLayout(true);
    try {
      const layout = await markDocumentLayout(selectedDocument.id);
      pushToast({
        description: `${layout.supplier_name} · ${layout.document_type_label} · ${layout.sample_count} sample(s) counted.`,
        title: "Supplier layout marked",
      });
      refresh();
    } catch (requestError) {
      pushToast({
        description:
          requestError instanceof Error
            ? requestError.message
            : "This document could not be marked as a supplier layout.",
        title: "Could not mark layout",
        tone: "error",
      });
    } finally {
      setMarkingLayout(false);
    }
  }

  async function removeDocument() {
    if (!documentToDelete) return;
    const removedId = documentToDelete.id;
    const removedLabel = documentTypeLabel(documentToDelete.document_type);
    const removedSelected = selectedDocument?.id === removedId;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteDocument(removedId);
      setDocumentToDelete(null);
      if (removedSelected) {
        const remaining = shipment.documents.filter((document) => document.id !== removedId);
        setSelectedDocumentId(remaining[0]?.id ?? null);
        setPage(1);
        setPageCount(0);
        setPinned(null);
        setViewerFailure(null);
      }
      pushToast({
        title: "Document deleted",
        description: `${removedLabel} has been removed. The audit is being re-run against the documents that remain.`,
      });
      await refresh();
      try {
        await runComplianceCheck(shipment.id);
        await refresh();
      } catch {
        pushToast({
          description:
            "The document is gone, but the audit could not be re-run. Use Re-audit in the header.",
          title: "Audit not re-run",
          tone: "error",
        });
      }
      await summary?.invalidateSummary();
      await invalidateShipmentList();
    } catch (requestError) {
      const message =
        requestError instanceof Error
          ? requestError.message
          : `Could not delete the ${removedLabel.toLowerCase()}.`;
      const status = requestError instanceof ApiError ? requestError.status : null;
      if (status === 403) {
        pushToast({
          title: "You do not have permission to delete this document",
          tone: "error",
        });
      } else if (status === 409) {
        pushToast({
          description: message,
          title: "Document locked",
          tone: "error",
        });
        setDeleteError(message);
      } else {
        setDeleteError(message);
      }
    } finally {
      setDeleting(false);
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

  async function resolve(
    discrepancy: Discrepancy,
    action: "accept_source_a" | "accept_source_b" | "override",
  ) {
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
      setOverrideOpen(null);
      refresh();
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Could not record the resolution.",
      );
    } finally {
      setBusy(null);
    }
  }

  /** Conflicts the copilot can speak to: resolvable, and exactly two sources. */
  const recommendationKeys = useMemo(
    () =>
      openDiscrepancies
        .filter((discrepancy) => discrepancy.resolvable && discrepancy.documents.length === 2)
        .map((discrepancy) => discrepancy.finding_key),
    [openDiscrepancies],
  );
  const recommendationKeySignature = recommendationKeys.join("|");

  useEffect(() => {
    if (!recommendationKeySignature) return;
    const controller = new AbortController();
    const keys = recommendationKeySignature.split("|");
    setRecommendations((current) => {
      const next: Record<string, RecommendationState> = {};
      for (const key of keys) next[key] = current[key] ?? { status: "loading" };
      return next;
    });
    for (const key of keys) {
      getDiscrepancyRecommendation(shipment.id, key, controller.signal)
        .then((data) => {
          if (controller.signal.aborted) return;
          setRecommendations((current) => ({ ...current, [key]: { status: "ready", data } }));
        })
        .catch((requestError: unknown) => {
          if (controller.signal.aborted) return;
          setRecommendations((current) => ({
            ...current,
            [key]: {
              status: "error",
              message:
                requestError instanceof Error
                  ? requestError.message
                  : "Could not load the recommendation.",
            },
          }));
        });
    }
    return () => controller.abort();
  }, [recommendationKeySignature, recommendationNonce, shipment.id]);

  async function acceptRecommended(discrepancy: Discrepancy) {
    setBusy(`resolve:${discrepancy.finding_key}`);
    setError(null);
    try {
      const result = (await resolveDiscrepancy(shipment.id, discrepancy.finding_key, {
        accept: "recommended",
      })) as { resolution?: { accepted_document?: string } };
      const accepted = result?.resolution?.accepted_document;
      pushToast({
        title: accepted
          ? `Accepted ${documentTypeLabel(accepted)} as recommended`
          : "Recommendation accepted",
        description: "The decision is on the audit trail with the copilot's reasoning.",
      });
      refresh();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Could not accept the recommendation.",
      );
    } finally {
      setBusy(null);
    }
  }

  function openFlagPanel(discrepancy: Discrepancy) {
    const recommendation = recommendations[discrepancy.finding_key];
    const recommended =
      recommendation?.status === "ready"
        ? recommendation.data.recommended_document_type
        : null;
    // The clerk is flagging because they disagree, so start on the other side;
    // with no recommendation there is nothing to disagree with yet.
    const suggestion =
      discrepancy.documents.find((document) => document !== recommended) ??
      discrepancy.documents[0] ??
      "";
    setFlagTarget(discrepancy.finding_key);
    setFlagDocument(suggestion);
    setFlagNote("");
  }

  async function submitFlag(discrepancy: Discrepancy) {
    if (!flagDocument) return;
    setBusy(`flag:${discrepancy.finding_key}`);
    setError(null);
    try {
      const result = await flagDiscrepancyPattern(shipment.id, discrepancy.finding_key, {
        correct_document_type: flagDocument,
        ...(flagNote.trim() ? { note: flagNote.trim() } : {}),
      });
      setFlagTarget(null);
      setFlagNote("");
      setRecommendations((current) => ({
        ...current,
        [discrepancy.finding_key]: { status: "ready", data: result.recommendation },
      }));
      pushToast({
        title: `Pattern recorded: ${documentTypeLabel(flagDocument)}`,
        description: `${result.pattern_entry.sample_count} recorded decision${
          result.pattern_entry.sample_count === 1 ? "" : "s"
        } now favour it for this field.`,
      });
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Could not record the pattern.",
      );
    } finally {
      setBusy(null);
    }
  }

  // J / K move the inspector selection; Enter confirms the selected field.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (target?.isContentEditable) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "j") {
        event.preventDefault();
        setSelectedField((current) => Math.min(filteredFields.length - 1, current + 1));
      } else if (key === "k") {
        event.preventDefault();
        setSelectedField((current) => Math.max(0, current - 1));
      } else if (event.key === "Enter" && filteredFields[selectedField]) {
        const [fieldName] = filteredFields[selectedField]!;
        if (!selectedDocument || editing === fieldName) return;
        if (verificationStatus(selectedDocument, fieldName) !== "confirmed") {
          event.preventDefault();
          void confirmField(fieldName);
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmField, editing, filteredFields, selectedDocument, selectedField]);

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
    for (const discrepancy of discrepancies) {
      if (!discrepancy.resolution) continue;
      events.push({
        key: `resolution-${discrepancy.resolution.id}`,
        at: discrepancy.resolution.resolved_at,
        actor: discrepancy.resolution.resolved_by_username ?? "system",
        action: discrepancy.resolution.resolution_action,
        subject: `${discrepancy.field_name.replaceAll("_", " ")} · ${discrepancy.finding_key.slice(0, 8)}`,
        change: discrepancy.resolution.accepted_document
          ? `accepted ${documentTypeLabel(discrepancy.resolution.accepted_document)}`
          : "manual override",
        reason: discrepancy.resolution.reason,
      });
    }
    for (const deletion of shipment.document_deletions ?? []) {
      events.push({
        key: `deletion-${deletion.document_id}`,
        at: deletion.deleted_at,
        actor: deletion.deleted_by_username ?? "system",
        action: "deleted",
        subject: `${deletion.document_type_label} · ${deletion.original_filename}`,
        change: "file removed from the packet",
        reason: "",
      });
    }
    return events.sort((left, right) => right.at.localeCompare(left.at));
  }, [discrepancies, shipment.documents, shipment.document_deletions]);

  /**
   * Evidence can be withdrawn only while the packet is still being prepared.
   * The server enforces the same rule; disabling the control says why first.
   */
  const canDelete =
    shipment.clearance_stage === "packet_received" || shipment.clearance_stage === "verified";

  /** First unresolved card wears the beam until the reviewer focuses another. */
  const beamKey = focusedDiscrepancy ?? openDiscrepancies[0]?.finding_key ?? null;

  return (
    <div className="grid grid-cols-1 overflow-hidden lg:h-[calc(100vh-148px)] lg:grid-cols-2">
      {/* ------------------------------------------------ Left: source anchor */}
      <section
        aria-label="Source document"
        className="flex min-h-[70vh] flex-col border-b border-stone-200 lg:min-h-0 lg:border-b-0 lg:border-r"
      >
        <div className="flex items-center gap-1 overflow-x-auto border-b border-stone-200 bg-stone-100 px-2 py-1.5">
          {shipment.documents.map((document) => {
            const active = document.id === selectedDocumentId;
            const hasDiscrepancy = openDiscrepancies.some((item) =>
              item.documents.includes(document.document_type),
            );
            const unreadable =
              shipment.audit_status.unextractable_document_types.includes(document.document_type) ||
              (document.latest_extraction
                ? document.latest_extraction.extractor_used !== "llm" &&
                  document.latest_extraction.extractor_used !== "manual"
                : false);
            const dot = hasDiscrepancy
              ? "bg-red-500"
              : unreadable
                ? "bg-amber-500"
                : "bg-emerald-500";
            return (
              <div
                className={[
                  "group inline-flex shrink-0 items-center rounded-md transition-colors",
                  active
                    ? "bg-white text-stone-900 shadow-[0_1px_2px_rgba(28,25,23,0.06)] ring-1 ring-stone-200"
                    : "text-stone-600 hover:bg-white/70 hover:text-stone-900",
                ].join(" ")}
                key={document.id}
              >
                <button
                  aria-pressed={active}
                  className="inline-flex items-center gap-1.5 rounded-l-md py-1 pl-2 pr-1 text-[11px] font-medium"
                  onClick={() => {
                    setSelectedDocumentId(document.id);
                    setPage(1);
                    setPinned(null);
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key.toLowerCase() === "d" &&
                      !event.metaKey &&
                      !event.ctrlKey &&
                      !event.altKey &&
                      canDelete &&
                      !deleting
                    ) {
                      event.preventDefault();
                      event.stopPropagation();
                      setDeleteError(null);
                      setDocumentToDelete(document);
                    }
                  }}
                  title={`${documentTypeLabel(document.document_type)} · ${document.original_filename}`}
                  type="button"
                >
                  <span aria-hidden="true" className={["size-1.5 rounded-full", dot].join(" ")} />
                  {documentTypeLabel(document.document_type)}
                </button>
                <button
                  aria-label={`Delete ${documentTypeLabel(document.document_type)} document ${document.original_filename}`}
                  className={[
                    "mr-1 inline-flex size-6 items-center justify-center rounded-md transition-all focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 group-focus-within:opacity-100 group-hover:opacity-100",
                    canDelete
                      ? "text-stone-400 opacity-0 hover:bg-red-50 hover:text-red-700"
                      : "cursor-not-allowed text-stone-300 opacity-0",
                  ].join(" ")}
                  disabled={!canDelete || deleting}
                  onClick={(event) => {
                    event.stopPropagation();
                    setDeleteError(null);
                    setDocumentToDelete(document);
                  }}
                  title={
                    canDelete
                      ? `Delete ${document.original_filename}`
                      : "A lodged entry keeps its source documents"
                  }
                  type="button"
                >
                  <Trash2 aria-hidden="true" className="size-3.5" />
                </button>
              </div>
            );
          })}
          {shipment.documents.length === 0 ? (
            <span className="px-2 py-1 text-[11px] text-stone-500">No documents filed</span>
          ) : null}
        </div>

        {selectedDocument ? (
          <>
            {/* The selected document's layout provenance: the layout that
                read it, or the offer to teach one when the extraction is
                unsure and no layout exists yet. The switcher above already
                names the file, so this row carries only the layout fact. */}
            <div className="flex flex-wrap items-center gap-2 border-b border-stone-200 bg-white px-3 py-1.5">
              {selectedDocument.latest_extraction?.supplier_layout ? (
                <span className="inline-flex items-center rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-800">
                  This layout matches{" "}
                  {selectedDocument.latest_extraction.supplier_layout.sample_count} prior{" "}
                  {layoutNoun(
                    selectedDocument.document_type,
                    selectedDocument.latest_extraction.supplier_layout.sample_count,
                  )}{" "}
                  from {selectedDocument.latest_extraction.supplier_layout.supplier_name}
                </span>
              ) : selectedDocument.latest_extraction?.needs_review ? (
                <Button
                  disabled={markingLayout}
                  onClick={() => void markAsSupplierLayout()}
                  size="xs"
                  variant="outline"
                >
                  {markingLayout ? (
                    <Loader2 aria-hidden="true" className="animate-spin" />
                  ) : null}
                  Mark as new supplier layout
                </Button>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-0.5 border-b border-stone-200 bg-white px-3 py-1.5">
              <Button
                aria-label="Previous page"
                disabled={page <= 1}
                onClick={() => setPage((value) => Math.max(1, value - 1))}
                size="icon-xs"
                variant="ghost"
              >
                <ChevronLeft aria-hidden="true" />
              </Button>
              <span className="px-1 font-mono text-[11px] tabular-nums text-stone-600">
                Page {page} of {pageCount || "—"}
              </span>
              <Button
                aria-label="Next page"
                disabled={pageCount > 0 && page >= pageCount}
                onClick={() => setPage((value) => Math.min(pageCount || value + 1, value + 1))}
                size="icon-xs"
                variant="ghost"
              >
                <ChevronRight aria-hidden="true" />
              </Button>
              <span aria-hidden="true" className="mx-1 h-4 w-px bg-stone-200" />
              <Button
                aria-label="Zoom out"
                disabled={zoom <= ZOOM_STEPS[0]! && fitWidth === null}
                onClick={() => {
                  setFitWidth(null);
                  setZoom((value) => Math.max(ZOOM_STEPS[0]!, value - 0.25));
                }}
                size="icon-xs"
                variant="ghost"
              >
                <ZoomOut aria-hidden="true" />
              </Button>
              <span className="w-9 text-center font-mono text-[11px] tabular-nums text-stone-500">
                {fitWidth ? "Fit" : `${Math.round(zoom * 100)}%`}
              </span>
              <Button
                aria-label="Zoom in"
                disabled={zoom >= ZOOM_STEPS[3]! && fitWidth === null}
                onClick={() => {
                  setFitWidth(null);
                  setZoom((value) => Math.min(ZOOM_STEPS[3]!, value + 0.25));
                }}
                size="icon-xs"
                variant="ghost"
              >
                <ZoomIn aria-hidden="true" />
              </Button>
              <Button
                aria-label="Fit width"
                onClick={() => {
                  const width = canvasRef.current?.clientWidth ?? 0;
                  if (width > 0) {
                    setFitWidth(width - 32);
                    setZoom(1);
                  }
                }}
                size="icon-xs"
                variant="ghost"
              >
                <Maximize2 aria-hidden="true" />
              </Button>
              <Button
                aria-label="Rotate 90 degrees"
                onClick={() => setRotation((value) => (value + 90) % 360)}
                size="icon-xs"
                variant="ghost"
              >
                <RotateCw aria-hidden="true" />
              </Button>
              <Button
                aria-label="Reset rotation"
                disabled={rotation === 0}
                onClick={() => setRotation(0)}
                size="icon-xs"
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
                <FileText aria-hidden="true" className="size-3.5" />
                Open Raw File
              </a>
              <span aria-hidden="true" className="mx-1 h-4 w-px bg-stone-200" />
              {/* A lodged entry keeps its evidence: the server refuses too, so the
                  control is disabled rather than left to fail. */}
              <Button
                aria-label={`Delete ${documentTypeLabel(selectedDocument.document_type)}`}
                className={
                  canDelete ? "text-stone-500 hover:text-red-700" : "text-stone-300"
                }
                disabled={!canDelete}
                onClick={() => {
                  setDeleteError(null);
                  setDocumentToDelete(selectedDocument);
                }}
                size="icon-xs"
                title={
                  canDelete
                    ? "Delete this document"
                    : "A lodged entry keeps its source documents"
                }
                variant="ghost"
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </div>

            {pinned ? (
              <div className="border-b border-stone-200 bg-white px-3 py-1">
                <button
                  className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold tracking-tight text-indigo-800 transition-colors hover:bg-indigo-100"
                  onClick={() => setPage(pinned.page)}
                  type="button"
                >
                  Pinned: {pinned.field.replaceAll("_", " ")} · Page {pinned.page}
                </button>
              </div>
            ) : null}

            <div
              className="pdf-canvas flex flex-1 justify-center overflow-auto bg-stone-200/70 p-4"
              ref={canvasRef}
            >
              {viewerError ? (
                <div
                  className="m-auto flex max-w-sm flex-col items-center gap-2 text-center"
                  role="alert"
                >
                  <FileText aria-hidden="true" className="size-5 text-stone-400" />
                  <p className="text-[13px] font-semibold text-stone-800">
                    The source PDF could not be displayed
                  </p>
                  <p className="text-[12px] leading-[1.5] text-stone-600">
                    The audit column still works: confirm the fields on the right, or read the
                    file in your own reader. Nothing inside the shipment was lost.
                  </p>
                  <p className="max-w-full overflow-x-auto font-mono text-[11px] text-stone-500">
                    {viewerError}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <Button
                      onClick={() => {
                        setViewerFailure(null);
                        setViewerAttempt((attempt) => attempt + 1);
                      }}
                      size="small"
                      variant="outline"
                    >
                      Try the viewer again
                    </Button>
                    <a
                      className="text-[11px] font-medium text-indigo-700 hover:underline"
                      href={`/api/documents/${selectedDocument.id}/file/`}
                      rel="noreferrer"
                      target="_blank"
                    >
                      Open the raw file
                    </a>
                  </div>
                </div>
              ) : (
                <RouteBoundary
                  childrenUrl={`/api/documents/${selectedDocument.id}/file/`}
                  screen="PDF viewer"
                  variant="pane"
                >
                  <Suspense
                    fallback={
                      <p
                        className="flex items-center gap-2 p-6 text-[12px] text-stone-600"
                        role="status"
                      >
                        <Loader2 aria-hidden="true" className="size-4 animate-spin text-indigo-600" />
                        Preparing the PDF viewer…
                      </p>
                    }
                  >
                    <SourcePdf
                      key={`${selectedDocument.id}:${viewerAttempt}`}
                      onDocumentLoaded={handleDocumentLoaded}
                      onError={(message) =>
                        setViewerFailure({ documentId: selectedDocument.id, message })
                      }
                      page={page}
                      rotate={rotation}
                      scale={zoom}
                      url={`/api/documents/${selectedDocument.id}/file/`}
                      width={fitWidth ?? undefined}
                    />
                  </Suspense>
                </RouteBoundary>
              )}
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 border border-dashed border-stone-300 bg-white/60 p-8 text-center">
            <FileText aria-hidden="true" className="size-5 text-stone-400" />
            <p className="text-[13px] font-semibold text-stone-800">No source document yet</p>
            <p className="max-w-sm text-[12px] text-stone-500">
              File the commercial invoice, packing list, and transport document to start the
              cross-document audit.
            </p>
            <Button onClick={() => openUpload()} size="small" variant="outline">
              <UploadCloud aria-hidden="true" />
              Upload document
            </Button>
          </div>
        )}
      </section>

      {/* ----------------------------------------- Right: discrepancy + fields */}
      <section
        aria-label="Discrepancy and field inspector"
        className="min-h-0 overflow-y-auto bg-stone-50"
      >
        <div className="space-y-3 p-3">
          {error ? (
            <Alert action={<Button onClick={() => setError(null)} size="xs" variant="outline">Dismiss</Button>} title="Action failed" tone="error">
              {error}
            </Alert>
          ) : null}

          {/* Block 1 — cross-document conflicts, pinned first. */}
          <div>
            <div className="mb-2 flex items-center justify-between px-0.5">
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                Cross-document conflicts
              </h2>
              <span className="font-mono text-[10px] tabular-nums text-stone-500">
                {openDiscrepancies.length} open · {resolvedDiscrepancies.length} resolved
              </span>
            </div>

            {openDiscrepancies.length === 0 ? (
              <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2.5">
                <p className="flex items-center gap-1.5 text-[12px] font-semibold text-emerald-900">
                  <ShieldCheck aria-hidden="true" className="size-3.5" />
                  No unresolved cross-document conflict
                </p>
                <p className="mt-0.5 text-[11px] text-emerald-800">
                  {status?.check_run
                    ? `Every field agrees across the packet under ${status.check_run.rules_version}.`
                    : "Run the audit to compare the packet field by field."}
                </p>
              </div>
            ) : (
              openDiscrepancies.map((discrepancy) => {
                const focused = discrepancy.finding_key === beamKey;
                const reason = overrideReason[discrepancy.finding_key] ?? "";
                const entries = Object.entries(discrepancy.values);
                return (
                  <article
                    className={[
                      "relative mb-3 rounded-md border border-red-200 bg-red-50/40 p-3 transition-shadow",
                      focused ? "shadow-[0_1px_2px_rgba(28,25,23,0.06)]" : "",
                    ].join(" ")}
                    key={discrepancy.finding_key}
                    onClick={() => setFocusedDiscrepancy(discrepancy.finding_key)}
                  >
                    {focused ? <BorderBeam duration={7} size={90} /> : null}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusPill tone="red">{ruleLabel(discrepancy)}</StatusPill>
                      {discrepancy.documents.map((documentType) => (
                        <StatusPill key={documentType} tone="neutral">
                          {documentTypeLabel(documentType)}
                        </StatusPill>
                      ))}
                      <span className="ml-auto font-mono text-[10px] tabular-nums text-stone-400">
                        {discrepancy.finding_key.slice(0, 8)}
                      </span>
                    </div>

                    <p className="mt-1.5 text-[12px] leading-[1.4] text-stone-700">
                      {discrepancy.message}
                    </p>

                    <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {entries.map(([documentType, value]) => {
                        const document = shipment.documents.find(
                          (item) => item.document_type === documentType,
                        );
                        const field = document?.latest_extraction?.fields[discrepancy.field_name];
                        const isSourceA = documentType === discrepancy.documents[0];
                        return (
                          <button
                            className="flex flex-col items-start gap-0.5 rounded-md border border-red-200 bg-white px-2 py-1.5 text-left transition-colors hover:border-red-300 hover:bg-red-50"
                            key={documentType}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (!document) return;
                              jumpTo(document.id, discrepancy.field_name, field?.page_number ?? null);
                            }}
                            type="button"
                          >
                            <span className="flex w-full items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                              {documentTypeLabel(documentType)}
                              <span className="font-mono text-[9px] normal-case text-stone-400">
                                {isSourceA ? "Doc A" : "Doc B"}
                              </span>
                            </span>
                            <Mono className="w-full truncate text-[12px] text-red-800">
                              {String(value ?? "—")}
                            </Mono>
                          </button>
                        );
                      })}
                    </div>

                    {discrepancy.resolvable ? (
                      <div className="mt-2 space-y-1.5">
                        {(() => {
                          const state = recommendations[discrepancy.finding_key];
                          const recommendation = state?.status === "ready" ? state.data : null;
                          const recommended = recommendation?.recommended_document_type ?? null;
                          const other = recommended
                            ? discrepancy.documents.find((document) => document !== recommended)
                            : undefined;
                          const flagged = flagTarget === discrepancy.finding_key;
                          return (
                            <>
                              <div className="flex flex-wrap items-center gap-1.5">
                                {recommended ? (
                                  <>
                                    <Button
                                      disabled={busy !== null}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        void acceptRecommended(discrepancy);
                                      }}
                                      size="xs"
                                      variant="primary"
                                    >
                                      {busy === `resolve:${discrepancy.finding_key}` ? (
                                        <Loader2 aria-hidden="true" className="animate-spin" />
                                      ) : (
                                        <Sparkles aria-hidden="true" />
                                      )}
                                      Accept {documentTypeLabel(recommended)} (recommended)
                                    </Button>
                                    <span className="rounded-sm bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-indigo-800 ring-1 ring-indigo-200">
                                      {recommendation?.confidence}
                                    </span>
                                    {other ? (
                                      <Button
                                        disabled={busy !== null}
                                        onClick={(event) => {
                                          event.stopPropagation();
                                          void resolve(
                                            discrepancy,
                                            discrepancy.documents[0] === other
                                              ? "accept_source_a"
                                              : "accept_source_b",
                                          );
                                        }}
                                        size="xs"
                                        variant="outline"
                                      >
                                        <ArrowLeftRight aria-hidden="true" />
                                        Accept {documentTypeLabel(other)}
                                      </Button>
                                    ) : null}
                                  </>
                                ) : (
                                  <>
                                    <Button
                                      disabled={busy !== null}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        void resolve(discrepancy, "accept_source_a");
                                      }}
                                      size="xs"
                                      variant="outline"
                                    >
                                      <ArrowLeftRight aria-hidden="true" />
                                      Accept{" "}
                                      {documentTypeLabel(discrepancy.documents[0] ?? "") || "Doc A"}
                                    </Button>
                                    {discrepancy.documents[1] ? (
                                      <Button
                                        disabled={busy !== null}
                                        onClick={(event) => {
                                          event.stopPropagation();
                                          void resolve(discrepancy, "accept_source_b");
                                        }}
                                        size="xs"
                                        variant="outline"
                                      >
                                        <ArrowLeftRight aria-hidden="true" />
                                        Accept {documentTypeLabel(discrepancy.documents[1])}
                                      </Button>
                                    ) : null}
                                  </>
                                )}
                                <Button
                                  disabled={busy !== null}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setOverrideOpen(
                                      overrideOpen === discrepancy.finding_key
                                        ? null
                                        : discrepancy.finding_key,
                                    );
                                  }}
                                  size="xs"
                                  variant="destructive"
                                >
                                  Override
                                </Button>
                                <Button
                                  disabled={busy !== null}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    if (flagged) {
                                      setFlagTarget(null);
                                    } else {
                                      openFlagPanel(discrepancy);
                                    }
                                  }}
                                  size="xs"
                                  variant="ghost"
                                >
                                  <Flag aria-hidden="true" />
                                  Flag as pattern
                                </Button>
                              </div>

                              {state?.status === "loading" ? (
                                <p
                                  className="flex items-center gap-1 text-[11px] text-stone-500"
                                  role="status"
                                >
                                  <Loader2
                                    aria-hidden="true"
                                    className="size-3 animate-spin text-indigo-600"
                                  />
                                  Checking what this workspace has done before…
                                </p>
                              ) : null}

                              {state?.status === "error" ? (
                                <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-red-800">
                                  Recommendation unavailable: {state.message}
                                  <Button
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      setRecommendationNonce((value) => value + 1);
                                    }}
                                    size="xs"
                                    variant="ghost"
                                  >
                                    Retry
                                  </Button>
                                </p>
                              ) : null}

                              {recommendation && !recommended ? (
                                <p className="text-[11px] font-medium text-stone-600">
                                  No recommendation available — sample count too low.
                                  <span className="ml-1 font-mono text-[10px] tabular-nums text-stone-500">
                                    ({recommendation.sample_count} of {recommendation.min_samples})
                                  </span>
                                </p>
                              ) : null}

                              {recommendation ? (
                                <div onClick={(event) => event.stopPropagation()}>
                                  <button
                                    aria-expanded={whyOpen === discrepancy.finding_key}
                                    className="flex items-center gap-1 rounded-sm text-[11px] font-medium text-indigo-800 transition-colors hover:text-indigo-900"
                                    onClick={() =>
                                      setWhyOpen(
                                        whyOpen === discrepancy.finding_key
                                          ? null
                                          : discrepancy.finding_key,
                                      )
                                    }
                                    type="button"
                                  >
                                    <ChevronDown
                                      aria-hidden="true"
                                      className={[
                                        "size-3 transition-transform",
                                        whyOpen === discrepancy.finding_key ? "rotate-180" : "",
                                      ].join(" ")}
                                    />
                                    Why this recommendation?
                                  </button>
                                  {whyOpen === discrepancy.finding_key ? (
                                    <div className="mt-1 rounded-md border border-indigo-200 bg-indigo-50/60 px-2 py-1.5">
                                      <ul className="list-disc space-y-0.5 pl-4 text-[11px] leading-relaxed text-stone-700">
                                        {recommendation.reasons.map((reason) => (
                                          <li key={reason}>{reason}</li>
                                        ))}
                                      </ul>
                                      <p className="mt-1 border-t border-indigo-200 pt-1 text-[10px] uppercase tracking-wide text-indigo-900">
                                        Weaker document:{" "}
                                        <span className="font-semibold normal-case">
                                          {recommendation.weaker_document
                                            ? documentTypeLabel(recommendation.weaker_document)
                                            : "neither — both pass their own checks"}
                                        </span>
                                      </p>
                                    </div>
                                  ) : null}
                                </div>
                              ) : null}

                              {flagged ? (
                                <div
                                  className="rounded-md border border-stone-300 bg-white p-2"
                                  onClick={(event) => event.stopPropagation()}
                                >
                                  <p className="text-[11px] font-semibold text-stone-800">
                                    Which document is right here?
                                  </p>
                                  <p className="mt-0.5 text-[10px] text-stone-500">
                                    This is recorded as your disagreement and taught to the
                                    pattern library for this importer.
                                  </p>
                                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                                    {discrepancy.documents.map((documentType) => (
                                      <Button
                                        aria-label={`Flag ${documentTypeLabel(
                                          documentType,
                                        )} as correct`}
                                        aria-pressed={flagDocument === documentType}
                                        key={documentType}
                                        onClick={() => setFlagDocument(documentType)}
                                        size="xs"
                                        variant={
                                          flagDocument === documentType ? "primary" : "outline"
                                        }
                                      >
                                        {documentTypeLabel(documentType)}
                                      </Button>
                                    ))}
                                  </div>
                                  <Input
                                    className="mt-1.5"
                                    onChange={(event) => setFlagNote(event.currentTarget.value)}
                                    placeholder="What did you see? (optional)"
                                    value={flagNote}
                                  />
                                  <div className="mt-1.5 flex gap-1.5">
                                    <Button
                                      disabled={busy !== null || !flagDocument}
                                      onClick={() => void submitFlag(discrepancy)}
                                      size="xs"
                                      variant="primary"
                                    >
                                      {busy === `flag:${discrepancy.finding_key}` ? (
                                        <Loader2 aria-hidden="true" className="animate-spin" />
                                      ) : (
                                        <Flag aria-hidden="true" />
                                      )}
                                      Save pattern
                                    </Button>
                                    <Button
                                      onClick={() => setFlagTarget(null)}
                                      size="xs"
                                      variant="ghost"
                                    >
                                      Cancel
                                    </Button>
                                  </div>
                                </div>
                              ) : null}

                              {overrideOpen === discrepancy.finding_key ? (
                                <div
                                  className="rounded-md border border-red-200 bg-white p-2"
                                  onClick={(event) => event.stopPropagation()}
                                >
                                  <Label htmlFor={`override-${discrepancy.finding_key}`}>
                                    Override reason (required)
                                  </Label>
                                  <Input
                                    className="mt-1"
                                    id={`override-${discrepancy.finding_key}`}
                                    onChange={(event) =>
                                      setOverrideReason((current) => ({
                                        ...current,
                                        [discrepancy.finding_key]: event.currentTarget.value,
                                      }))
                                    }
                                    placeholder="Why the reviewer is settling this conflict"
                                    value={reason}
                                  />
                                  <div className="mt-1.5 flex gap-1.5">
                                    <Button
                                      disabled={busy !== null || !reason.trim()}
                                      onClick={() => void resolve(discrepancy, "override")}
                                      size="xs"
                                      variant="destructive"
                                    >
                                      {busy === `resolve:${discrepancy.finding_key}` ? (
                                        <Loader2 aria-hidden="true" className="animate-spin" />
                                      ) : null}
                                      Save Override
                                    </Button>
                                    <Button
                                      onClick={() => setOverrideOpen(null)}
                                      size="xs"
                                      variant="ghost"
                                    >
                                      Cancel
                                    </Button>
                                  </div>
                                </div>
                              ) : null}
                            </>
                          );
                        })()}
                      </div>
                    ) : (
                      <p className="mt-2 text-[11px] text-amber-800">
                        This finding is repaired, not acknowledged: upload or correct the document.
                      </p>
                    )}
                  </article>
                );
              })
            )}

            {resolvedDiscrepancies.length ? (
              <Accordion collapsible type="single">
                <AccordionItem className="rounded-md border border-stone-200 bg-white px-1" value="resolved">
                  <AccordionTrigger>
                    {resolvedDiscrepancies.length} resolved conflict
                    {resolvedDiscrepancies.length === 1 ? "" : "s"}
                  </AccordionTrigger>
                  <AccordionContent>
                    <ul className="space-y-1.5">
                      {resolvedDiscrepancies.map((discrepancy) => (
                        <li className="text-[11px] text-stone-600" key={discrepancy.finding_key}>
                          <span className="font-medium text-stone-800">
                            {discrepancy.field_name.replaceAll("_", " ")}
                          </span>{" "}
                          · {discrepancy.resolution?.resolution_action.replaceAll("_", " ")} ·{" "}
                          {discrepancy.resolution?.resolved_by_username ?? "system"} ·{" "}
                          {discrepancy.resolution
                            ? formatTimestamp(discrepancy.resolution.resolved_at)
                            : ""}
                          {discrepancy.resolution?.reason
                            ? ` · “${discrepancy.resolution.reason}”`
                            : ""}
                        </li>
                      ))}
                    </ul>
                  </AccordionContent>
                </AccordionItem>
              </Accordion>
            ) : null}
          </div>

          {/* Block 2 — extracted and manual fields. */}
          <div className="rounded-md border border-stone-200 bg-white">
            {selectedDocument ? (
              <div className="group flex items-center gap-2 border-b border-stone-200 px-3 py-2">
                <div className="min-w-0">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                    Field Inspector
                  </p>
                  <p className="truncate text-[12px] text-stone-700">
                    {documentTypeLabel(selectedDocument.document_type)} ·{" "}
                    <Mono className="text-[11px] text-stone-500">
                      {selectedDocument.original_filename}
                    </Mono>
                  </p>
                </div>
                <button
                  aria-label={`Delete ${documentTypeLabel(selectedDocument.document_type)} from Field Inspector`}
                  className={[
                    "ml-auto inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-all focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 group-focus-within:opacity-100 group-hover:opacity-100",
                    canDelete
                      ? "text-stone-400 opacity-0 hover:bg-red-50 hover:text-red-700"
                      : "cursor-not-allowed text-stone-300 opacity-0",
                  ].join(" ")}
                  disabled={!canDelete || deleting}
                  onClick={() => {
                    setDeleteError(null);
                    setDocumentToDelete(selectedDocument);
                  }}
                  title={
                    canDelete
                      ? "Delete this document"
                      : "A lodged entry keeps its source documents"
                  }
                  type="button"
                >
                  <Trash2 aria-hidden="true" className="size-3.5" />
                </button>
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-1 border-b border-stone-200 px-2 py-1.5">
              {(
                [
                  ["all", "All"],
                  ["needs_review", "Needs Review"],
                  ["unconfirmed", "Unconfirmed"],
                  ["manual", "Manual Entries"],
                ] as [FieldFilter, string][]
              ).map(([value, label]) => (
                <button
                  aria-pressed={fieldFilter === value}
                  className={[
                    "rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
                    fieldFilter === value
                      ? "bg-indigo-50 text-indigo-800 ring-1 ring-indigo-200"
                      : "text-stone-600 hover:bg-stone-100 hover:text-stone-900",
                  ].join(" ")}
                  key={value}
                  onClick={() => {
                    setFieldFilter(value);
                    setSelectedField(0);
                  }}
                  type="button"
                >
                  {label}
                </button>
              ))}
              <span className="ml-auto hidden font-mono text-[10px] tabular-nums text-stone-400 sm:inline">
                J / K move · Enter confirms
              </span>
              <Button onClick={() => setManualOpen((value) => !value)} size="xs" variant="outline">
                <Plus aria-hidden="true" />
                Add Manual Field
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
                      className="font-mono text-[12px] tabular-nums"
                      id="manual-value"
                      onChange={(event) => setManual({ ...manual, value: event.currentTarget.value })}
                      placeholder="15000.00"
                      value={manual.value}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="manual-unit">Unit</Label>
                    <Input
                      id="manual-unit"
                      onChange={(event) => setManual({ ...manual, unit: event.currentTarget.value })}
                      placeholder="KG"
                      value={manual.unit}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="manual-page">Source page</Label>
                    <Input
                      className="font-mono text-[12px] tabular-nums"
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
                    onChange={(event) => setManual({ ...manual, reason: event.currentTarget.value })}
                    placeholder="Why this value is entered by hand"
                    value={manual.reason}
                  />
                </div>
                <Button disabled={busy !== null} onClick={() => void submitManualField()} size="xs">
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
                  const unit = review?.unit;
                  return (
                    <li
                      className={[
                        "px-2.5 py-2 transition-colors",
                        active ? "border-l-2 border-l-indigo-600 bg-indigo-50/60" : "border-l-2 border-l-transparent",
                      ].join(" ")}
                      key={fieldName}
                      onClick={() => setSelectedField(index)}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-[10px] font-semibold uppercase tracking-wider text-stone-500">
                            {fieldName.replaceAll("_", " ")}
                          </p>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                            <Mono className="text-[12px] font-medium text-stone-900">
                              {value === null || value === "" ? "No value" : String(value)}
                            </Mono>
                            {unit ? (
                              <span className="font-mono text-[10px] uppercase text-stone-500">
                                {unit}
                              </span>
                            ) : null}
                            <button
                              className="inline-flex items-center gap-1 rounded border border-stone-200 bg-stone-50 px-1.5 py-0 font-mono text-[10px] tabular-nums text-stone-600 transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-800 disabled:opacity-50"
                              disabled={!field.page_number || !selectedDocument}
                              onClick={(event) => {
                                event.stopPropagation();
                                if (!selectedDocument) return;
                                jumpTo(selectedDocument.id, fieldName, field.page_number);
                              }}
                              type="button"
                            >
                              p.{field.page_number ?? "—"} ·{" "}
                              {Math.round((field.confidence ?? 0) * 100)}%
                            </button>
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
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void confirmField(fieldName);
                                }}
                                size="xs"
                                variant="outline"
                              >
                                <Check aria-hidden="true" />
                                Confirm
                              </Button>
                            ) : null}
                            <Button
                              onClick={(event) => {
                                event.stopPropagation();
                                setEditing(editing === fieldName ? null : fieldName);
                                setEditValue(String(value ?? ""));
                                setEditUnit("");
                                setEditReason("");
                              }}
                              size="xs"
                              variant="ghost"
                            >
                              Edit
                            </Button>
                          </div>
                        </div>
                      </div>

                      {editing === fieldName ? (
                        <div
                          className="mt-2 space-y-1.5 rounded-md border border-stone-200 bg-white p-2"
                          onClick={(event) => event.stopPropagation()}
                        >
                          <div className="grid grid-cols-2 gap-1.5">
                            <div className="space-y-1">
                              <Label htmlFor={`value-${fieldName}`}>Value</Label>
                              <Input
                                className="font-mono text-[12px] tabular-nums"
                                id={`value-${fieldName}`}
                                onChange={(event) => setEditValue(event.currentTarget.value)}
                                value={editValue}
                              />
                            </div>
                            <div className="space-y-1">
                              <Label htmlFor={`unit-${fieldName}`}>Unit</Label>
                              <Input
                                id={`unit-${fieldName}`}
                                onChange={(event) => setEditUnit(event.currentTarget.value)}
                                placeholder="KG, USD…"
                                value={editUnit}
                              />
                            </div>
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor={`reason-${fieldName}`}>Reason (required)</Label>
                            <Input
                              id={`reason-${fieldName}`}
                              onChange={(event) => setEditReason(event.currentTarget.value)}
                              placeholder="What the source document actually says"
                              value={editReason}
                            />
                          </div>
                          <div className="flex gap-1.5">
                            <Button
                              disabled={busy !== null || !editValue.trim() || !editReason.trim()}
                              onClick={() => void saveField(fieldName, "correct")}
                              size="xs"
                            >
                              {busy === `correct:${fieldName}` ? (
                                <Loader2 aria-hidden="true" className="animate-spin" />
                              ) : null}
                              Save Correction
                            </Button>
                            <Button
                              disabled={busy !== null || !editReason.trim()}
                              onClick={() => void saveField(fieldName, "override")}
                              size="xs"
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

          {/* Block 3 — immutable audit trail. */}
          <div className="rounded-md border border-stone-200 bg-white">
            <div className="flex items-center justify-between border-b border-stone-200 px-3 py-2">
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                Audit trail
              </h2>
              <span className="font-mono text-[10px] tabular-nums text-stone-500">
                {auditEvents.length} event{auditEvents.length === 1 ? "" : "s"}
              </span>
            </div>
            {auditEvents.length === 0 ? (
              <p className="px-3 py-4 text-[12px] text-stone-500">
                No review decision has been recorded yet.
              </p>
            ) : (
              <Accordion collapsible defaultValue="audit-trail" type="single">
                <AccordionItem value="audit-trail">
                  <AccordionTrigger>Review decisions, newest first</AccordionTrigger>
                  <AccordionContent className="space-y-2">
                    {auditEvents.map((event) => (
                      <div className="border-l-2 border-stone-200 pl-2" key={event.key}>
                        <div className="flex flex-wrap items-baseline gap-1.5">
                          <Mono className="text-[10px] text-stone-500">
                            {formatTimestamp(event.at)}
                          </Mono>
                          <span className="text-[11px] font-medium text-stone-800">
                            {event.actor}
                          </span>
                          <StatusPill tone="neutral">
                            {event.action.replaceAll("_", " ")}
                          </StatusPill>
                        </div>
                        <p className="mt-0.5 text-[12px] text-stone-700">{event.subject}</p>
                        <Mono className="block text-[10px] text-stone-500">{event.change}</Mono>
                        {event.reason ? (
                          <p className="text-[11px] text-stone-500">Reason: {event.reason}</p>
                        ) : null}
                      </div>
                    ))}
                  </AccordionContent>
                </AccordionItem>
              </Accordion>
            )}
          </div>
        </div>
      </section>

      <AlertDialog
        onOpenChange={(open) => {
          if (!open && !deleting) {
            setDeleteError(null);
            setDocumentToDelete(null);
          }
        }}
        open={documentToDelete !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this document?</AlertDialogTitle>
            <AlertDialogDescription>
              <Mono className="text-[12px] text-stone-800">
                {documentToDelete?.original_filename ?? "This document"}
              </Mono>{" "}
              and its extracted data will be permanently removed from this shipment. Dependent
              audit results will be marked stale, and the compliance check will be re-run. This
              action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError ? (
            <p
              className="rounded border border-red-200 bg-red-50 px-2 py-1.5 text-[12px] text-red-800"
              role="alert"
            >
              {deleteError}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 text-white hover:bg-red-700 disabled:pointer-events-none disabled:opacity-50"
              disabled={deleting}
              onClick={(event) => {
                event.preventDefault();
                void removeDocument();
              }}
            >
              {deleting ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
              Delete Document
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
