import { Loader2, Trash2 } from "lucide-react";
import { useState } from "react";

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
import { Button } from "../../components/ui/button";
import { Dialog, DialogContent } from "../../components/ui/dialog";
import { useToast } from "../../components/ui/toast";
import { ApiError, deleteDocument } from "../../lib/api";
import type { Shipment, ShipmentDocument } from "../../lib/types";
import { documentTypeLabel, formatTimestamp } from "../../lib/utils";

interface ManageDocumentsDialogProps {
  open: boolean;
  shipment: Shipment | null;
  onOpenChange: (open: boolean) => void;
  /** Refetch the caller's list (and summary) after a successful delete. */
  onDeleted: () => Promise<void> | void;
}

/**
 * Delete filed documents without leaving the Control Tower. Deletion uses
 * the same endpoint and rules as the Verify screen; this screen refetches
 * its own register afterwards instead of relying on cross-screen state.
 */
export function ManageDocumentsDialog({
  open,
  shipment,
  onOpenChange,
  onDeleted,
}: ManageDocumentsDialogProps) {
  const { pushToast } = useToast();
  const [documentToDelete, setDocumentToDelete] = useState<ShipmentDocument | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!shipment) return null;

  async function confirmDelete() {
    if (!documentToDelete) return;
    const target = documentToDelete;
    setDeleting(true);
    setError(null);
    try {
      await deleteDocument(target.id);
      pushToast({
        title: "Document deleted",
        description: `${target.original_filename} has been removed from ${shipment?.reference}.`,
      });
      setDocumentToDelete(null);
      await onDeleted();
      onOpenChange(false);
    } catch (requestError) {
      const status = requestError instanceof ApiError ? requestError.status : null;
      setError(
        status === 403
          ? "You do not have permission to delete this document"
          : requestError instanceof Error
            ? requestError.message
            : "Could not delete the document.",
      );
      setDocumentToDelete(null);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <Dialog
        onOpenChange={(next) => {
          if (!next && !deleting) {
            setError(null);
            setDocumentToDelete(null);
          }
          onOpenChange(next);
        }}
        open={open}
      >
        <DialogContent
          description="Remove a filed document from this shipment."
          title={`Documents — ${shipment.reference}`}
        >
          <div className="space-y-3 px-4 py-4">
            {error ? <Alert tone="error">{error}</Alert> : null}
            {shipment.documents.length === 0 ? (
              <p className="text-[13px] text-stone-500">No documents filed for this shipment.</p>
            ) : (
              <ul className="divide-y divide-stone-100">
                {shipment.documents.map((document) => (
                  <li
                    className="flex items-center gap-3 py-2.5"
                    key={document.id}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-medium text-stone-900">
                        {documentTypeLabel(document.document_type)}
                      </p>
                      <p className="truncate font-mono text-[11px] text-stone-600">
                        {document.original_filename}
                      </p>
                      <p className="text-[11px] text-stone-400">
                        Uploaded {formatTimestamp(document.uploaded_at)}
                      </p>
                    </div>
                    <Button
                      aria-label={`Delete ${document.original_filename}`}
                      disabled={deleting}
                      onClick={() => {
                        setError(null);
                        setDocumentToDelete(document);
                      }}
                      size="icon-xs"
                      variant="ghost"
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-[11px] text-stone-400">
              Deleting a document removes it from the exception queue for this shipment.
            </p>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog
        onOpenChange={(next) => {
          if (!next && !deleting) setDocumentToDelete(null);
        }}
        open={documentToDelete !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete {documentToDelete?.original_filename ?? "this document"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This will remove the document and its extraction data. The shipment will show the
              document as missing until it is re-uploaded.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 text-white hover:bg-red-700 disabled:pointer-events-none disabled:opacity-50"
              disabled={deleting}
              onClick={(event) => {
                event.preventDefault();
                void confirmDelete();
              }}
            >
              {deleting ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
