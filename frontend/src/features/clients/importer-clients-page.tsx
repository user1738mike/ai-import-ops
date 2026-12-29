import { Archive, Building2, Loader2, Plus } from "lucide-react";
import { useMemo, useState } from "react";

import { Mono } from "../../components/data/mono";
import { EmptyState, LoadingState } from "../../components/data/states";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { Dialog, DialogContent } from "../../components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../components/ui/table";
import { Alert } from "../../components/ui/alert";
import { archiveImporterClient, setImporterClientTier } from "../../lib/api";
import type { CustomerTier, ImporterClient } from "../../lib/types";
import { formatShortDate } from "../../lib/utils";
import { useClientFilter, useWorkspace } from "../../lib/workspace-store";
import { NewClientDialog } from "./new-client-dialog";

/** The importer register: every client of the active workspace, wired to CRUD. */
export function ImporterClientsPage() {
  const { clients, clientsLoading, clientsError, refreshClients } = useWorkspace();
  const { clientFilter, setClientFilter } = useClientFilter();
  const [newOpen, setNewOpen] = useState(false);
  const [archiving, setArchiving] = useState<ImporterClient | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const count = useMemo(() => clients.length, [clients]);

  async function setTier(client: ImporterClient, tier: CustomerTier | "") {
    setError(null);
    try {
      await setImporterClientTier(client.id, tier);
      refreshClients();
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Could not set the tier.",
      );
    }
  }

  async function archive(client: ImporterClient) {
    setBusy(true);
    setError(null);
    try {
      await archiveImporterClient(client.id);
      if (clientFilter?.id === client.id) setClientFilter(null);
      refreshClients();
      setArchiving(null);
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "Could not archive the client.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="w-full px-3 py-3">
      <div className="flex flex-wrap items-end justify-between gap-2 px-1">
        <div>
          <h1 className="text-[16px] font-semibold tracking-tight text-stone-900">
            Importer Clients
          </h1>
          <p className="mt-0.5 text-[12px] text-stone-500">
            Clients scoped to the active workspace · {count} active
          </p>
        </div>
        <Button onClick={() => setNewOpen(true)} size="small">
          <Plus aria-hidden="true" />
          New importer client
        </Button>
      </div>

      <Card className="mt-3 overflow-hidden">
        <div className="flex items-center justify-between border-b border-stone-200 px-3 py-2">
          <h2 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
            Client register
          </h2>
          {clientFilter ? (
            <Badge tone="indigo">
              Register scoped to {clientFilter.name}
              <button
                aria-label={`Clear importer client filter ${clientFilter.name}`}
                className="ml-1 text-indigo-700 hover:text-indigo-900"
                onClick={() => setClientFilter(null)}
                type="button"
              >
                ×
              </button>
            </Badge>
          ) : null}
        </div>

        {error ? (
          <div className="p-3">
            <Alert action={<Button onClick={() => setError(null)} size="xs" variant="outline">Dismiss</Button>} title="Client action failed" tone="error">
              {error}
            </Alert>
          </div>
        ) : null}

        {clientsLoading ? (
          <LoadingState label="Fetching importer clients…" />
        ) : clientsError ? (
          <div className="p-3">
            <div
              className="flex items-start justify-between gap-3 rounded-lg border border-red-300 bg-red-50 p-4 text-red-900"
              role="alert"
            >
              <div>
                <p className="text-[13px] font-semibold">Clients unavailable</p>
                <p className="mt-0.5 text-[12px]">{clientsError}</p>
              </div>
              <Button onClick={refreshClients} size="small" variant="outline">
                Retry Request
              </Button>
            </div>
          </div>
        ) : clients.length === 0 ? (
          <div className="p-3">
            <EmptyState
              action={
                <Button onClick={() => setNewOpen(true)} size="small">
                  <Plus aria-hidden="true" />
                  Add the first client
                </Button>
              }
              description="Create a client to scope the register, exports, and intake packets to one importer."
              title="No importer clients yet"
            />
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Client</TableHead>
                <TableHead>Contact</TableHead>
                <TableHead>Tax ID</TableHead>
                <TableHead>Tier</TableHead>
                <TableHead>Created</TableHead>
                <TableHead className="text-right">Scope</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {clients.map((client) => (
                <TableRow key={client.id}>
                  <TableCell>
                    <span className="flex items-center gap-2">
                      <Building2 aria-hidden="true" className="size-3.5 text-stone-400" />
                      <span className="text-[13px] font-medium text-stone-900">{client.name}</span>
                      <Mono className="text-[10px] text-stone-400">#{client.id}</Mono>
                    </span>
                  </TableCell>
                  <TableCell>
                    <span className="flex flex-col leading-tight">
                      <Mono className="text-[11px] text-stone-700">{client.email || "—"}</Mono>
                      <Mono className="text-[10px] text-stone-400">{client.phone || "—"}</Mono>
                    </span>
                  </TableCell>
                  <TableCell>
                    <Mono className="text-[11px] text-stone-700">{client.tax_id || "—"}</Mono>
                  </TableCell>
                  <TableCell>
                    {/* The queue ranks and filters by this, so it is settable
                        here rather than only in the admin. */}
                    <select
                      aria-label={`Tier for ${client.name}`}
                      className="rounded-md border border-stone-300 bg-white px-1.5 py-1 font-mono text-[11px] tabular-nums text-stone-700"
                      onChange={(event) =>
                        void setTier(client, event.target.value as CustomerTier | "")
                      }
                      value={client.tier ?? ""}
                    >
                      <option value="">Unranked</option>
                      <option value="A">A</option>
                      <option value="B">B</option>
                      <option value="C">C</option>
                    </select>
                  </TableCell>
                  <TableCell>
                    <Mono className="text-[11px] text-stone-500">
                      {client.created_at ? formatShortDate(client.created_at) : "—"}
                    </Mono>
                  </TableCell>
                  <TableCell className="text-right">
                    {clientFilter?.id === client.id ? (
                      <Badge tone="indigo">Filtering</Badge>
                    ) : (
                      <Button
                        onClick={() => setClientFilter(client)}
                        size="xs"
                        variant="ghost"
                      >
                        Filter register
                      </Button>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      aria-label={`Archive ${client.name}`}
                      onClick={() => setArchiving(client)}
                      size="icon-xs"
                      variant="ghost"
                    >
                      <Archive aria-hidden="true" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      <NewClientDialog onOpenChange={setNewOpen} open={newOpen} />

      <Dialog onOpenChange={(open) => !open && setArchiving(null)} open={archiving !== null}>
        <DialogContent
          description="Archived clients stay in historical shipment files but leave every filter and the intake picker."
          title={`Archive ${archiving?.name ?? "client"}?`}
        >
          <div className="space-y-3 px-4 py-4">
            <p className="text-[13px] text-stone-600">
              The client is deactivated, not deleted: its shipments keep their audit history.
            </p>
            <div className="flex justify-end gap-2 border-t border-stone-100 pt-3">
              <Button onClick={() => setArchiving(null)} size="small" variant="ghost">
                Keep client
              </Button>
              <Button
                disabled={busy}
                onClick={() => archiving && void archive(archiving)}
                size="small"
                variant="destructive"
              >
                {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
                Archive client
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
