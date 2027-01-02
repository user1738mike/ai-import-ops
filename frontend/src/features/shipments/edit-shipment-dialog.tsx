import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Dialog, DialogContent } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { useToast } from "../../components/ui/toast";
import {
  createImporterClient,
  getImporterClients,
  updateShipment,
} from "../../lib/api";
import type {
  ImporterClient,
  Shipment,
  ShipmentPatchInput,
  TransportMode,
} from "../../lib/types";
import { clearanceStageLabels, cn } from "../../lib/utils";

/** Fields an export-pack Resolve button can deep-link this dialog to. */
export type EditShipmentFocusField = "bill_or_awb_number" | "importer_client";

const TRANSPORT_MODES: { label: string; value: TransportMode }[] = [
  { label: "Sea", value: "sea" },
  { label: "Air", value: "air" },
  { label: "Road", value: "road" },
  { label: "Rail", value: "rail" },
];

const INCOTERMS = ["FOB", "CIF", "CFR", "EXW", "DDP"];

const PORT_OF_LOADING_OPTIONS = [
  { code: "CNSHA", label: "CNSHA · Shanghai" },
  { code: "CNNGB", label: "CNNGB · Ningbo" },
  { code: "CNSZX", label: "CNSZX · Shenzhen" },
  { code: "CNTAO", label: "CNTAO · Qingdao" },
  { code: "HKHKG", label: "HKHKG · Hong Kong" },
  { code: "SGSIN", label: "SGSIN · Singapore" },
  { code: "INNSA", label: "INNSA · Nhava Sheva" },
  { code: "AEDXB", label: "AEDXB · Jebel Ali (Dubai)" },
  { code: "TRMER", label: "TRMER · Mersin" },
  { code: "KEMBA", label: "KEMBA · Mombasa" },
];

const PORT_OF_DISCHARGE_OPTIONS = [
  { code: "KEMBA", label: "KEMBA · Mombasa" },
  { code: "KENBO", label: "KENBO · Nairobi" },
  { code: "KEMLB", label: "KEMLB · Malaba" },
  { code: "KEBUS", label: "KEBUS · Busia" },
  { code: "HKHKG", label: "HKHKG · Hong Kong" },
  { code: "CNSHA", label: "CNSHA · Shanghai" },
  { code: "SGSIN", label: "SGSIN · Singapore" },
  { code: "INNSA", label: "INNSA · Nhava Sheva" },
];

/** Keep a port already on the shipment selectable even if it is unlisted. */
function withCurrentPort(
  options: { code: string; label: string }[],
  current: string,
): { code: string; label: string }[] {
  const code = current.trim().toUpperCase();
  if (!code || options.some((option) => option.code === code)) return options;
  return [{ code, label: code }, ...options];
}

function autoFreeDays(mode: TransportMode): string {
  if (mode === "sea") return "4";
  if (mode === "air") return "2";
  return "";
}

interface EditShipmentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  shipment: Shipment;
  /** Field to focus/highlight on open (export-pack Resolve deep links). */
  focusField?: EditShipmentFocusField | null;
  /**
   * Called after a successful PATCH with `true`, so the shell can invalidate
   * the shipment detail (its `refresh()`) and mark a run pre-flight stale.
   */
  onSaved?: (changed: boolean) => void | Promise<void>;
}

/**
 * Edit a shipment's routing metadata after the file exists.
 *
 * Saves with PATCH /api/shipments/{id}/ via `updateShipment`, sending only
 * the fields that actually changed. Reference and clearance stage are shown
 * read-only: the reference is generated, and the stage moves only through
 * the milestone advance.
 */
export function EditShipmentDialog({
  focusField = null,
  onOpenChange,
  onSaved,
  open,
  shipment,
}: EditShipmentDialogProps) {
  const { pushToast } = useToast();
  const [importerName, setImporterName] = useState("");
  const [billOrAwb, setBillOrAwb] = useState("");
  const [transportMode, setTransportMode] = useState<TransportMode>("");
  const [incoterm, setIncoterm] = useState("");
  const [portOfLoading, setPortOfLoading] = useState("");
  const [portOfDischarge, setPortOfDischarge] = useState("");
  const [ataDate, setAtaDate] = useState("");
  const [freeDays, setFreeDays] = useState("");
  const [demurrageRate, setDemurrageRate] = useState("");
  const [importerClientValue, setImporterClientValue] = useState("none");
  const [clientSearch, setClientSearch] = useState("");
  const [clients, setClients] = useState<ImporterClient[]>([]);
  const [clientsError, setClientsError] = useState<string | null>(null);
  const [highlightedField, setHighlightedField] =
    useState<EditShipmentFocusField | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showNewClient, setShowNewClient] = useState(false);
  const [newClientName, setNewClientName] = useState("");
  const [newClientTaxId, setNewClientTaxId] = useState("");
  const [newClientEmail, setNewClientEmail] = useState("");
  const [newClientPhone, setNewClientPhone] = useState("");
  const [newClientError, setNewClientError] = useState<string | null>(null);
  const [creatingClient, setCreatingClient] = useState(false);
  const billInputRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef(false);

  // Initialise the form from the shipment each time the dialog opens, and
  // load the workspace's importer clients. The was-open guard stops a
  // post-save refresh() (which replaces `shipment`) from clobbering edits.
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setImporterName(shipment.importer_name);
    setBillOrAwb(shipment.bill_or_awb_number ?? "");
    setTransportMode(shipment.transport_mode ?? "");
    setIncoterm(shipment.incoterm ?? "");
    setPortOfLoading(shipment.port_of_loading ?? "");
    setPortOfDischarge(shipment.port_of_discharge ?? "");
    setAtaDate(shipment.ata_date ?? "");
    setFreeDays(
      shipment.free_days_allowed === null || shipment.free_days_allowed === undefined
        ? ""
        : String(shipment.free_days_allowed),
    );
    setDemurrageRate(shipment.daily_demurrage_rate ?? "");
    setImporterClientValue(
      shipment.importer_client ? String(shipment.importer_client) : "none",
    );
    setClientSearch("");
    setSaveError(null);
    setShowNewClient(false);
    setNewClientError(null);

    const controller = new AbortController();
    getImporterClients(controller.signal)
      .then((loaded) => {
        setClients(loaded);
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
  }, [open, shipment]);

  // Deep-link focus from the export pack: highlight the field and move
  // keyboard focus into it once the dialog has mounted.
  useEffect(() => {
    if (!open || !focusField) return;
    setHighlightedField(focusField);
    const timer = window.setTimeout(() => {
      if (focusField === "bill_or_awb_number") {
        billInputRef.current?.focus();
      } else {
        document.getElementById("edit-shipment-client")?.focus();
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [focusField, open]);

  const selectedClientId =
    importerClientValue === "none" ? null : Number(importerClientValue);
  const selectedClient =
    clients.find((client) => client.id === selectedClientId) ?? null;
  const clientHasPin = Boolean(selectedClient?.tax_id?.trim());
  const visibleClients = clients.filter((client) => {
    if (client.id === selectedClientId) return true;
    const term = clientSearch.trim().toLowerCase();
    return !term || client.name.toLowerCase().includes(term);
  });

  function handleTransportMode(value: string) {
    const next = value as TransportMode;
    const previousAuto = autoFreeDays(transportMode);
    setTransportMode(next);
    // Auto-fill free days — Sea 4 / Air 2 — without overwriting a value the
    // clerk deliberately set for the route they are leaving.
    if (!freeDays.trim() || freeDays.trim() === previousAuto) {
      setFreeDays(autoFreeDays(next));
    }
  }

  async function createNewClient() {
    if (!newClientName.trim()) {
      setNewClientError("A client name is required.");
      return;
    }
    setCreatingClient(true);
    setNewClientError(null);
    try {
      const created = await createImporterClient({
        name: newClientName.trim(),
        ...(newClientTaxId.trim()
          ? { tax_id: newClientTaxId.trim().toUpperCase() }
          : {}),
        ...(newClientEmail.trim() ? { email: newClientEmail.trim() } : {}),
        ...(newClientPhone.trim() ? { phone: newClientPhone.trim() } : {}),
      });
      setClients((current) =>
        [...current, created].sort((a, b) => a.name.localeCompare(b.name)),
      );
      setImporterClientValue(String(created.id));
      setShowNewClient(false);
      setNewClientName("");
      setNewClientTaxId("");
      setNewClientEmail("");
      setNewClientPhone("");
      pushToast({ title: "Importer client created" });
    } catch (requestError) {
      setNewClientError(
        requestError instanceof Error
          ? requestError.message
          : "Could not create the importer client.",
      );
    } finally {
      setCreatingClient(false);
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const patch: ShipmentPatchInput = {};
    const name = importerName.trim();
    if (name !== shipment.importer_name.trim()) patch.importer_name = name;
    if (selectedClientId !== (shipment.importer_client ?? null)) {
      patch.importer_client = selectedClientId;
    }
    const bill = billOrAwb.trim();
    if (bill !== (shipment.bill_or_awb_number ?? "").trim()) {
      patch.bill_or_awb_number = bill;
    }
    if (transportMode !== (shipment.transport_mode ?? "")) {
      patch.transport_mode = transportMode;
    }
    const nextIncoterm = incoterm.trim().toUpperCase();
    if (nextIncoterm !== (shipment.incoterm ?? "").trim().toUpperCase()) {
      patch.incoterm = nextIncoterm;
    }
    const nextPol = portOfLoading.trim().toUpperCase();
    if (nextPol !== (shipment.port_of_loading ?? "").trim().toUpperCase()) {
      patch.port_of_loading = nextPol;
    }
    const nextPod = portOfDischarge.trim().toUpperCase();
    if (nextPod !== (shipment.port_of_discharge ?? "").trim().toUpperCase()) {
      patch.port_of_discharge = nextPod;
    }
    const nextAta = ataDate || null;
    if (nextAta !== (shipment.ata_date ?? null)) patch.ata_date = nextAta;
    const nextFreeDays = freeDays.trim() === "" ? null : Number(freeDays);
    if (
      nextFreeDays !== null &&
      (!Number.isInteger(nextFreeDays) || nextFreeDays < 0)
    ) {
      setSaveError("Free days allowed must be a whole number of 0 or more.");
      return;
    }
    if (nextFreeDays !== (shipment.free_days_allowed ?? null)) {
      patch.free_days_allowed = nextFreeDays;
    }
    const nextRate = demurrageRate.trim() === "" ? null : demurrageRate.trim();
    if (nextRate !== (shipment.daily_demurrage_rate ?? null)) {
      patch.daily_demurrage_rate = nextRate;
    }

    if (!Object.keys(patch).length) {
      onOpenChange(false);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      // PATCH /api/shipments/{id}/ with only the changed metadata fields.
      await updateShipment(shipment.id, patch);
      pushToast({ title: "Shipment updated" });
      await onSaved?.(true);
      onOpenChange(false);
    } catch (requestError) {
      setSaveError(
        requestError instanceof Error
          ? requestError.message
          : "Could not save the shipment.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        description="Routing and importer details the KRA pre-flight reads. Changes invalidate the shipment detail and mark a run pre-flight stale."
        title="Edit shipment"
      >
        <form className="space-y-3 px-4 py-4" onSubmit={(event) => void save(event)}>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor="edit-shipment-reference">Reference</Label>
              <Input
                id="edit-shipment-reference"
                readOnly
                value={shipment.reference}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="edit-shipment-stage">Clearance stage</Label>
              <Input
                id="edit-shipment-stage"
                readOnly
                value={
                  clearanceStageLabels[shipment.clearance_stage] ??
                  shipment.clearance_stage
                }
              />
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="edit-shipment-importer">Importer name</Label>
            <Input
              id="edit-shipment-importer"
              onChange={(event) => setImporterName(event.currentTarget.value)}
              placeholder="Nairobi Retail Ltd"
              value={importerName}
            />
          </div>

          <div
            className={cn(
              "space-y-1",
              highlightedField === "importer_client" &&
                "rounded-md p-2 ring-2 ring-indigo-500",
            )}
          >
            <Label htmlFor="edit-shipment-client">Importer client</Label>
            <Input
              aria-label="Search importer clients"
              onChange={(event) => setClientSearch(event.currentTarget.value)}
              placeholder="Search clients…"
              value={clientSearch}
            />
            <Select
              onValueChange={(value) => {
                setImporterClientValue(value);
                if (highlightedField === "importer_client") {
                  setHighlightedField(null);
                }
              }}
              value={importerClientValue}
            >
              <SelectTrigger id="edit-shipment-client">
                <SelectValue placeholder="No client linked" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">No client linked</SelectItem>
                {visibleClients.map((client) => (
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
            {selectedClient && !clientHasPin ? (
              <Alert tone="warning">
                This client has no KRA PIN. Add one in{" "}
                <Link className="font-medium underline" to="/clients">
                  Settings → Importer clients
                </Link>{" "}
                so the PIN check can run.
              </Alert>
            ) : null}
            <div>
              <Button
                onClick={() => setShowNewClient((current) => !current)}
                size="xs"
                type="button"
                variant="ghost"
              >
                + New importer client
              </Button>
            </div>
            {showNewClient ? (
              <div className="space-y-2 rounded-md border border-stone-200 p-3">
                <p className="text-[12px] font-semibold text-stone-800">
                  New importer client
                </p>
                {newClientError ? (
                  <Alert tone="error">{newClientError}</Alert>
                ) : null}
                <div className="space-y-1">
                  <Label htmlFor="edit-shipment-new-client-name">Client name</Label>
                  <Input
                    id="edit-shipment-new-client-name"
                    onChange={(event) =>
                      setNewClientName(event.currentTarget.value)
                    }
                    placeholder="Nairobi Retail Ltd"
                    value={newClientName}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <Label htmlFor="edit-shipment-new-client-pin">
                      KRA PIN (tax ID)
                    </Label>
                    <Input
                      id="edit-shipment-new-client-pin"
                      onChange={(event) =>
                        setNewClientTaxId(event.currentTarget.value)
                      }
                      placeholder="P051234567X"
                      value={newClientTaxId}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="edit-shipment-new-client-email">Email</Label>
                    <Input
                      id="edit-shipment-new-client-email"
                      onChange={(event) =>
                        setNewClientEmail(event.currentTarget.value)
                      }
                      placeholder="ops@example.co.ke"
                      type="email"
                      value={newClientEmail}
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="edit-shipment-new-client-phone">Phone</Label>
                  <Input
                    id="edit-shipment-new-client-phone"
                    onChange={(event) =>
                      setNewClientPhone(event.currentTarget.value)
                    }
                    placeholder="+254 20 555 0100"
                    value={newClientPhone}
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    onClick={() => setShowNewClient(false)}
                    size="small"
                    type="button"
                    variant="ghost"
                  >
                    Cancel
                  </Button>
                  <Button
                    disabled={creatingClient || !newClientName.trim()}
                    onClick={() => void createNewClient()}
                    size="small"
                    type="button"
                  >
                    Create client
                  </Button>
                </div>
              </div>
            ) : null}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div
              className={cn(
                "space-y-1",
                highlightedField === "bill_or_awb_number" &&
                  "rounded-md p-2 ring-2 ring-indigo-500",
              )}
            >
              <Label htmlFor="edit-shipment-bl">B/L or AWB number</Label>
              <Input
                id="edit-shipment-bl"
                onChange={(event) => {
                  setBillOrAwb(event.currentTarget.value);
                  if (highlightedField === "bill_or_awb_number") {
                    setHighlightedField(null);
                  }
                }}
                placeholder="MSKU9048210"
                ref={billInputRef}
                value={billOrAwb}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="edit-shipment-mode">Transport mode</Label>
              <Select onValueChange={handleTransportMode} value={transportMode}>
                <SelectTrigger id="edit-shipment-mode">
                  <SelectValue placeholder="Mode unset" />
                </SelectTrigger>
                <SelectContent>
                  {TRANSPORT_MODES.map((mode) => (
                    <SelectItem key={mode.value} value={mode.value}>
                      {mode.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="edit-shipment-incoterm">Incoterms</Label>
              <Select onValueChange={setIncoterm} value={incoterm}>
                <SelectTrigger id="edit-shipment-incoterm">
                  <SelectValue placeholder="Incoterm unset" />
                </SelectTrigger>
                <SelectContent>
                  {INCOTERMS.map((term) => (
                    <SelectItem key={term} value={term}>
                      {term}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="edit-shipment-pol">Port of loading</Label>
              <Select onValueChange={setPortOfLoading} value={portOfLoading}>
                <SelectTrigger id="edit-shipment-pol">
                  <SelectValue placeholder="Select port of loading" />
                </SelectTrigger>
                <SelectContent>
                  {withCurrentPort(PORT_OF_LOADING_OPTIONS, portOfLoading).map(
                    (port) => (
                      <SelectItem key={port.code} value={port.code}>
                        {port.label}
                      </SelectItem>
                    ),
                  )}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="edit-shipment-pod">Port of discharge</Label>
              <Select onValueChange={setPortOfDischarge} value={portOfDischarge}>
                <SelectTrigger id="edit-shipment-pod">
                  <SelectValue placeholder="Select port of discharge" />
                </SelectTrigger>
                <SelectContent>
                  {withCurrentPort(
                    PORT_OF_DISCHARGE_OPTIONS,
                    portOfDischarge,
                  ).map((port) => (
                    <SelectItem key={port.code} value={port.code}>
                      {port.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="edit-shipment-ata">ATA date</Label>
              <Input
                id="edit-shipment-ata"
                onChange={(event) => setAtaDate(event.currentTarget.value)}
                type="date"
                value={ataDate}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="edit-shipment-free-days">Free days allowed</Label>
              <Input
                id="edit-shipment-free-days"
                min={0}
                onChange={(event) => setFreeDays(event.currentTarget.value)}
                placeholder="Route default"
                step={1}
                type="number"
                value={freeDays}
              />
              <p className="text-[11px] text-stone-500">
                Blank uses the route default (Sea 4 · Air 2).
              </p>
            </div>
            <div className="col-span-2 space-y-1">
              <Label htmlFor="edit-shipment-demurrage">
                Daily demurrage rate (optional)
              </Label>
              <Input
                id="edit-shipment-demurrage"
                min={0}
                onChange={(event) => setDemurrageRate(event.currentTarget.value)}
                placeholder="Not configured"
                step="any"
                type="number"
                value={demurrageRate}
              />
              <p className="text-[11px] text-stone-500">
                Leave blank means “not configured”.
              </p>
            </div>
          </div>

          {saveError ? <Alert tone="error">{saveError}</Alert> : null}

          <div className="flex justify-end gap-2 border-t border-stone-100 pt-3">
            <Button
              onClick={() => onOpenChange(false)}
              size="small"
              type="button"
              variant="ghost"
            >
              Cancel
            </Button>
            <Button
              disabled={saving || !importerName.trim()}
              size="small"
              type="submit"
            >
              {saving ? "Saving…" : "Save shipment"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
