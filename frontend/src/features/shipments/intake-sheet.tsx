import { Check, FileText, Loader2, Pencil, Plus, Trash2, UploadCloud } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { Mono } from "../../components/data/mono";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { DateField } from "../../components/ui/date-field";
import { Input } from "../../components/ui/input";
import { NumberInput } from "../../components/ui/number-input";
import { Label } from "../../components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select";
import { Sheet } from "../../components/ui/sheet";
import {
  addManualField,
  getImporterClients,
  getShipment,
  getShipmentPage,
  ingestShipment,
  reviewField,
  runShipmentCheck,
  updateShipment,
  uploadDocument,
} from "../../lib/api";
import { useToast } from "../../components/ui/toast";
import type {
  DocumentType,
  ExtractedField,
  ImporterClient,
  Shipment,
  ShipmentDocument,
  ShipmentPatchInput,
  TransportMode,
} from "../../lib/types";
import { documentTypeLabel } from "../../lib/utils";

const DOCUMENT_TYPES: DocumentType[] = [
  "commercial_invoice",
  "packing_list",
  "bill_of_lading",
  "airway_bill",
  "export_declaration",
  "certificate_of_origin",
  "insurance_certificate",
  "idf_permit",
  "freight_invoice",
];

const FILENAME_HINTS: [RegExp, DocumentType][] = [
  [/invoice/i, "commercial_invoice"],
  [/packing|weight/i, "packing_list"],
  [/awb|airway/i, "airway_bill"],
  [/bill|lading|bl[-_]/i, "bill_of_lading"],
  [/export|declaration/i, "export_declaration"],
  [/origin|certificate[-_ ]of[-_ ]origin|coo/i, "certificate_of_origin"],
  [/insurance/i, "insurance_certificate"],
  [/idf|permit/i, "idf_permit"],
  [/freight/i, "freight_invoice"],
];

function guessDocumentType(filename: string): DocumentType {
  for (const [pattern, documentType] of FILENAME_HINTS) {
    if (pattern.test(filename)) return documentType;
  }
  return "commercial_invoice";
}

const MAX_DOCUMENTS = 12;

/** Mirror of the server's DOCUMENT_FIELD_MAP (apps/compliance/rules/base.py):
 * the fields each canonical document type can carry into Step 2, including
 * the ones the extractor could not read. */
const FIELD_MAP: Record<DocumentType, string[]> = {
  commercial_invoice: [
    "hs_code", "product_name", "quantity", "unit_price", "value", "currency",
    "weight", "weight_unit", "freight_amount", "shipper_name", "consignee_name",
  ],
  packing_list: ["hs_code", "product_name", "quantity", "weight", "weight_unit", "package_count"],
  bill_of_lading: ["product_name", "weight", "weight_unit", "container_number", "shipper_name", "consignee_name"],
  airway_bill: ["product_name", "weight", "weight_unit", "shipper_name", "consignee_name"],
  export_declaration: ["hs_code", "product_name", "quantity", "weight", "weight_unit", "value", "currency"],
  certificate_of_origin: ["hs_code", "product_name", "origin_country"],
  insurance_certificate: ["insured_value", "currency"],
  idf_permit: ["idf_number", "importer_name"],
  freight_invoice: ["freight_amount", "currency", "prepaid_or_collect"],
};

const FIELD_LABELS: Record<string, string> = {
  hs_code: "HS Code",
  product_name: "Product Name",
  quantity: "Quantity",
  unit_price: "Unit Price",
  value: "Value",
  currency: "Currency",
  weight: "Weight",
  weight_unit: "Weight Unit",
  freight_amount: "Freight Amount",
  shipper_name: "Shipper Name",
  consignee_name: "Consignee Name",
  package_count: "Package Count",
  container_number: "Container Number",
  origin_country: "Origin Country",
  insured_value: "Insured Value",
  idf_number: "IDF Number",
  importer_name: "Importer Name",
  prepaid_or_collect: "Prepaid / Collect",
};

const NUMERIC_FIELDS = new Set([
  "quantity", "unit_price", "value", "weight", "freight_amount", "insured_value", "package_count",
]);

/** Fields more than one document in a packet can carry. */
const SHARED_FIELDS = ["hs_code", "product_name", "value", "currency", "weight"];
const REQUIRED_FIELDS = SHARED_FIELDS;

function fieldLabel(field: string): string {
  return (
    FIELD_LABELS[field] ??
    field.replace(/_/g, " ").replace(/^./, (character) => character.toUpperCase())
  );
}

function parseFieldValue(field: string, raw: string): unknown {
  const trimmed = raw.trim();
  if (NUMERIC_FIELDS.has(field)) {
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : trimmed;
  }
  return trimmed;
}

function confidenceClass(confidence: number): string {
  if (confidence > 0.8) return "border-emerald-200 bg-emerald-50 text-emerald-700";
  if (confidence >= 0.5) return "border-amber-200 bg-amber-50 text-amber-700";
  return "border-red-200 bg-red-50 text-red-700";
}

interface QueuedFile {
  key: string;
  file: File;
  documentType: DocumentType;
}

interface IntakeSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onIngested: (shipment: Shipment) => void;
}

const EMPTY_META = {
  importerName: "",
  importerClient: "",
  reference: "",
  billOrAwb: "",
  transportMode: "" as TransportMode,
  incoterm: "",
  portOfLoading: "",
  portOfDischarge: "",
  ataDate: "",
  freeDays: "",
};

/** Multi-document intake: metadata plus a labelled queue, filed in one request. */
export function IntakeSheet({ open, onOpenChange, onIngested }: IntakeSheetProps) {
  const fileInputId = useId();
  const [meta, setMeta] = useState(EMPTY_META);
  const [queue, setQueue] = useState<QueuedFile[]>([]);
  const [clients, setClients] = useState<ImporterClient[]>([]);
  const [clientsError, setClientsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [matches, setMatches] = useState<Shipment[]>([]);
  const [matchesLoading, setMatchesLoading] = useState(false);
  const [matchesError, setMatchesError] = useState<string | null>(null);
  const [attachTarget, setAttachTarget] = useState<number | null>(null);
  // Step 2 (autofill review): the shipment the Step 1 upload already filed
  // (deferred check), the clerk's edits per "documentId:field", and which
  // queue files have already been uploaded to it (so Back + re-upload does
  // not create a second shipment or duplicate documents).
  const [step, setStep] = useState<1 | 2>(1);
  const [ingested, setIngested] = useState<Shipment | null>(null);
  const [uploadedKeys, setUploadedKeys] = useState<string[]>([]);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const { pushToast } = useToast();

  const documents = ingested?.documents ?? [];

  function extractedField(document: ShipmentDocument, field: string): ExtractedField | undefined {
    return document.latest_extraction?.fields?.[field];
  }

  function documentFields(document: ShipmentDocument): string[] {
    const known = FIELD_MAP[document.document_type] ?? [];
    const present = Object.keys(document.latest_extraction?.fields ?? {});
    return Array.from(new Set([...known, ...present]));
  }

  function extractedText(document: ShipmentDocument, field: string): string {
    const value = extractedField(document, field)?.value;
    return value === null || value === undefined ? "" : String(value);
  }

  function effectiveText(document: ShipmentDocument, field: string): string {
    return edits[`${document.id}:${field}`] ?? extractedText(document, field);
  }

  function isEdited(document: ShipmentDocument, field: string): boolean {
    const edited = edits[`${document.id}:${field}`];
    return edited !== undefined && edited.trim() !== extractedText(document, field);
  }

  function applySharedValue(field: string, text: string) {
    setEdits((current) => {
      const next = { ...current };
      for (const document of documents) {
        if (documentFields(document).includes(field)) {
          next[`${document.id}:${field}`] = text;
        }
      }
      return next;
    });
  }

  function openPreview(documentId: number, page: number) {
    window.open(`/api/documents/${documentId}/file/#page=${page}`, "_blank", "noopener,noreferrer");
  }

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    getImporterClients(controller.signal)
      .then((rows) => {
        setClients(rows);
        setClientsError(null);
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        setClientsError(
          requestError instanceof Error
            ? requestError.message
            : "Could not load importer clients.",
        );
      });
    return () => controller.abort();
  }, [open]);

  // A clerk who is re-sending paperwork for a shipment that already exists should
  // not have to build a second file for it: the B/L or reference typed above is
  // enough to suggest the register's own rows.
  const lookupTerm = (meta.billOrAwb.trim() || meta.reference.trim()).slice(0, 64);

  useEffect(() => {
    if (!open || lookupTerm.length < 4) {
      setMatches([]);
      setMatchesError(null);
      setMatchesLoading(false);
      return;
    }
    const controller = new AbortController();
    setMatchesLoading(true);
    const timer = window.setTimeout(() => {
      getShipmentPage({ search: lookupTerm, page_size: 3 }, controller.signal)
        .then((response) => {
          setMatches(response.results);
          setMatchesError(null);
        })
        .catch((requestError: unknown) => {
          if (controller.signal.aborted) return;
          setMatchesError(
            requestError instanceof Error
              ? requestError.message
              : "Could not search the register.",
          );
        })
        .finally(() => {
          if (!controller.signal.aborted) setMatchesLoading(false);
        });
    }, 350);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [lookupTerm, open]);

  async function attachTo(shipment: Shipment) {
    setError(null);
    if (!queue.length) {
      setError("Add the source PDFs before attaching them to an existing shipment.");
      return;
    }
    setAttachTarget(shipment.id);
    try {
      for (const item of queue) {
        await uploadDocument(shipment.id, {
          document_type: item.documentType,
          file: item.file,
        });
      }
      reset();
      onOpenChange(false);
      onIngested(shipment);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Could not attach the documents to that shipment.",
      );
    } finally {
      setAttachTarget(null);
    }
  }

  function reset() {
    setMeta(EMPTY_META);
    setQueue([]);
    setError(null);
    setSubmitting(false);
    setStep(1);
    setIngested(null);
    setUploadedKeys([]);
    setEdits({});
    setEditingKey(null);
    setApproving(false);
  }

  function addFiles(fileList: FileList | null) {
    if (!fileList?.length) return;
    const room = MAX_DOCUMENTS - queue.length;
    if (room <= 0) {
      setError(`A packet holds at most ${MAX_DOCUMENTS} documents. Remove one to add another.`);
      return;
    }
    const chosen = Array.from(fileList).slice(0, room);
    if (chosen.length < fileList.length) {
      setError(`Only ${room} more document${room === 1 ? "" : "s"} fit in this packet.`);
    }
    const additions = chosen.map((file, index) => ({
      key: `${file.name}-${file.size}-${Date.now()}-${index}`,
      file,
      documentType: guessDocumentType(file.name),
    }));
    setQueue((current) => [...current, ...additions]);
  }

  async function submit() {
    setError(null);
    if (!meta.importerName.trim()) {
      setError("Enter the importer name before creating the packet.");
      return;
    }
    if (!queue.length) {
      setError("Add at least one source PDF to create the packet.");
      return;
    }
    setSubmitting(true);
    try {
      // Back from Step 2 then re-uploading must not file a second packet:
      // upload only the not-yet-uploaded queue files to the shipment the
      // first upload created, refresh it, and reopen the review.
      if (ingested) {
        const pending = queue.filter((item) => !uploadedKeys.includes(item.key));
        for (const item of pending) {
          await uploadDocument(ingested.id, {
            document_type: item.documentType,
            file: item.file,
          });
        }
        if (pending.length) {
          setUploadedKeys((current) => [...current, ...pending.map((item) => item.key)]);
        }
        setIngested(await getShipment(ingested.id));
        setStep(2);
        return;
      }
      const response = await ingestShipment({
        importer_name: meta.importerName.trim(),
        importer_client: meta.importerClient ? Number(meta.importerClient) : null,
        reference: meta.reference.trim() || undefined,
        bill_or_awb_number: meta.billOrAwb.trim() || undefined,
        defer_check: true,
        transport_mode: meta.transportMode || undefined,
        incoterm: meta.incoterm.trim().toUpperCase() || undefined,
        port_of_loading: meta.portOfLoading.trim().toUpperCase() || undefined,
        port_of_discharge: meta.portOfDischarge.trim().toUpperCase() || undefined,
        ata_date: meta.ataDate || undefined,
        free_days_allowed: meta.freeDays ? Number(meta.freeDays) : null,
        documents: queue.map((item) => ({
          document_type: item.documentType,
          file: item.file,
        })),
      });
      // Filed, extracted, but not audited yet: Step 2 reviews the autofill
      // and approval runs the check. The queue and edits stay in state so
      // Back returns to Step 1 without losing anything.
      setIngested(response.shipment);
      setUploadedKeys(queue.map((item) => item.key));
      setEdits({});
      setEditingKey(null);
      setStep(2);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Could not create the shipment packet.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  /**
   * Approve the autofill: save shipment-metadata corrections (PATCH
   * /api/shipments/{id}/), then per-document field corrections, then run the
   * deferred ACD check (POST /api/shipments/{id}/check/) and hand over to
   * Verify exactly as the old one-shot flow did.
   *
   * Edited extracted values are recorded through the field "correct" review
   * (/api/documents/{id}/fields/{field}/correct/) and values the extractor
   * missed through manual entry (/api/documents/{id}/fields/manual/). The
   * ".../override/" endpoint only resolves an existing cross-document
   * mismatch, so it cannot record a pre-approval correction where every
   * document agrees; "correct" is the audited override here.
   */
  async function approve(skipReview: boolean) {
    if (!ingested) return;
    setApproving(true);
    setError(null);
    try {
      if (!skipReview) {
        const patch: ShipmentPatchInput = {};
        const importerName = meta.importerName.trim();
        if (importerName && importerName !== ingested.importer_name) {
          patch.importer_name = importerName;
        }
        if (meta.importerClient && Number(meta.importerClient) !== ingested.importer_client) {
          patch.importer_client = Number(meta.importerClient);
        }
        if (meta.billOrAwb.trim() !== (ingested.bill_or_awb_number ?? "")) {
          patch.bill_or_awb_number = meta.billOrAwb.trim();
        }
        if (meta.transportMode && meta.transportMode !== ingested.transport_mode) {
          patch.transport_mode = meta.transportMode;
        }
        const incoterm = meta.incoterm.trim().toUpperCase();
        if (incoterm && incoterm !== (ingested.incoterm ?? "").toUpperCase()) {
          patch.incoterm = incoterm;
        }
        const portOfLoading = meta.portOfLoading.trim().toUpperCase();
        if (portOfLoading && portOfLoading !== (ingested.port_of_loading ?? "").toUpperCase()) {
          patch.port_of_loading = portOfLoading;
        }
        const portOfDischarge = meta.portOfDischarge.trim().toUpperCase();
        if (
          portOfDischarge &&
          portOfDischarge !== (ingested.port_of_discharge ?? "").toUpperCase()
        ) {
          patch.port_of_discharge = portOfDischarge;
        }
        if (meta.ataDate && meta.ataDate !== (ingested.ata_date ?? "")) {
          patch.ata_date = meta.ataDate;
        }
        if (meta.freeDays && Number(meta.freeDays) !== ingested.free_days_allowed) {
          patch.free_days_allowed = Number(meta.freeDays);
        }
        if (Object.keys(patch).length) {
          await updateShipment(ingested.id, patch);
        }

        for (const document of documents) {
          for (const field of documentFields(document)) {
            const raw = edits[`${document.id}:${field}`];
            if (raw === undefined || raw.trim() === "" || raw.trim() === extractedText(document, field)) {
              continue;
            }
            const verifiedValue = parseFieldValue(field, raw);
            const extracted = extractedField(document, field);
            if (extracted && extracted.value !== null && extracted.value !== undefined) {
              await reviewField(document.id, field, "correct", {
                verified_value: verifiedValue,
                reason: "Autofill review at intake",
              });
            } else {
              await addManualField(document.id, {
                field_name: field,
                verified_value: verifiedValue,
                reason: "Autofill review at intake",
                source_page_number: extracted?.page_number ?? undefined,
                source_snippet: extracted?.source_snippet ?? undefined,
              });
            }
          }
        }
      }
      await runShipmentCheck(ingested.id);
      pushToast({ title: "Shipment created and audit started." });
      const shipment = ingested;
      reset();
      onOpenChange(false);
      onIngested(shipment);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Could not approve the extracted fields.",
      );
    } finally {
      setApproving(false);
    }
  }

  const missingRequiredCount = documents.reduce((count, document) => {
    let next = count;
    for (const field of documentFields(document)) {
      if (REQUIRED_FIELDS.includes(field) && effectiveText(document, field).trim() === "") {
        next += 1;
      }
    }
    return next;
  }, 0);

  const sharedRows = SHARED_FIELDS.flatMap((field) => {
    const docs = documents.filter((document) => documentFields(document).includes(field));
    if (docs.length < 2) return [];
    const values = docs.map((document) => ({
      document,
      text: effectiveText(document, field),
    }));
    const distinct = Array.from(
      new Set(values.map((entry) => entry.text.trim()).filter(Boolean)),
    );
    return [{ field, docs, values, distinct }];
  });

  return (
    <Sheet
      description={
        step === 2
          ? "These values were extracted from the uploaded documents. Review and edit before approving. Approving will create the shipment and run the ACD check."
          : "Every file is filed under its canonical document type and audited as one packet."
      }
      footer={
        step === 2 ? (
          <>
            <Button disabled={approving} onClick={() => setStep(1)} variant="outline">
              Back
            </Button>
            <Button disabled={approving} onClick={() => void approve(true)} variant="link">
              Skip review
            </Button>
            <Button
              className="bg-indigo-600"
              disabled={approving}
              onClick={() => void approve(false)}
            >
              {approving ? (
                <>
                  <Loader2 aria-hidden="true" className="animate-spin" />
                  Approving…
                </>
              ) : (
                "Approve & Create Shipment"
              )}
            </Button>
          </>
        ) : (
          <>
            <Button onClick={() => onOpenChange(false)} variant="ghost">
              Cancel
            </Button>
            <Button disabled={submitting} onClick={() => void submit()}>
              {submitting ? (
                <>
                  <Loader2 aria-hidden="true" className="animate-spin" />
                  Uploading & extracting…
                </>
              ) : (
                "Upload & Extract"
              )}
            </Button>
          </>
        )
      }
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
      open={open}
      title={step === 2 ? "Autofill — review extracted fields" : "New shipment packet"}
      width="wide"
    >
      <div className="space-y-4">
        {error ? (
          <Alert
            action={
              <Button onClick={() => void submit()} size="small" variant="outline">
                Retry
              </Button>
            }
            title="Packet not created"
            tone="error"
          >
            {error}
          </Alert>
        ) : null}

        {step === 2 ? (
          <section aria-label="Autofill review" className="space-y-4">
            <div
              className={
                missingRequiredCount === 0
                  ? "rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12px] text-emerald-800"
                  : "rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800"
              }
              role="status"
            >
              {missingRequiredCount === 0
                ? "All required fields extracted. Review and approve."
                : `${missingRequiredCount} fields could not be extracted. Fill them in or approve with gaps and fix later in Verify.`}
            </div>

            {sharedRows.length ? (
              <section className="space-y-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  Shared across documents
                </h3>
                <ul className="space-y-1.5">
                  {sharedRows.map((row) => (
                    <li
                      className="rounded-md border border-stone-200 bg-stone-50/60 px-2 py-1.5"
                      key={row.field}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12px] font-medium text-stone-700">
                          {fieldLabel(row.field)}
                        </span>
                        {row.distinct.length === 1 ? (
                          <span className="text-[11px] text-stone-500">
                            Matched across {row.docs.length} documents
                          </span>
                        ) : row.distinct.length > 1 ? (
                          <span className="text-[11px] text-amber-700">Values differ by document</span>
                        ) : null}
                      </div>
                      {row.distinct.length === 1 ? (
                        <Mono className="mt-1 block font-mono text-[12px] tabular-nums text-stone-900">
                          {row.distinct[0]}
                        </Mono>
                      ) : row.distinct.length > 1 ? (
                        <ul className="mt-1.5 space-y-1">
                          {row.values.map((entry) => (
                            <li className="flex items-center gap-2" key={entry.document.id}>
                              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-stone-600">
                                {entry.document.original_filename}
                              </span>
                              <Mono className="font-mono text-[12px] tabular-nums text-stone-900">
                                {entry.text.trim() || "—"}
                              </Mono>
                              <Button
                                disabled={!entry.text.trim()}
                                onClick={() => applySharedValue(row.field, entry.text)}
                                size="xs"
                                variant="outline"
                              >
                                Use this value
                              </Button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1 text-[11px] text-stone-500">
                          No document extracted this field yet.
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {documents.map((document) => (
              <section className="space-y-2" key={document.id}>
                <h3 className="flex flex-wrap items-baseline gap-2 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  {documentTypeLabel(document.document_type)}
                  <Mono className="font-mono text-[11px] normal-case tracking-normal text-stone-700">
                    {document.original_filename}
                  </Mono>
                </h3>
                {document.latest_extraction?.extractor_used === "none" || !document.latest_extraction ? (
                  <div
                    className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800"
                    role="status"
                  >
                    Could not extract fields from {document.original_filename}. Enter values
                    manually or proceed and fix in Verify.
                  </div>
                ) : null}
                <ul className="space-y-1">
                  {documentFields(document).map((field) => {
                    const key = `${document.id}:${field}`;
                    const extracted = extractedField(document, field);
                    const extractedValue = extractedText(document, field);
                    const hasValue = extractedValue !== "";
                    const value = effectiveText(document, field);
                    const editing = editingKey === key || !hasValue;
                    return (
                      <li
                        className="flex flex-wrap items-center gap-2 rounded-md border border-stone-200 bg-stone-50/60 px-2 py-1.5"
                        key={field}
                      >
                        <span className="w-36 shrink-0 text-[12px] font-medium text-stone-700">
                          {fieldLabel(field)}
                        </span>
                        {editing ? (
                          <>
                            <Input
                              aria-label={`${fieldLabel(field)} for ${document.original_filename}`}
                              className="min-w-0 flex-1 font-mono text-[12px] tabular-nums"
                              onChange={(event) => {
                                const value = event.currentTarget.value;
                                setEdits((current) => ({ ...current, [key]: value }));
                              }}
                              placeholder={
                                hasValue ? extractedValue : "Not extracted — enter value"
                              }
                              value={value}
                            />
                            {editingKey === key ? (
                              <Button
                                aria-label={`Done editing ${fieldLabel(field)}`}
                                onClick={() => setEditingKey(null)}
                                size="icon-sm"
                                variant="outline"
                              >
                                <Check aria-hidden="true" />
                              </Button>
                            ) : null}
                          </>
                        ) : (
                          <>
                            <span className="min-w-0 flex-1 truncate font-mono text-[12px] tabular-nums text-stone-900">
                              {value}
                            </span>
                            <Button
                              aria-label={`Edit ${fieldLabel(field)}`}
                              onClick={() => setEditingKey(key)}
                              size="icon-sm"
                              variant="ghost"
                            >
                              <Pencil aria-hidden="true" />
                            </Button>
                          </>
                        )}
                        {isEdited(document, field) ? (
                          <span className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
                            Edited
                          </span>
                        ) : null}
                        {hasValue && extracted ? (
                          <span
                            className={`rounded border px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${confidenceClass(extracted.confidence)}`}
                          >
                            {Math.round(extracted.confidence * 100)}%
                          </span>
                        ) : null}
                        {extracted?.page_number ? (
                          <button
                            aria-label={`Preview ${document.original_filename} page ${extracted.page_number}`}
                            className="rounded border border-stone-200 bg-white px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-stone-600 hover:border-indigo-300 hover:text-indigo-700"
                            onClick={() =>
                              openPreview(document.id, extracted.page_number as number)
                            }
                            type="button"
                          >
                            p.{extracted.page_number}
                          </button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </section>
        ) : (
          <>
        <section className="space-y-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
            Shipment
          </h3>
          <div className="grid grid-cols-2 gap-2">
            <div className="col-span-2 space-y-1">
              <Label htmlFor="intake-importer">Importer name</Label>
              <Input
                id="intake-importer"
                onChange={(event) => setMeta({ ...meta, importerName: event.currentTarget.value })}
                placeholder="Nairobi Retail Ltd"
                value={meta.importerName}
              />
            </div>
            <div className="col-span-2 space-y-1">
              <Label htmlFor="intake-client">Importer client</Label>
              <Select
                onValueChange={(value) => setMeta({ ...meta, importerClient: value })}
                value={meta.importerClient}
              >
                <SelectTrigger id="intake-client">
                  <SelectValue placeholder="No client linked" />
                </SelectTrigger>
                <SelectContent>
                  {clients.map((client) => (
                    <SelectItem key={client.id} value={String(client.id)}>
                      {client.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {clientsError ? (
                <p className="text-[11px] text-red-700" role="alert">
                  {clientsError}
                </p>
              ) : null}
            </div>
            <div className="space-y-1">
              <Label htmlFor="intake-reference">Reference</Label>
              <Input
                className="font-mono text-[12px]"
                id="intake-reference"
                onChange={(event) => setMeta({ ...meta, reference: event.currentTarget.value })}
                placeholder="Auto: SHP-2026-0001"
                value={meta.reference}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="intake-bl">B/L or AWB number</Label>
              <Input
                className="font-mono text-[12px]"
                id="intake-bl"
                onChange={(event) => setMeta({ ...meta, billOrAwb: event.currentTarget.value })}
                placeholder="MSKU9048210"
                value={meta.billOrAwb}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="intake-mode">Transport mode</Label>
              <Select
                onValueChange={(value) =>
                  setMeta({ ...meta, transportMode: value as TransportMode })
                }
                value={meta.transportMode}
              >
                <SelectTrigger id="intake-mode">
                  <SelectValue placeholder="Sea, air, road, rail" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="sea">Sea</SelectItem>
                  <SelectItem value="air">Air</SelectItem>
                  <SelectItem value="road">Road</SelectItem>
                  <SelectItem value="rail">Rail</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="intake-incoterm">Incoterm</Label>
              <Input
                className="font-mono text-[12px] uppercase"
                id="intake-incoterm"
                maxLength={3}
                onChange={(event) => setMeta({ ...meta, incoterm: event.currentTarget.value })}
                placeholder="FOB"
                value={meta.incoterm}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="intake-pol">Port of loading</Label>
              <Input
                className="font-mono text-[12px] uppercase"
                id="intake-pol"
                maxLength={5}
                onChange={(event) =>
                  setMeta({ ...meta, portOfLoading: event.currentTarget.value })
                }
                placeholder="CNSHA"
                value={meta.portOfLoading}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="intake-pod">Port of discharge</Label>
              <Input
                className="font-mono text-[12px] uppercase"
                id="intake-pod"
                maxLength={5}
                onChange={(event) =>
                  setMeta({ ...meta, portOfDischarge: event.currentTarget.value })
                }
                placeholder="KEMBA"
                value={meta.portOfDischarge}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="intake-ata">ATA · actual arrival</Label>
              <DateField
                ariaLabel="ATA · actual arrival"
                onChange={(value) => setMeta({ ...meta, ataDate: value })}
                placeholder="Select actual arrival"
                value={meta.ataDate}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="intake-free-days">Free days allowed</Label>
              <NumberInput
                aria-label="Free days allowed"
                decimals={0}
                onValueChange={(value) => setMeta({ ...meta, freeDays: value })}
                placeholder="Route default"
                value={meta.freeDays}
              />
            </div>
          </div>
        </section>

        <section className="space-y-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
            Attach to existing shipment
          </h3>
          {lookupTerm.length < 4 ? (
            <p className="text-[11px] text-stone-500">
              Type the B/L or AWB number (or a reference) above and the register's own shipments
              are offered here.
            </p>
          ) : matchesLoading ? (
            <p className="flex items-center gap-2 text-[12px] text-stone-500" role="status">
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin text-indigo-600" />
              Searching the register for {lookupTerm}…
            </p>
          ) : matchesError ? (
            <Alert title="Register search failed" tone="error">
              {matchesError}
            </Alert>
          ) : matches.length ? (
            <ul className="space-y-1">
              {matches.map((shipment) => (
                <li
                  className="flex items-center gap-2 rounded-md border border-stone-200 bg-stone-50 px-2 py-1.5"
                  key={shipment.id}
                >
                  <span className="min-w-0 flex-1">
                    <Mono className="block truncate text-[12px] font-semibold text-stone-900">
                      {shipment.reference}
                    </Mono>
                    <span className="block truncate text-[11px] text-stone-500">
                      {shipment.importer_name} · {shipment.bill_or_awb_number || "no B/L"}
                    </span>
                  </span>
                  <Button
                    disabled={attachTarget !== null}
                    onClick={() => void attachTo(shipment)}
                    size="xs"
                    variant="outline"
                  >
                    {attachTarget === shipment.id ? (
                      <Loader2 aria-hidden="true" className="animate-spin" />
                    ) : null}
                    Attach documents
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[11px] text-stone-500">
              No shipment carries {lookupTerm} yet — the form below opens a new one.
            </p>
          )}
        </section>

        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
              Documents
              <Mono className="rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[10px] text-stone-600">
                {queue.length}/{MAX_DOCUMENTS}
              </Mono>
            </h3>
            {queue.length ? (
              <Button onClick={() => setQueue([])} size="small" variant="ghost">
                Clear queue
              </Button>
            ) : null}
          </div>
          <label
            className="flex cursor-pointer flex-col items-center gap-1.5 rounded-md border border-dashed border-stone-300 bg-stone-50 px-3 py-6 text-center transition-colors hover:border-stone-400 hover:bg-stone-100 focus-within:border-indigo-600 focus-within:ring-2 focus-within:ring-indigo-600/20"
            htmlFor={fileInputId}
          >
            <UploadCloud aria-hidden="true" className="h-5 w-5 text-stone-400" />
            <span className="text-[13px] font-medium text-stone-700">
              Choose the packet PDFs
            </span>
            <span className="text-[11px] text-stone-500">
              PDF only until OCR lands · 25 MB per file · up to {MAX_DOCUMENTS} documents
            </span>
            <Input
              accept="application/pdf,.pdf"
              className="sr-only"
              id={fileInputId}
              multiple
              onChange={(event) => {
                addFiles(event.currentTarget.files);
                event.currentTarget.value = "";
              }}
              type="file"
            />
          </label>

          {queue.length ? (
            <ul className="space-y-1.5">
              {queue.map((item) => (
                <li
                  className="flex items-center gap-2 rounded-md border border-stone-200 bg-stone-50/60 px-2 py-1.5"
                  key={item.key}
                >
                  <FileText aria-hidden="true" className="h-4 w-4 shrink-0 text-stone-400" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-[11px] text-stone-700">
                      {item.file.name}
                    </span>
                    <span className="block font-mono text-[10px] tabular-nums text-stone-400">
                      {Math.max(1, Math.round(item.file.size / 1024))} KB
                    </span>
                  </span>
                  <Select
                    onValueChange={(value) =>
                      setQueue((current) =>
                        current.map((row) =>
                          row.key === item.key
                            ? { ...row, documentType: value as DocumentType }
                            : row,
                        ),
                      )
                    }
                    value={item.documentType}
                  >
                    <SelectTrigger aria-label={`Document type for ${item.file.name}`} className="w-44">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {DOCUMENT_TYPES.map((documentType) => (
                        <SelectItem key={documentType} value={documentType}>
                          {documentTypeLabel(documentType)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    aria-label={`Remove ${item.file.name}`}
                    onClick={() =>
                      setQueue((current) => current.filter((row) => row.key !== item.key))
                    }
                    size="icon"
                    variant="ghost"
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="flex items-center gap-1.5 px-0.5 text-[12px] text-stone-500">
              <Plus aria-hidden="true" className="h-3.5 w-3.5" />
              Each file needs exactly one canonical document type before the packet can be
              filed.
            </p>
          )}
        </section>
          </>
        )}
      </div>
    </Sheet>
  );
}
