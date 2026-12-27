import { BarChart } from "@tremor/react";
import { ArrowRight, Calculator, Loader2 } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";

import { Mono } from "../../components/data/mono";
import { Alert } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { Dialog, DialogContent } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select";
import { convertQuote, simulateLandedCost } from "../../lib/api";
import { money } from "../landed-cost/valuation-draft";
import type { LandedCostValuation, TransportMode } from "../../lib/types";
import { transportModeLabels } from "../../lib/utils";
import { ValuationForm } from "../landed-cost/valuation-form";
import { ValuationWaterfall } from "../landed-cost/valuation-waterfall";
import { emptyDraft, toValuationInput, type ValuationDraft } from "../landed-cost/valuation-draft";

const MODES: TransportMode[] = ["sea", "air", "road", "rail"];

/** The duty chain as a waterfall of invoice-currency amounts. */
function waterfallSeries(valuation: LandedCostValuation) {
  const totals = valuation.totals;
  return [
    { step: "FOB", Amount: Number(totals.fob) },
    { step: "CIF", Amount: Number(totals.cif) },
    { step: "Duty", Amount: Number(totals.import_duty) },
    { step: "IDF", Amount: Number(totals.idf) },
    { step: "RDL", Amount: Number(totals.rdl) },
    { step: "VAT", Amount: Number(totals.vat) },
    { step: "Total", Amount: Number(totals.total) },
  ];
}

/** Pre-shipment quote with the same deterministic engine as a live shipment. */
export function SimulatorPage() {
  const navigate = useNavigate();
  const [draft, setDraft] = useState<ValuationDraft>(emptyDraft);
  const [valuation, setValuation] = useState<LandedCostValuation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  const [importerName, setImporterName] = useState("");
  const [transportMode, setTransportMode] = useState<TransportMode>("sea");
  const [converting, setConverting] = useState(false);
  const [convertError, setConvertError] = useState<string | null>(null);

  async function quote() {
    setBusy(true);
    setError(null);
    try {
      const response = await simulateLandedCost(toValuationInput(draft));
      setValuation(response.valuation);
      setConvertOpen(true);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "The quote could not be computed.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function convert() {
    if (!valuation) return;
    if (!importerName.trim()) {
      setConvertError("The importer name is required to open a shipment.");
      return;
    }
    setConverting(true);
    setConvertError(null);
    try {
      const response = await convertQuote({
        quote_id: valuation.id,
        importer_name: importerName.trim(),
        transport_mode: transportMode || undefined,
      });
      setConvertOpen(false);
      navigate(`/shipments/${response.shipment_id}/verify`);
    } catch (requestError) {
      setConvertError(
        requestError instanceof Error
          ? requestError.message
          : "The quote could not become a shipment.",
      );
    } finally {
      setConverting(false);
    }
  }

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-2 px-4 pt-3">
        <div>
          <h1 className="text-[16px] font-semibold tracking-tight text-stone-900">
            Cost Simulator
          </h1>
          <p className="mt-0.5 text-[12px] text-stone-500">
            Quote duty, IDF, RDL and VAT before the cargo moves. No document is filed.
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Mono className="text-[10px] text-stone-500">Same engine · same rules</Mono>
          <Calculator aria-hidden="true" className="size-4 text-stone-400" />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 p-3 xl:grid-cols-[minmax(0,1fr)_27rem]">
        <ValuationForm
          busy={busy}
          draft={draft}
          error={error}
          onChange={setDraft}
          onSubmit={() => void quote()}
          rateHint="Enter the rate you will actually buy foreign exchange at. The engine never assumes one."
          submitLabel="Compute quote"
        />

        <div className="space-y-3">
          {valuation ? (
            <>
              <Card className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                      Duty waterfall
                    </h2>
                    <p className="mt-0.5 text-[11px] text-stone-500">
                      FOB → CIF → duty → IDF → RDL → VAT → total, in{" "}
                      <span className="font-mono">{valuation.totals.currency}</span>.
                    </p>
                  </div>
                  <Mono className="text-[11px] text-stone-500">
                    {money(valuation.totals.total, valuation.totals.currency)}
                  </Mono>
                </div>
                <BarChart
                  allowDecimals={false}
                  categories={["Amount"]}
                  className="mt-2 h-44"
                  colors={["indigo"]}
                  data={waterfallSeries(valuation)}
                  index="step"
                  showAnimation={false}
                  showGridLines
                  showLegend={false}
                  valueFormatter={(value: number) =>
                    `${valuation.totals.currency} ${Intl.NumberFormat("en-KE", {
                      maximumFractionDigits: 0,
                    }).format(value)}`
                  }
                  yAxisWidth={52}
                />
              </Card>
              <ValuationWaterfall valuation={valuation} />
              <Card className="p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                    Quote #{valuation.id}
                  </p>
                  <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800">
                    Saved
                  </span>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-stone-500">
                  Turn it into a live shipment when the importer confirms; the packet starts at
                  packet received with this valuation attached.
                </p>
                <Button
                  className="mt-2"
                  onClick={() => setConvertOpen(true)}
                  size="small"
                  variant="primary"
                >
                  Convert to shipment
                  <ArrowRight aria-hidden="true" />
                </Button>
              </Card>
            </>
          ) : (
            <div className="rounded-lg border border-dashed border-stone-300 bg-white/60 p-8 text-center">
              <p className="text-[13px] font-semibold text-stone-800">No quote computed yet</p>
              <p className="mx-auto mt-1 max-w-sm text-[12px] leading-relaxed text-stone-500">
                Fill the invoice basis and at least one HS line. The waterfall appears here with
                the invoice and KES columns kept separate.
              </p>
            </div>
          )}
        </div>
      </div>

      <Dialog onOpenChange={setConvertOpen} open={convertOpen}>
        <DialogContent
          description="The quote becomes a live shipment with its valuation attached."
          title="Convert quote to shipment"
        >
          <div className="space-y-3 px-4 py-4">
            {convertError ? <Alert tone="error">{convertError}</Alert> : null}
            {valuation ? (
              <div className="rounded-md border border-stone-200 bg-stone-50 p-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] uppercase tracking-wider text-stone-500">
                    Total landed cost
                  </span>
                  <Mono className="text-[12px] font-semibold text-stone-900">
                    {valuation.totals.currency} {valuation.totals.total}
                  </Mono>
                </div>
                {valuation.totals.kes ? (
                  <div className="mt-0.5 flex items-center justify-between">
                    <span className="text-[11px] uppercase tracking-wider text-stone-500">
                      In shillings
                    </span>
                    <Mono className="text-[12px] text-stone-700">
                      KES {valuation.totals.kes.total}
                    </Mono>
                  </div>
                ) : null}
              </div>
            ) : null}
            <div className="space-y-1">
              <Label htmlFor="convert-importer">Importer name</Label>
              <Input
                id="convert-importer"
                onChange={(event) => setImporterName(event.currentTarget.value)}
                placeholder="Nairobi Retail Ltd"
                value={importerName}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="convert-mode">Transport mode</Label>
              <Select
                onValueChange={(value) => setTransportMode(value as TransportMode)}
                value={transportMode}
              >
                <SelectTrigger id="convert-mode">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MODES.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {transportModeLabels[mode]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex justify-end gap-2">
              <Button onClick={() => setConvertOpen(false)} variant="ghost">
                Keep quoting
              </Button>
              <Button disabled={converting} onClick={() => void convert()}>
                {converting ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
                Open shipment
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
