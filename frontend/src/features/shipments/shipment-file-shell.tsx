import {
  FilePlus2,
  Loader2,
  PackageCheck,
  Pencil,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NavLink, Outlet, useNavigate, useParams } from "react-router-dom";

import { CopyButton } from "../../components/data/copy-button";
import { useRegisterPageMeta } from "../../components/layout/page-meta";
import { Mono } from "../../components/data/mono";
import { ErrorState, LoadingState } from "../../components/data/states";
import { StatusPill, type PillTone } from "../../components/data/status-pill";
import { Button } from "../../components/ui/button";
import {
  getComplianceStatus,
  getLandedCost,
  getLatestPreflight,
  getShipment,
  runComplianceCheck,
  runPreflight,
} from "../../lib/api";
import type {
  ComplianceStatus,
  DocumentType,
  LandedCostValuation,
  PreflightReport,
  Shipment,
} from "../../lib/types";
import { formatTimestamp, transportModeLabels } from "../../lib/utils";
import { ClientLinkControls } from "./client-link-controls";
import {
  EditShipmentDialog,
  type EditShipmentFocusField,
} from "./edit-shipment-dialog";
import { ExportPackDialog } from "./export-pack-dialog";
import { PreflightReportDialog, type PreflightTarget } from "./preflight-report-dialog";
import { UploadDocumentDialog } from "./upload-document-dialog";

/**
 * A page jump requested by the pre-flight report. The nonce makes two jumps to
 * the same finding distinct, so a second click moves the viewer again.
 */
export interface PreflightFocus extends PreflightTarget {
  nonce: number;
}

export interface ShipmentFileContext {
  shipment: Shipment;
  status: ComplianceStatus | null;
  valuation: LandedCostValuation | null;
  refresh: () => Promise<void>;
  openUpload: (documentType?: DocumentType) => void;
  preflightFocus: PreflightFocus | null;
}

function preflightStaleKey(shipmentId: number): string {
  return `shipment-preflight-stale:${shipmentId}`;
}

function readPreflightStale(shipmentId: number): boolean {
  try {
    return window.sessionStorage.getItem(preflightStaleKey(shipmentId)) === "1";
  } catch {
    return false;
  }
}

function writePreflightStale(shipmentId: number, stale: boolean): void {
  try {
    if (stale) {
      window.sessionStorage.setItem(preflightStaleKey(shipmentId), "1");
    } else {
      window.sessionStorage.removeItem(preflightStaleKey(shipmentId));
    }
  } catch {
    // Storage is a durability nicety (survives F5); the in-memory flag is
    // what the pill reads, so a blocked/full store must not break the flow.
  }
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
  const [preflight, setPreflight] = useState<PreflightReport | null>(null);
  const [preflightOpen, setPreflightOpen] = useState(false);
  const [preflightRunning, setPreflightRunning] = useState(false);
  const [preflightError, setPreflightError] = useState<string | null>(null);
  const [preflightFocus, setPreflightFocus] = useState<PreflightFocus | null>(null);
  const [editShipmentOpen, setEditShipmentOpen] = useState(false);
  const [editShipmentFocus, setEditShipmentFocus] =
    useState<EditShipmentFocusField | null>(null);
  // A pre-flight is a snapshot of the shipment at run time. Editing routing
  // metadata afterwards makes that snapshot stale until it is re-run; the
  // flag lives in session storage so an F5 does not silently revive it.
  const [preflightStale, setPreflightStale] = useState(() =>
    readPreflightStale(id),
  );
  const navigate = useNavigate();

  const refreshWaitersRef = useRef(new Map<number, Array<() => void>>());
  const nonceRef = useRef(0);
  const refresh = useCallback(() => {
    const next = ++nonceRef.current;
    const promise = new Promise<void>((resolve) => {
      const waiters = refreshWaitersRef.current.get(next) ?? [];
      waiters.push(resolve);
      refreshWaitersRef.current.set(next, waiters);
    });
    setNonce(next);
    return promise;
  }, []);

  useRegisterPageMeta({ reference: shipment?.reference });

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const settleWaiters = () => {
      const waiters = refreshWaitersRef.current.get(nonce) ?? [];
      refreshWaitersRef.current.delete(nonce);
      waiters.forEach((resolve) => resolve());
    };
    Promise.all([
      getShipment(id, controller.signal),
      getComplianceStatus(id, controller.signal),
      getLandedCost(id, controller.signal),
      getLatestPreflight(id, controller.signal),
    ])
      .then(([shipmentResult, statusResult, valuationResult, preflightResult]) => {
        setShipment(shipmentResult);
        setStatus(statusResult);
        setValuation(valuationResult.valuation);
        setPreflight(preflightResult);
        setError(null);
        settleWaiters();
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          requestError instanceof Error
            ? requestError.message
            : "Could not load this shipment file.",
        );
        settleWaiters();
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [id, nonce]);

  const openEditShipment = useCallback(
    (field?: EditShipmentFocusField | null) => {
      setEditShipmentFocus(field ?? null);
      setEditShipmentOpen(true);
    },
    [],
  );

  /**
   * After the Edit shipment dialog saves: a real metadata change stales a
   * pre-flight that has already run (B/L, mode, ports, importer client, …),
   * and the shipment detail is invalidated through the same refresh() the
   * Verify screen uses.
   */
  async function handleShipmentEdited(changed: boolean) {
    if (changed && preflight) {
      setPreflightStale(true);
      writePreflightStale(id, true);
    }
    await refresh();
  }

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

  /**
   * Run the eight checks and open the report on the result.
   *
   * The shipment file is refreshed afterwards because the export gate reads the
   * pre-flight that was just saved: a header pill that says "Blocked" beside an
   * export dialog that thinks nothing changed would be two truths.
   */
  async function runPreflightNow() {
    setPreflightRunning(true);
    setPreflightError(null);
    try {
      const report = await runPreflight(id);
      setPreflight(report);
      setPreflightStale(false);
      writePreflightStale(id, false);
      setPreflightOpen(true);
      refresh();
    } catch (requestError) {
      setPreflightError(
        requestError instanceof Error
          ? requestError.message
          : "Could not run the KRA pre-flight.",
      );
      setPreflightOpen(true);
    } finally {
      setPreflightRunning(false);
    }
  }

  const openFinding = useCallback(
    (target: PreflightTarget) => {
      setPreflightFocus((current) => ({ ...target, nonce: (current?.nonce ?? 0) + 1 }));
      navigate(`/shipments/${id}/verify`);
    },
    [id, navigate],
  );

  const auditBadge = useMemo(() => {
    if (!status) return null;
    const unresolved = status.discrepancies.filter((item) => item.unresolved).length;
    return { unresolved, unconfirmed: shipment ? unconfirmedCount(shipment) : 0 };
  }, [shipment, status]);

  const checklist = status?.missing_document_checklist ?? [];
  const checklistUploaded = checklist.filter((item) => item.uploaded).length;
  const missingDocumentTypes = (
    checklist.length
      ? checklist.filter((item) => item.missing).map((item) => item.document_type)
      : (shipment?.audit_status.missing_document_types ?? [])
  ) as DocumentType[];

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
  const preflightIsStale = preflightStale && preflight !== null;
  const preflightLabel = preflightIsStale
    ? "Stale — run again"
    : preflight
      ? preflight.overall_status === "clear"
        ? "Clear"
        : preflight.overall_status === "warned"
          ? "Warned"
          : "Blocked"
      : "not run";
  const preflightTone: PillTone = preflightIsStale
    ? "amber"
    : preflight
      ? preflight.overall_status === "clear"
        ? "emerald"
        : preflight.overall_status === "warned"
          ? "amber"
          : "red"
      : "neutral";

  const tabs = [
    {
      to: `/shipments/${id}/verify`,
      label: "Document audit",
      badge: auditBadge ? (
        <>
          {missingDocumentTypes.length ? (
            <StatusPill tone="amber">
              <span className="font-mono tabular-nums">{missingDocumentTypes.length}</span>{" "}
              missing
            </StatusPill>
          ) : null}
          <span className="font-mono text-[10px] tabular-nums">
            {auditBadge.unresolved} open · {auditBadge.unconfirmed} field
            {auditBadge.unconfirmed === 1 ? "" : "s"}
          </span>
        </>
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
          {missingDocumentTypes.length ? (
            <>
              <StatusPill tone="amber">
                <span className="font-mono tabular-nums">{missingDocumentTypes.length}</span>{" "}
                missing document{missingDocumentTypes.length === 1 ? "" : "s"}
              </StatusPill>
              <Button
                className="hidden border-amber-200 bg-amber-50 text-amber-900 shadow-none hover:bg-amber-100 hover:text-amber-950 md:inline-flex"
                onClick={() => openUpload(missingDocumentTypes[0])}
                size="small"
                variant="outline"
              >
                Upload missing
              </Button>
            </>
          ) : null}
          <StatusPill tone={readinessTone}>
            {ready ? "Ready to lodge" : "Audit blocked"}
          </StatusPill>
          <button
            aria-label="Open the KRA pre-flight report"
            className="rounded-full transition-opacity hover:opacity-80"
            onClick={() => setPreflightOpen(true)}
            type="button"
          >
            <StatusPill tone={preflightTone}>
              Pre-flight: {preflightLabel}
            </StatusPill>
          </button>
          <ClientLinkControls
            link={shipment.client_link ?? null}
            onChanged={refresh}
            shipmentId={shipment.id}
          />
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
          <Button
            onClick={() => openEditShipment()}
            size="small"
            variant="outline"
          >
            <Pencil aria-hidden="true" />
            <span className="hidden sm:inline">Edit shipment</span>
          </Button>
          <Button
            aria-label="Run the KRA pre-flight"
            disabled={preflightRunning}
            onClick={() => void runPreflightNow()}
            size="small"
          >
            {preflightRunning ? (
              <Loader2 aria-hidden="true" className="animate-spin" />
            ) : (
              <ShieldCheck aria-hidden="true" />
            )}
            <span className="hidden lg:inline">Run KRA pre-flight</span>
          </Button>
          <Button onClick={() => setExportOpen(true)} size="small" variant="outline">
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
            preflightFocus,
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
      <EditShipmentDialog
        focusField={editShipmentFocus}
        onOpenChange={(openState) => {
          setEditShipmentOpen(openState);
          if (!openState) setEditShipmentFocus(null);
        }}
        onSaved={(changed) => handleShipmentEdited(changed)}
        open={editShipmentOpen}
        shipment={shipment}
      />
      <ExportPackDialog
        onEditShipment={(field) => {
          setExportOpen(false);
          openEditShipment(field);
        }}
        onOpenChange={setExportOpen}
        open={exportOpen}
        reference={shipment.reference}
        shipmentId={id}
      />
      <PreflightReportDialog
        error={preflightError}
        onJump={openFinding}
        onOpenChange={setPreflightOpen}
        onRun={() => void runPreflightNow()}
        open={preflightOpen}
        reference={shipment.reference}
        report={preflight}
        running={preflightRunning}
        shipmentId={id}
      />
    </div>
  );
}
