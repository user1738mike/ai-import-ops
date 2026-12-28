import { FilePlus2, PackageCheck, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { NavLink, Outlet, useParams } from "react-router-dom";

import { CopyButton } from "../../components/data/copy-button";
import { useRegisterPageMeta } from "../../components/layout/page-meta";
import { Mono } from "../../components/data/mono";
import { ErrorState, LoadingState } from "../../components/data/states";
import { StatusPill, type PillTone } from "../../components/data/status-pill";
import { Button } from "../../components/ui/button";
import {
  getComplianceStatus,
  getLandedCost,
  getShipment,
  runComplianceCheck,
} from "../../lib/api";
import type {
  ComplianceStatus,
  DocumentType,
  LandedCostValuation,
  Shipment,
} from "../../lib/types";
import { formatTimestamp, transportModeLabels } from "../../lib/utils";
import { ExportPackDialog } from "./export-pack-dialog";
import { UploadDocumentDialog } from "./upload-document-dialog";

export interface ShipmentFileContext {
  shipment: Shipment;
  status: ComplianceStatus | null;
  valuation: LandedCostValuation | null;
  refresh: () => void;
  openUpload: (documentType?: DocumentType) => void;
}

function unconfirmedCount(shipment: Shipment): number {
  let total = 0;
  for (const document of shipment.documents) {
    const fields = document.latest_extraction?.fields ?? {};
    for (const fieldName of Object.keys(fields)) {
      const status = document.verification_status?.[fieldName] ?? "unconfirmed";
      if (status === "unconfirmed") total += 1;
    }
  }
  return total;
}

/** The unified shipment file: one pinned header, three badge-count tabs. */
export function ShipmentFileShell() {
  const { shipmentId } = useParams();
  const id = Number(shipmentId);
  const [shipment, setShipment] = useState<Shipment | null>(null);
  const [status, setStatus] = useState<ComplianceStatus | null>(null);
  const [valuation, setValuation] = useState<LandedCostValuation | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [rechecking, setRechecking] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadType, setUploadType] = useState<DocumentType>("commercial_invoice");
  const [exportOpen, setExportOpen] = useState(false);

  const refresh = useCallback(() => setNonce((value) => value + 1), []);

  useRegisterPageMeta({ reference: shipment?.reference });

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    Promise.all([
      getShipment(id, controller.signal),
      getComplianceStatus(id, controller.signal),
      getLandedCost(id, controller.signal),
    ])
      .then(([shipmentResult, statusResult, valuationResult]) => {
        setShipment(shipmentResult);
        setStatus(statusResult);
        setValuation(valuationResult.valuation);
        setError(null);
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          requestError instanceof Error
            ? requestError.message
            : "Could not load this shipment file.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [id, nonce]);

  const openUpload = useCallback((documentType: DocumentType = "commercial_invoice") => {
    setUploadType(documentType);
    setUploadOpen(true);
  }, []);

  async function recheck() {
    setRechecking(true);
    try {
      await runComplianceCheck(id);
      refresh();
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Could not re-run the audit.",
      );
    } finally {
      setRechecking(false);
    }
  }

  const auditBadge = useMemo(() => {
    if (!status) return null;
    const unresolved = status.discrepancies.filter((item) => item.unresolved).length;
    return { unresolved, unconfirmed: shipment ? unconfirmedCount(shipment) : 0 };
  }, [shipment, status]);

  const checklist = status?.missing_document_checklist ?? [];
  const checklistUploaded = checklist.filter((item) => item.uploaded).length;

  if (!Number.isInteger(id) || id < 1) {
    return <p className="p-6 text-[13px] text-stone-600">Invalid shipment ID.</p>;
  }

  if (loading && !shipment) {
    return <LoadingState label="Fetching shipment compliance matrix…" />;
  }

  if (error && !shipment) {
    return (
      <div className="p-4">
        <ErrorState
          message={error}
          onRetry={refresh}
          title="Shipment file unavailable"
        />
      </div>
    );
  }

  if (!shipment) {
    // Never a blank canvas: if the packet did not arrive and nothing raised, say
    // so and offer the retry.
    return (
      <div className="p-4">
        <ErrorState
          message="The shipment file did not load. Retry, or check the reference is still in this workspace."
          onRetry={refresh}
          title="Shipment file unavailable"
        />
      </div>
    );
  }

  const ready = shipment.audit_status.ready_to_lodge;
  const readinessTone: PillTone = ready ? "emerald" : shipment.audit_status.unresolved_count ? "red" : "amber";

  const tabs = [
    {
      to: `/shipments/${id}/verify`,
      label: "Document audit",
      badge: auditBadge ? (
        <span className="font-mono text-[10px] tabular-nums">
          {auditBadge.unresolved} open · {auditBadge.unconfirmed} field
          {auditBadge.unconfirmed === 1 ? "" : "s"}
        </span>
      ) : null,
    },
    {
      to: `/shipments/${id}/landed-cost`,
      label: "HS codes & landed cost",
      badge: (
        <span className="font-mono text-[10px] tabular-nums">
          {valuation ? (valuation.fx_required ? "FX required" : "Calculated") : "Not calculated"}
        </span>
      ),
    },
    {
      to: `/shipments/${id}/milestones`,
      label: "Milestones & paperwork",
      badge: (
        <span className="font-mono text-[10px] tabular-nums">
          {checklistUploaded}/{checklist.length} docs
        </span>
      ),
    },
  ];

  return (
    <div>
      <header className="flex h-14 items-center gap-3 border-b border-stone-200 bg-white px-3">
        <div className="flex min-w-0 items-center gap-2">
          <Mono className="truncate text-[13px] font-semibold text-stone-900">
            {shipment.reference}
          </Mono>
          <CopyButton label="shipment reference" value={shipment.reference} />
        </div>
        <div className="hidden min-w-0 items-baseline gap-2 lg:flex">
          <span className="truncate text-[12px] text-stone-600">{shipment.importer_name}</span>
          <span className="text-stone-300">·</span>
          <Mono className="text-[11px] text-stone-500">
            {shipment.bill_or_awb_number || "No B/L or AWB"}
          </Mono>
        </div>
        <div className="hidden items-center gap-1.5 md:flex">
          {shipment.incoterm ? (
            <StatusPill tone="indigo">{shipment.incoterm}</StatusPill>
          ) : null}
          <StatusPill tone="neutral">
            {transportModeLabels[shipment.transport_mode] ?? "Mode unset"} ·{" "}
            {shipment.port_of_discharge || "POD unset"}
          </StatusPill>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <StatusPill tone={readinessTone}>
            {ready ? "Ready to lodge" : "Audit blocked"}
          </StatusPill>
          <Button
            aria-label="Re-run the document audit"
            disabled={rechecking}
            onClick={() => void recheck()}
            size="small"
            variant="ghost"
          >
            <RefreshCw aria-hidden="true" className={rechecking ? "animate-spin" : ""} />
          </Button>
          <Button onClick={() => openUpload()} size="small" variant="outline">
            <FilePlus2 aria-hidden="true" />
            Add document
          </Button>
          <Button onClick={() => setExportOpen(true)} size="small">
            <PackageCheck aria-hidden="true" />
            Export entry pack
          </Button>
        </div>
      </header>

      <div className="flex h-11 items-center gap-1 overflow-x-auto border-b border-stone-200 bg-white px-3">
        {tabs.map((tab) => (
          <NavLink
            className={({ isActive }) =>
              [
                "-mb-px flex h-11 shrink-0 items-center gap-2 border-b-2 px-2.5 text-[12px] font-medium transition-colors",
                isActive
                  ? "border-indigo-600 text-indigo-700"
                  : "border-transparent text-stone-500 hover:text-stone-900",
              ].join(" ")
            }
            key={tab.to}
            to={tab.to}
          >
            {tab.label}
            {tab.badge}
          </NavLink>
        ))}
        <span className="ml-auto hidden font-mono text-[11px] text-stone-500 lg:inline">
          {shipment.latest_check
            ? `Rules ${shipment.latest_check.rules_version} · checked ${formatTimestamp(shipment.latest_check.created_at)}`
            : "Never audited"}
        </span>
      </div>

      {error ? (
        <div className="px-4 pt-3">
          <ErrorState message={error} onRetry={refresh} />
        </div>
      ) : null}

      <Outlet
        context={
          {
            shipment,
            status,
            valuation,
            refresh,
            openUpload,
          } satisfies ShipmentFileContext
        }
      />

      <UploadDocumentDialog
        defaultDocumentType={uploadType}
        onOpenChange={setUploadOpen}
        onUploaded={() => {
          refresh();
          void recheck();
        }}
        open={uploadOpen}
        shipmentId={id}
      />
      <ExportPackDialog
        onOpenChange={setExportOpen}
        open={exportOpen}
        reference={shipment.reference}
        shipmentId={id}
      />
    </div>
  );
}
