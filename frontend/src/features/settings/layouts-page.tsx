import { ArrowLeft, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { Mono } from "../../components/data/mono";
import { EmptyState, ErrorState, LoadingState } from "../../components/data/states";
import { StatusPill } from "../../components/data/status-pill";
import { Button, buttonVariants } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { useToast } from "../../components/ui/toast";
import {
  deleteSupplierLayout,
  getSupplierLayouts,
  relearnSupplierLayout,
} from "../../lib/api";
import type { SupplierLayout } from "../../lib/types";
import { formatTimestamp } from "../../lib/utils";

// Mirrors the server gate: a layout only steers extraction once five
// documents from the supplier have been counted toward it.
const LEARNED_SAMPLES = 5;

function confidencePercent(confidence: string): string {
  const value = Number.parseFloat(confidence);
  return Number.isFinite(value) ? `${Math.round(value * 100)}%` : "—";
}

/**
 * The supplier layout library for this workspace.
 *
 * A layout is learned from the headings a supplier prints, after five of
 * its documents; from then on extraction reads those headings directly
 * instead of spending a generic prompt. Re-learn recomputes a layout's
 * confidence from the documents filed under it; delete forgets it (the
 * next document from that supplier starts learning again).
 */
export function SupplierLayoutsPage() {
  const { pushToast } = useToast();
  const [layouts, setLayouts] = useState<SupplierLayout[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<number | null>(null);

  const load = useCallback(() => {
    const controller = new AbortController();
    setLoading(true);
    getSupplierLayouts(controller.signal)
      .then((response) => {
        setLayouts(response);
        setError(null);
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          requestError instanceof Error
            ? requestError.message
            : "Could not load the learned layouts.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => load(), [load]);

  async function relearn(layout: SupplierLayout) {
    setBusyId(layout.id);
    try {
      const refreshed = await relearnSupplierLayout(layout.id);
      setLayouts((current) =>
        (current ?? []).map((row) => (row.id === refreshed.id ? refreshed : row)),
      );
      pushToast({
        description: `${refreshed.supplier_name} now reads at ${confidencePercent(refreshed.confidence)} over ${refreshed.sample_count} sample(s).`,
        title: "Layout re-learned",
      });
    } catch (requestError) {
      pushToast({
        description:
          requestError instanceof Error
            ? requestError.message
            : "The layout could not be re-learned.",
        title: "Re-learn failed",
        tone: "error",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function remove(layout: SupplierLayout) {
    setBusyId(layout.id);
    try {
      await deleteSupplierLayout(layout.id);
      setLayouts((current) => (current ?? []).filter((row) => row.id !== layout.id));
      setConfirmingDeleteId(null);
      pushToast({
        description: `${layout.supplier_name} will be learned again from its next documents.`,
        title: "Layout deleted",
      });
    } catch (requestError) {
      pushToast({
        description:
          requestError instanceof Error ? requestError.message : "The layout could not be deleted.",
        title: "Delete failed",
        tone: "error",
      });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="w-full px-3 py-3">
      <div className="flex flex-wrap items-end justify-between gap-2 px-1">
        <div>
          <Link
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 hover:underline"
            to="/settings"
          >
            <ArrowLeft aria-hidden="true" className="size-3.5" />
            Settings
          </Link>
          <h1 className="mt-1 text-[16px] font-semibold tracking-tight text-stone-900">
            Supplier layouts
          </h1>
          <p className="mt-0.5 max-w-xl text-[12px] text-stone-500">
            Structures this workspace has learned from its suppliers' own documents. A layout steers
            extraction from the fifth document onward; confidence is the average heading similarity
            of the samples counted against it.
          </p>
        </div>
        <Button
          onClick={() => {
            setConfirmingDeleteId(null);
            load();
          }}
          size="small"
          variant="outline"
        >
          <RefreshCw aria-hidden="true" className="size-3.5" />
          Refresh
        </Button>
      </div>

      {loading && layouts === null ? (
        <Card className="mt-3">
          <LoadingState label="Fetching learned layouts…" />
        </Card>
      ) : error && layouts === null ? (
        <div className="mt-3">
          <ErrorState message={error} onRetry={load} title="Layouts unavailable" />
        </div>
      ) : layouts && layouts.length === 0 ? (
        <EmptyState
          action={
            <Link className={buttonVariants({ variant: "outline", size: "small" })} to="/queue">
              Open the exception queue
            </Link>
          }
          description="Nothing has been learned yet. After five documents from the same supplier, their shared layout is remembered and used to read the next ones. File documents from the queue or a shipment to start learning."
          title="No layouts learned yet"
        />
      ) : (
        <Card className="mt-3 overflow-x-auto p-0">
          <table className="w-full min-w-[720px] text-left text-[12px]">
            <thead>
              <tr className="border-b border-stone-200 text-[10px] uppercase tracking-wider text-stone-500">
                <th className="px-3 py-2 font-semibold">Supplier</th>
                <th className="px-3 py-2 font-semibold">Document type</th>
                <th className="px-3 py-2 font-semibold">Confidence</th>
                <th className="px-3 py-2 font-semibold">Samples</th>
                <th className="px-3 py-2 font-semibold">Last seen</th>
                <th className="px-3 py-2 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {(layouts ?? []).map((layout) => {
                const busy = busyId === layout.id;
                const confirming = confirmingDeleteId === layout.id;
                const learned = layout.sample_count >= LEARNED_SAMPLES;
                return (
                  <tr className="border-b border-stone-100 last:border-0" key={layout.id}>
                    <td className="px-3 py-2.5">
                      <span className="font-medium text-stone-900">{layout.supplier_name}</span>
                      <span className="mt-1 block">
                        <StatusPill tone={learned ? "indigo" : "amber"}>
                          {learned
                            ? "Learned"
                            : `Learning · ${layout.sample_count} of ${LEARNED_SAMPLES}`}
                        </StatusPill>
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-stone-700">{layout.document_type_label}</td>
                    <td className="px-3 py-2.5">
                      <Mono className="tabular-nums text-stone-900">
                        {confidencePercent(layout.confidence)}
                      </Mono>
                    </td>
                    <td className="px-3 py-2.5">
                      <Mono className="tabular-nums text-stone-900">{layout.sample_count}</Mono>
                    </td>
                    <td className="px-3 py-2.5">
                      <Mono className="text-[11px] text-stone-500">
                        {formatTimestamp(layout.last_seen_at)}
                      </Mono>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex items-center justify-end gap-2">
                        <Button
                          disabled={busy}
                          onClick={() => void relearn(layout)}
                          size="xs"
                          variant="outline"
                        >
                          {busy ? (
                            <Loader2 aria-hidden="true" className="animate-spin" />
                          ) : (
                            <RefreshCw aria-hidden="true" />
                          )}
                          Re-learn
                        </Button>
                        {confirming ? (
                          <>
                            <Button
                              disabled={busy}
                              onClick={() => void remove(layout)}
                              size="xs"
                              variant="destructive"
                            >
                              Confirm delete
                            </Button>
                            <Button
                              disabled={busy}
                              onClick={() => setConfirmingDeleteId(null)}
                              size="xs"
                              variant="outline"
                            >
                              Cancel
                            </Button>
                          </>
                        ) : (
                          <Button
                            aria-label={`Delete layout for ${layout.supplier_name}`}
                            disabled={busy}
                            onClick={() => setConfirmingDeleteId(layout.id)}
                            size="xs"
                            variant="outline"
                          >
                            <Trash2 aria-hidden="true" />
                            Delete
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
