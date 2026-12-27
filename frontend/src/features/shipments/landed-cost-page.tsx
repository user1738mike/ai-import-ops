import { CircleDollarSign } from "lucide-react";
import { useEffect, useState } from "react";
import { useOutletContext } from "react-router-dom";

import { EmptyState } from "../../components/data/states";
import { StatusPill } from "../../components/data/status-pill";
import { Alert } from "../../components/ui/alert";
import { saveLandedCost } from "../../lib/api";
import type { LandedCostValuation } from "../../lib/types";
import { ValuationForm } from "../landed-cost/valuation-form";
import { ValuationWaterfall } from "../landed-cost/valuation-waterfall";
import { draftFromValuation, toValuationInput } from "../landed-cost/valuation-draft";
import type { ShipmentFileContext } from "./shipment-file-shell";

/** HS codes and the landed-cost waterfall for one shipment. */
export function LandedCostPage() {
  const { shipment, valuation, refresh } = useOutletContext<ShipmentFileContext>();
  const [draft, setDraft] = useState(() => draftFromValuation(valuation));
  const [saved, setSaved] = useState<LandedCostValuation | null>(valuation);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  // Reload the form whenever a new valuation lands from the API.
  useEffect(() => {
    if (valuation && valuation.id !== saved?.id) {
      setSaved(valuation);
      setDraft(draftFromValuation(valuation));
      setDirty(false);
    }
  }, [saved?.id, valuation]);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const response = await saveLandedCost(shipment.id, toValuationInput(draft));
      setSaved(response.valuation);
      setDraft(draftFromValuation(response.valuation));
      setDirty(false);
      refresh();
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "The valuation could not be computed.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-1 gap-3 p-3 xl:grid-cols-[minmax(0,1fr)_27rem]">
      <div className="space-y-3">
        <ValuationForm
          busy={busy}
          draft={draft}
          error={error}
          onChange={(next) => {
            setDraft(next);
            setDirty(true);
          }}
          onSubmit={() => void submit()}
          rateHint="Rates are configuration, not guesses: the workspace carries the CET bands and Kenya excise."
          submitLabel={saved ? "Recalculate & save valuation" : "Calculate & save valuation"}
        />
      </div>

      <div className="space-y-3">
        {saved ? (
          <>
            {dirty ? (
              <Alert tone="warning" title="Unsaved edits">
                The waterfall below is the saved valuation. Recalculate to apply the lines you
                just edited.
              </Alert>
            ) : null}
            <ValuationWaterfall valuation={saved} />
            <div className="rounded-md border border-stone-200 bg-white p-3">
              <p className="text-[10px] uppercase tracking-wider text-stone-500">CET duty bands</p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {(["0", "10", "25", "35"] as const).map((band) => (
                  <StatusPill key={band} tone="indigo">
                    {band}%
                  </StatusPill>
                ))}
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-stone-500">
                EAC CET bands configured for this workspace. A line whose heading has no
                configured rate keeps a null duty and is flagged in the waterfall warnings.
              </p>
            </div>
          </>
        ) : (
          <div className="rounded-md border border-stone-200 bg-white">
            <EmptyState
              description="Add at least one HS-coded line, enter the invoice basis and this cycle's exchange rate, then calculate. Nothing is estimated before that."
              title="No valuation on this shipment yet"
              action={
                <span className="inline-flex items-center gap-1.5 text-[12px] text-indigo-700">
                  <CircleDollarSign aria-hidden="true" className="h-4 w-4" />
                  Deterministic engine · no FX default
                </span>
              }
            />
          </div>
        )}
      </div>
    </div>
  );
}
