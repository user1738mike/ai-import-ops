import { Building2, CreditCard, Loader2, ShieldCheck, UserRound } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";

import { Mono } from "../../components/data/mono";
import { LoadingState } from "../../components/data/states";
import { StatusPill } from "../../components/data/status-pill";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { Dialog, DialogContent } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { updateWorkspace } from "../../lib/api";
import { formatShortDate } from "../../lib/utils";
import { useWorkspace } from "../../lib/workspace-store";
import { InboxSettingsCard } from "./inbox-settings-card";

/**
 * Settings reads from GET /api/accounts/auth/me/. The one editable value is the
 * agency KRA PIN, because it has a real write path: PATCH
 * /api/accounts/workspaces/{id}/ (owner/admin only, format-validated server-side).
 *
 * TODO: missing endpoint PATCH /api/accounts/auth/me/ (profile + workspace name),
 * after which the identity card can become a form too.
 */
export function SettingsPage() {
  const { me, meLoading, meError, refreshMe, clients } = useWorkspace();
  const [pinOpen, setPinOpen] = useState(false);

  return (
    <div className="w-full px-3 py-3">
      <div className="flex flex-wrap items-end justify-between gap-2 px-1">
        <div>
          <h1 className="text-[16px] font-semibold tracking-tight text-stone-900">Settings</h1>
          <p className="mt-0.5 text-[12px] text-stone-500">
            Account, workspace, and plan as the server reports them.
          </p>
        </div>
        <Button onClick={refreshMe} size="small" variant="outline">
          Refresh
        </Button>
      </div>

      {meLoading && !me ? (
        <Card className="mt-3">
          <LoadingState label="Fetching the workspace profile…" />
        </Card>
      ) : meError && !me ? (
        <div className="mt-3">
          <Alert
            action={
              <Button onClick={refreshMe} size="xs" variant="outline">
                Retry Request
              </Button>
            }
            title="Profile unavailable"
            tone="error"
          >
            {meError}
          </Alert>
        </div>
      ) : me ? (
        <div className="mt-3 grid grid-cols-1 gap-2 lg:grid-cols-2">
          <Card className="p-4">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
              <UserRound aria-hidden="true" className="size-3.5 text-stone-400" />
              Account
            </p>
            <dl className="mt-2 space-y-1.5 text-[12px]">
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-stone-500">Username</dt>
                <dd className="font-mono text-[12px] text-stone-900">{me.user?.username ?? "—"}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-stone-500">Email</dt>
                <dd className="font-mono text-[12px] text-stone-900">{me.user?.email ?? "—"}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-stone-500">Company</dt>
                <dd className="text-[12px] font-medium text-stone-900">
                  {me.profile.company_name || "—"}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-stone-500">Phone</dt>
                <dd className="font-mono text-[12px] text-stone-900">{me.profile.phone || "—"}</dd>
              </div>
            </dl>
            <p className="mt-3 border-t border-stone-100 pt-2 text-[11px] text-stone-400">
              Editing arrives with the profile endpoint; nothing here is editable today.
            </p>
          </Card>

          <Card className="p-4">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
              <Building2 aria-hidden="true" className="size-3.5 text-stone-400" />
              Workspace
            </p>
            <div className="mt-2 flex items-baseline justify-between gap-3">
              <span className="text-[13px] font-medium text-stone-900">
                {me.active_workspace?.name ?? "No active workspace"}
              </span>
              <Mono className="text-[11px] text-stone-500">
                {me.active_workspace ? `WS-${me.active_workspace.id}` : "—"}
              </Mono>
            </div>
            <dl className="mt-2 space-y-1.5 text-[12px]">
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-stone-500">Importer clients</dt>
                <dd className="font-mono text-[12px] tabular-nums text-stone-900">
                  {clients.length}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-stone-500">Workspaces on this account</dt>
                <dd className="font-mono text-[12px] tabular-nums text-stone-900">
                  {me.workspaces.length}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-stone-500">Agency KRA PIN</dt>
                <dd className="flex items-center gap-2">
                  {me.active_workspace?.kra_pin ? (
                    <Mono className="text-[12px] text-stone-900">{me.active_workspace.kra_pin}</Mono>
                  ) : (
                    <span className="text-[11px] font-medium text-amber-700">PIN not set</span>
                  )}
                  <Button
                    disabled={!me.active_workspace}
                    onClick={() => setPinOpen(true)}
                    size="xs"
                    variant="outline"
                  >
                    Set PIN
                  </Button>
                </dd>
              </div>
            </dl>
            <div className="mt-3 flex items-center gap-2 border-t border-stone-100 pt-2">
              <ShieldCheck aria-hidden="true" className="size-3.5 text-emerald-600" />
              <p className="text-[11px] text-stone-500">
                Every shipment is tenant-scoped to this workspace server-side.
              </p>
            </div>
          </Card>

          <Card className="p-4 lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                <CreditCard aria-hidden="true" className="size-3.5 text-stone-400" />
                Plan &amp; usage
              </p>
              <StatusPill tone={me.plan.configured ? "indigo" : "amber"}>
                {me.plan.configured ? me.plan.label : "Plan not configured"}
              </StatusPill>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-4">
              <div className="rounded-md border border-stone-200 bg-stone-50 p-2">
                <p className="text-[10px] uppercase tracking-wider text-stone-500">Subscription</p>
                <Mono className="mt-0.5 block text-[13px] font-semibold text-stone-900">
                  {me.plan.subscription_amount
                    ? `${me.plan.currency ?? ""} ${me.plan.subscription_amount}`
                    : "—"}
                </Mono>
              </div>
              <div className="rounded-md border border-stone-200 bg-stone-50 p-2">
                <p className="text-[10px] uppercase tracking-wider text-stone-500">Per shipment</p>
                <Mono className="mt-0.5 block text-[13px] font-semibold text-stone-900">
                  {me.plan.per_shipment_amount
                    ? `${me.plan.currency ?? ""} ${me.plan.per_shipment_amount}`
                    : "—"}
                </Mono>
              </div>
              <div className="rounded-md border border-stone-200 bg-stone-50 p-2">
                <p className="text-[10px] uppercase tracking-wider text-stone-500">
                  Processed this cycle
                </p>
                <Mono className="mt-0.5 block text-[13px] font-semibold text-stone-900">
                  {me.usage.processed_shipments}
                </Mono>
              </div>
              <div className="rounded-md border border-stone-200 bg-stone-50 p-2">
                <p className="text-[10px] uppercase tracking-wider text-stone-500">Cycle</p>
                <p className="mt-0.5 font-mono text-[11px] tabular-nums text-stone-800">
                  {formatShortDate(me.usage.cycle_start)} → {formatShortDate(me.usage.cycle_end)}
                </p>
              </div>
            </div>
            <div className="mt-2 flex items-center justify-between border-t border-stone-100 pt-2">
              <p className="text-[11px] text-stone-500">
                Cycle day {me.plan.cycle_day ?? "—"} · amounts are configuration, never charged here.
              </p>
              <Link
                className="text-[11px] font-semibold text-indigo-700 hover:underline"
                to="/billing"
              >
                Open Billing &amp; Usage
              </Link>
            </div>
          </Card>

          <InboxSettingsCard />

          <Card className="p-4 lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  Supplier layouts
                </p>
                <p className="mt-1 text-[12px] text-stone-500">
                  Structures learned from your suppliers' own documents, used to read the next ones.
                </p>
              </div>
              <Link
                className="text-[11px] font-semibold text-indigo-700 hover:underline"
                to="/settings/layouts"
              >
                Open supplier layouts
              </Link>
            </div>
          </Card>
        </div>
      ) : (
        <div className="mt-3 flex items-center gap-2 text-[13px] text-stone-500" role="status">
          <Loader2 aria-hidden="true" className="size-4 animate-spin text-indigo-600" />
          Reading the workspace profile…
        </div>
      )}

      {me?.active_workspace ? (
        <AgencyPinDialog
          currentPin={me.active_workspace.kra_pin ?? ""}
          onOpenChange={setPinOpen}
          onSaved={refreshMe}
          open={pinOpen}
          workspaceId={me.active_workspace.id}
        />
      ) : null}
    </div>
  );
}

const KRA_PIN_PATTERN = /^[A-Z][0-9]{9}[A-Z]$/;

/**
 * The agency's KRA PIN. Validated here for shape only and again on the server;
 * a blank value clears it, which is why the header must render "PIN not set"
 * rather than an empty chip.
 */
function AgencyPinDialog({
  open,
  onOpenChange,
  workspaceId,
  currentPin,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: number;
  currentPin: string;
  onSaved: () => void;
}) {
  const [value, setValue] = useState(currentPin);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const normalised = value.trim().toUpperCase();
  const valid = normalised === "" || KRA_PIN_PATTERN.test(normalised);

  async function save() {
    setError(null);
    if (!valid) {
      setError("A KRA PIN is one letter, nine digits and one letter — for example P051234567X.");
      return;
    }
    setSaving(true);
    try {
      await updateWorkspace(workspaceId, { kra_pin: normalised });
      onSaved();
      onOpenChange(false);
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Could not save the KRA PIN.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className="w-[min(96vw,440px)]"
        description="Printed on the terminal header and the entry pack. Leave blank to clear it."
        title="Agency KRA PIN"
      >
        <div className="space-y-3 p-4">
          <div className="space-y-1.5">
            <Label htmlFor="kra-pin">KRA PIN</Label>
            <Input
              autoComplete="off"
              className="font-mono uppercase"
              id="kra-pin"
              maxLength={11}
              onChange={(event) => setValue(event.target.value)}
              placeholder="P051234567X"
              value={value}
            />
            <p className="text-[11px] text-stone-500">
              Format: one letter, nine digits, one letter. The platform stores it; KRA verifies it in
              pre-flight.
            </p>
          </div>
          {error ? <Alert title="Could not save" tone="error">{error}</Alert> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => onOpenChange(false)} size="small" variant="outline">
              Cancel
            </Button>
            <Button disabled={saving || !valid} onClick={() => void save()} size="small">
              {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
              Save PIN
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
