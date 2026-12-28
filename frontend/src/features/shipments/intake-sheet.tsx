import { FileText, Loader2, Plus, Trash2, UploadCloud } from "lucide-react";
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
import { getImporterClients, getShipmentPage, ingestShipment, uploadDocument } from "../../lib/api";
import type { DocumentType, ImporterClient, Shipment, TransportMode } from "../../lib/types";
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
      const response = await ingestShipment({
        importer_name: meta.importerName.trim(),
        importer_client: meta.importerClient ? Number(meta.importerClient) : null,
        reference: meta.reference.trim() || undefined,
        bill_or_awb_number: meta.billOrAwb.trim() || undefined,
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
      reset();
      onOpenChange(false);
      onIngested(response.shipment);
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

  return (
    <Sheet
      description="Every file is filed under its canonical document type and audited as one packet."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)} variant="ghost">
            Cancel
          </Button>
          <Button disabled={submitting} onClick={() => void submit()}>
            {submitting ? (
              <>
                <Loader2 aria-hidden="true" className="animate-spin" />
                Creating packet…
              </>
            ) : (
              "Create packet and audit"
            )}
          </Button>
        </>
      }
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
      open={open}
      title="New shipment packet"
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
      </div>
    </Sheet>
  );
}
