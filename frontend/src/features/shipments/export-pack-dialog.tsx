import { ArrowDownToLine, Check, Loader2, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { ErrorState, LoadingState } from "../../components/data/states";
import { StatusPill } from "../../components/data/status-pill";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Dialog, DialogContent } from "../../components/ui/dialog";
import { downloadExportPack, getExportPack } from "../../lib/api";
import type { ExportDownload, ExportPack } from "../../lib/types";
import { formatTimestamp } from "../../lib/utils";
import type { EditShipmentFocusField } from "./edit-shipment-dialog";

const RESOLVE_LINKS: Record<string, (shipmentId: number) => string> = {
  discrepancy: (id) => `/shipments/${id}/verify`,
  missing_document: (id) => `/shipments/${id}/milestones`,
  unextractable: (id) => `/shipments/${id}/verify`,
  no_check: (id) => `/shipments/${id}/verify`,
  no_valuation: (id) => `/shipments/${id}/landed-cost`,
  preflight: (id) => `/shipments/${id}/verify`,
  preflight_not_run: (id) => `/shipments/${id}/verify`,
};

function resolveHref(blockerCode: string, shipmentId: number): string {
  const prefix = blockerCode.split(":")[0] ?? blockerCode;
  return RESOLVE_LINKS[prefix]?.(shipmentId) ?? `/shipments/${shipmentId}/verify`;
}

/**
 * Blockers that are shipment metadata, not paperwork: their Resolve opens
 * the Edit shipment dialog focused on the field to fix. The backend codes
 * are `preflight:bl_number_format` ("The file has no bill of lading
 * number.") and `preflight:importer_pin` for an unattached client.
 */
function editFieldForBlocker(blocker: {
  code: string;
  message: string;
}): EditShipmentFocusField | null {
  if (
    blocker.code === "preflight:bl_number_format" ||
    blocker.message.includes("no bill of lading number")
  ) {
    return "bill_or_awb_number";
  }
  if (
    blocker.message.includes("not attached to an importer client") ||
    (blocker.code === "preflight:importer_pin" &&
      blocker.message.includes("importer client"))
  ) {
    return "importer_client";
  }
  return null;
}

const EXTENSIONS: Record<ExportDownload["format"], string> = {
  CSV: "csv",
  JSON: "json",
};

interface ExportPackDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shipmentId: number;
  reference: string;
  /** Open the Edit shipment dialog focused on a metadata blocker field. */
  onEditShipment?: (field: EditShipmentFocusField) => void;
}

/** Gated export pack: nothing downloads until every gate passes. */
export function ExportPackDialog({
  onEditShipment,
  open,
  onOpenChange,
  shipmentId,
  reference,
}: ExportPackDialogProps) {
  const [pack, setPack] = useState<ExportPack | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const load = useCallback(
    (signal?: AbortSignal) => {
      setLoading(true);
      return getExportPack(shipmentId, signal)
        .then((response) => {
          setPack(response);
          setError(null);
        })
        .catch((requestError: unknown) => {
          if (signal?.aborted) return;
          setError(
            requestError instanceof Error
              ? requestError.message
              : "Could not check the export gates.",
          );
        })
        .finally(() => {
          if (!signal?.aborted) setLoading(false);
        });
    },
    [shipmentId],
  );

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, open]);

  async function download(item: ExportDownload) {
    setDownloading(item.key);
    setDownloadError(null);
    try {
      const blob = await downloadExportPack(shipmentId, item.key);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      const stamp = new Date().toISOString().slice(0, 16).replaceAll(":", "");
      anchor.href = url;
      anchor.download = `${reference}-${item.key}-${stamp}.${EXTENSIONS[item.format] ?? "txt"}`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (requestError) {
      setDownloadError(
        requestError instanceof Error ? requestError.message : "Download failed.",
      );
    } finally {
      setDownloading(null);
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        description={`Customs entry data, audit trail, and cost summary for ${reference}.`}
        title="Export entry pack"
      >
        <div className="space-y-3 px-4 py-4">
          {loading ? (
            <LoadingState label="Checking export gates…" />
          ) : error ? (
            <ErrorState message={error} onRetry={() => void load()} />
          ) : pack ? (
            <>
              <div className="rounded-md border border-stone-200">
                {pack.gates.map((gate) => (
                  <div
                    className="flex items-start gap-2 border-b border-stone-100 px-3 py-2 last:border-b-0"
                    key={gate.key}
                  >
                    {gate.passed ? (
                      <Check aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                    ) : (
                      <X aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-[12px] font-medium text-stone-800">{gate.label}</p>
                      <p className="text-[11px] text-stone-500">{gate.detail}</p>
                    </div>
                    <StatusPill tone={gate.passed ? "emerald" : "red"}>
                      {gate.passed ? "Passed" : "Blocked"}
                    </StatusPill>
                  </div>
                ))}
              </div>

              {pack.blockers.length ? (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                    Resolve before exporting
                  </p>
                  <ul className="space-y-1.5">
                    {pack.blockers.map((blocker) => {
                      const editField = editFieldForBlocker(blocker);
                      return (
                        <li
                          className="flex items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-[12px] text-red-900"
                          key={blocker.code}
                        >
                          <span className="min-w-0">{blocker.message}</span>
                          {editField && onEditShipment ? (
                            <button
                              className="shrink-0 font-medium text-indigo-700 hover:underline"
                              onClick={() => onEditShipment(editField)}
                              type="button"
                            >
                              Resolve
                            </button>
                          ) : (
                            <Link
                              className="shrink-0 font-medium text-indigo-700 hover:underline"
                              onClick={() => onOpenChange(false)}
                              to={resolveHref(blocker.code, shipmentId)}
                            >
                              Resolve
                            </Link>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}

              {downloadError ? <Alert tone="error">{downloadError}</Alert> : null}

              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  Downloads
                </p>
                {pack.downloads.map((item) => (
                  <div
                    className="flex items-center justify-between gap-2 rounded-md border border-stone-200 px-3 py-2"
                    key={item.key}
                  >
                    <div>
                      <p className="text-[12px] font-medium text-stone-800">{item.label}</p>
                      <p className="font-mono text-[11px] text-stone-500">{item.format}</p>
                    </div>
                    <Button
                      disabled={!item.enabled || downloading !== null}
                      onClick={() => void download(item)}
                      size="small"
                      variant="outline"
                    >
                      {downloading === item.key ? (
                        <Loader2 aria-hidden="true" className="animate-spin" />
                      ) : (
                        <ArrowDownToLine aria-hidden="true" />
                      )}
                      Download
                    </Button>
                  </div>
                ))}
              </div>

              <p className="font-mono text-[11px] text-stone-500">
                Pre-flight {pack.preflight_status ?? "not run"}
                {pack.preflight_checked_at
                  ? ` · ${formatTimestamp(pack.preflight_checked_at)}`
                  : ""}{" "}
                · rules {pack.check_rules_version ?? "not run"} · gates checked{" "}
                {formatTimestamp(pack.generated_at)}
              </p>
            </>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
