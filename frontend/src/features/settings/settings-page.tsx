import { Building2, CreditCard, Loader2, ShieldCheck, UserRound } from "lucide-react";
import { Link } from "react-router-dom";

import { Mono } from "../../components/data/mono";
import { LoadingState } from "../../components/data/states";
import { StatusPill } from "../../components/data/status-pill";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { formatShortDate } from "../../lib/utils";
import { useWorkspace } from "../../lib/workspace-store";

/**
 * Settings is a read-only account surface for now: every value below comes from
 * GET /api/accounts/auth/me/. No editable control is rendered, because there is
 * no profile-update endpoint to wire it to.
 *
 * TODO: missing endpoint PATCH /api/accounts/auth/me/ (profile + workspace name),
 * after which the identity card can become a form.
 */
export function SettingsPage() {
  const { me, meLoading, meError, refreshMe, clients } = useWorkspace();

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
        </div>
      ) : (
        <div className="mt-3 flex items-center gap-2 text-[13px] text-stone-500" role="status">
          <Loader2 aria-hidden="true" className="size-4 animate-spin text-indigo-600" />
          Reading the workspace profile…
        </div>
      )}
    </div>
  );
}
