import { Loader2, UploadCloud } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Dialog, DialogContent } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select";
import { uploadDocument } from "../../lib/api";
import type { DocumentType } from "../../lib/types";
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

interface UploadDocumentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shipmentId: number;
  defaultDocumentType?: DocumentType;
  onUploaded: () => void;
}

/** Upload one file under one canonical document type; the caller re-audits. */
export function UploadDocumentDialog({
  open,
  onOpenChange,
  shipmentId,
  defaultDocumentType = "commercial_invoice",
  onUploaded,
}: UploadDocumentDialogProps) {
  const inputId = useId();
  const [documentType, setDocumentType] = useState<DocumentType>(defaultDocumentType);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  // The shell can pre-select a missing type when it opens the dialog; keep the
  // control in step with that request instead of only honouring the first one.
  useEffect(() => {
    if (open) setDocumentType(defaultDocumentType);
  }, [defaultDocumentType, open]);

  function reset() {
    setFile(null);
    setDocumentType(defaultDocumentType);
    setError(null);
    setUploading(false);
  }

  async function submit() {
    if (!file) {
      setError("Choose the PDF to file under this document type.");
      return;
    }
    setError(null);
    setUploading(true);
    try {
      await uploadDocument(shipmentId, { document_type: documentType, file });
      reset();
      onOpenChange(false);
      onUploaded();
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Could not upload the document.",
      );
    } finally {
      setUploading(false);
    }
  }

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent
        description="One file, one canonical type. The packet is re-audited after the upload."
        title="Add document"
      >
        <div className="space-y-3 px-4 py-4">
          {error ? <Alert tone="error">{error}</Alert> : null}
          <div className="space-y-1">
            <Label htmlFor="upload-type">Document type</Label>
            <Select
              onValueChange={(value) => setDocumentType(value as DocumentType)}
              value={documentType}
            >
              <SelectTrigger id="upload-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DOCUMENT_TYPES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {documentTypeLabel(value)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor={inputId}>Source PDF</Label>
            <label
              className="flex cursor-pointer items-center gap-2 rounded-md border border-dashed border-stone-300 bg-stone-50 px-3 py-4 text-[12px] text-stone-600 hover:border-stone-400 hover:bg-stone-100"
              htmlFor={inputId}
            >
              <UploadCloud aria-hidden="true" className="h-4 w-4 text-stone-400" />
              {file ? (
                <span className="truncate font-mono text-[11px] text-stone-800">{file.name}</span>
              ) : (
                <span>Choose a PDF · up to 25 MB</span>
              )}
            </label>
            <Input
              accept="application/pdf,.pdf"
              className="sr-only"
              id={inputId}
              onChange={(event) => setFile(event.currentTarget.files?.[0] ?? null)}
              type="file"
            />
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <Button onClick={() => onOpenChange(false)} variant="ghost">
              Cancel
            </Button>
            <Button disabled={uploading} onClick={() => void submit()}>
              {uploading ? (
                <>
                  <Loader2 aria-hidden="true" className="animate-spin" />
                  Uploading…
                </>
              ) : (
                "Upload & re-audit"
              )}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
