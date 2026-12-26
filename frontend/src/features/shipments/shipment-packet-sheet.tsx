import { useEffect, useState, type FormEvent } from "react";
import { FilePlus2, Plus, Trash2 } from "lucide-react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger } from "../../components/ui/select";
import { Sheet } from "../../components/ui/sheet";
import { createShipment, getImporterClients, uploadDocument } from "../../lib/api";
import type { DocumentType, ImporterClient, Shipment } from "../../lib/types";

const documentTypes: { value: DocumentType; label: string }[] = [
  { value: "commercial_invoice", label: "Commercial invoice" },
  { value: "packing_list", label: "Packing list" },
  { value: "bill_of_lading", label: "Bill of lading" },
  { value: "airway_bill", label: "Airway bill" },
  { value: "export_declaration", label: "Export declaration" },
  { value: "certificate_of_origin", label: "Certificate of origin" },
  { value: "insurance_certificate", label: "Insurance certificate" },
  { value: "idf_permit", label: "IDF / permit" },
  { value: "freight_invoice", label: "Freight invoice" },
];

interface UploadItem { id: number; documentType: DocumentType; file: File | null }

interface ShipmentPacketSheetProps {
  open: boolean;
  shipment: Shipment | null;
  onOpenChange: (open: boolean) => void;
  onShipmentCreated: () => void;
  onUploadCompleted: () => void;
}

export function ShipmentPacketSheet({ open, shipment, onOpenChange, onShipmentCreated, onUploadCompleted }: ShipmentPacketSheetProps) {
  const [reference, setReference] = useState("");
  const [importerName, setImporterName] = useState("");
  const [clientId, setClientId] = useState("none");
  const [transportMode, setTransportMode] = useState("sea");
  const [incoterm, setIncoterm] = useState("FOB");
  const [clients, setClients] = useState<ImporterClient[]>([]);
  const [uploads, setUploads] = useState<UploadItem[]>([{ id: 1, documentType: "commercial_invoice", file: null }]);
  const [nextUploadId, setNextUploadId] = useState(2);
  const [createdShipmentId, setCreatedShipmentId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    getImporterClients(controller.signal).then(setClients).catch(() => setClients([]));
    return () => controller.abort();
  }, [open]);

  const shipmentId = shipment?.id ?? createdShipmentId;
  const isNewShipment = shipment === null;

  function updateUpload(id: number, update: Partial<UploadItem>) {
    setUploads((items) => items.map((item) => item.id === id ? { ...item, ...update } : item));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const readyUploads = uploads.filter((item) => item.file !== null);
    if (!readyUploads.length) { setError("Choose at least one PDF document to upload."); return; }
    setSubmitting(true);
    try {
      let targetShipmentId = shipmentId;
      if (targetShipmentId === null) {
        const created = await createShipment({
          reference: reference.trim(),
          importer_name: importerName.trim(),
          importer_client: clientId === "none" ? null : Number(clientId),
          transport_mode: transportMode as "sea" | "air" | "road" | "rail",
          incoterm: incoterm.trim(),
        });
        targetShipmentId = created.id;
        setCreatedShipmentId(created.id);
        onShipmentCreated();
      }
      for (const item of readyUploads) {
        await uploadDocument(targetShipmentId, { document_type: item.documentType, file: item.file! });
        setUploads((current) => current.map((candidate) => candidate.id === item.id ? { ...candidate, file: null } : candidate));
      }
      onUploadCompleted();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "The request failed. Review the packet and retry.");
    } finally { setSubmitting(false); }
  }

  return <Sheet description={isNewShipment ? "Create the shipment record, then upload supported source PDFs." : `Add source PDFs to ${shipment.reference}.`} onOpenChange={onOpenChange} open={open} title={isNewShipment ? "Upload shipment packet" : `Add documents · ${shipment.reference}`}>
    <form className="flex h-full flex-col" onSubmit={handleSubmit}>
      <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
        {isNewShipment && <>
          <div className="space-y-2"><label className="field-label" htmlFor="shipment-reference">Shipment reference</label><Input autoComplete="off" disabled={createdShipmentId !== null || submitting} id="shipment-reference" onChange={(event) => setReference(event.currentTarget.value)} required value={reference} /></div>
          <div className="space-y-2"><label className="field-label" htmlFor="shipment-client">Client</label><Select disabled={submitting || createdShipmentId !== null} onValueChange={(value) => { setClientId(value); if (value !== "none") setImporterName(clients.find((client) => String(client.id) === value)?.name ?? ""); }} value={clientId}><SelectTrigger id="shipment-client"><span>{clientId === "none" ? "No linked client" : clients.find((client) => String(client.id) === clientId)?.name ?? "Select client"}</span></SelectTrigger><SelectContent><SelectItem value="none">No linked client</SelectItem>{clients.map((client) => <SelectItem key={client.id} value={String(client.id)}>{client.name}</SelectItem>)}</SelectContent></Select></div>
          <div className="space-y-2"><label className="field-label" htmlFor="importer-name">Importer name</label><Input autoComplete="organization" disabled={createdShipmentId !== null || submitting} id="importer-name" onChange={(event) => setImporterName(event.currentTarget.value)} required value={importerName} /></div>
          <div className="grid grid-cols-2 gap-3"><div className="space-y-2"><label className="field-label" htmlFor="transport-mode">Transport mode</label><Select disabled={submitting || createdShipmentId !== null} onValueChange={setTransportMode} value={transportMode}><SelectTrigger id="transport-mode"><span>{transportMode.toUpperCase()}</span></SelectTrigger><SelectContent>{["sea", "air", "road", "rail"].map((mode) => <SelectItem key={mode} value={mode}>{mode.toUpperCase()}</SelectItem>)}</SelectContent></Select></div><div className="space-y-2"><label className="field-label" htmlFor="incoterm">Incoterm</label><Input disabled={createdShipmentId !== null || submitting} id="incoterm" maxLength={3} onChange={(event) => setIncoterm(event.currentTarget.value.toUpperCase())} value={incoterm} /></div></div>
          {createdShipmentId !== null && <p className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">Shipment <span className="data-mono">#{createdShipmentId}</span> is saved. Retry uploads will not create another shipment.</p>}
        </>}

        <div className="flex items-center justify-between"><div><h3 className="text-sm font-semibold text-slate-900">Documents</h3><p className="mt-1 text-xs text-slate-500">One PDF per document type row; scanned PDFs can be reviewed manually.</p></div><Button onClick={() => { setUploads((items) => [...items, { id: nextUploadId, documentType: "packing_list", file: null }]); setNextUploadId((value) => value + 1); }} size="small" type="button" variant="outline"><Plus aria-hidden="true" className="h-3.5 w-3.5" />Add document</Button></div>
        <div className="space-y-3">{uploads.map((item, index) => <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-3" key={item.id}><div className="mb-3 flex items-center justify-between"><span className="text-xs font-semibold text-slate-500">DOCUMENT {String(index + 1).padStart(2, "0")}</span>{uploads.length > 1 && <Button aria-label={`Remove document ${index + 1}`} className="text-slate-400 hover:text-red-700" disabled={submitting} onClick={() => setUploads((items) => items.filter((candidate) => candidate.id !== item.id))} size="icon" type="button" variant="ghost"><Trash2 aria-hidden="true" className="h-4 w-4" /></Button>}</div><Select disabled={submitting} onValueChange={(value) => updateUpload(item.id, { documentType: value as DocumentType })} value={item.documentType}><SelectTrigger aria-label={`Document type ${index + 1}`}><span>{documentTypes.find((type) => type.value === item.documentType)?.label}</span></SelectTrigger><SelectContent>{documentTypes.map((type) => <SelectItem key={type.value} value={type.value}>{type.label}</SelectItem>)}</SelectContent></Select><Input accept=".pdf,application/pdf" aria-label={`PDF file for document ${index + 1}`} className="mt-2" disabled={submitting} id={`document-file-${item.id}`} onChange={(event) => updateUpload(item.id, { file: event.currentTarget.files?.[0] ?? null })} type="file" /></div>)}</div>
        {error && <div className="error-banner" role="alert">{error}</div>}
      </div>
      <div className="flex justify-end gap-3 border-t border-slate-200 px-6 py-4"><Button onClick={() => onOpenChange(false)} type="button" variant="outline">Cancel</Button><Button disabled={submitting} type="submit"><FilePlus2 aria-hidden="true" className="h-4 w-4" />{submitting ? "Processing packet…" : isNewShipment && createdShipmentId === null ? "Create & Process Packet" : "Process Packet"}</Button></div>
    </form>
  </Sheet>;
}
