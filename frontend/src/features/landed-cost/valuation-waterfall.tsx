import { TriangleAlert } from "lucide-react";

import { Mono } from "../../components/data/mono";
import { StatusPill } from "../../components/data/status-pill";
import { Alert } from "../../components/ui/alert";
import { Card } from "../../components/ui/card";
import type { LandedCostValuation } from "../../lib/types";
import { money } from "./valuation-draft";

function Row({
  label,
  invoice,
  kes,
  hint,
  emphasis = false,
}: {
  label: string;
  invoice: string | null;
  kes: string | null;
  hint?: string;
  emphasis?: boolean;
}) {
  return (
    <div
      className={[
        "grid grid-cols-[1fr_7rem_8.5rem] items-baseline gap-2 px-3 py-1.5",
        emphasis ? "bg-stone-50 font-semibold" : "",
      ].join(" ")}
    >
      <div>
        <span className="text-[12px] text-stone-700">{label}</span>
        {hint ? <p className="text-[10px] text-stone-500">{hint}</p> : null}
      </div>
      <Mono className="text-right text-[11px] text-stone-600">{invoice ?? "—"}</Mono>
      <Mono className="text-right text-[12px] text-stone-900">{kes ?? "—"}</Mono>
    </div>
  );
}

/** The statutory chain, invoice column beside KES, nothing recomputed here. */
export function ValuationWaterfall({ valuation }: { valuation: LandedCostValuation }) {
  const totals = valuation.totals;
  const kes = totals.kes;

  return (
    <Card className="overflow-hidden">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-4 py-2.5">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
          Landed cost waterfall
        </h2>
        <div className="flex items-center gap-1.5">
          <StatusPill tone={valuation.fx_required ? "amber" : "emerald"}>
            {valuation.fx_required ? "FX required" : `Rate ${valuation.exchange_rate}`}
          </StatusPill>
          {kes ? <StatusPill tone="neutral">{kes.rate_source || "Source unstated"}</StatusPill> : null}
          {kes ? <StatusPill tone="neutral">{kes.rate_date}</StatusPill> : null}
          <span className="font-mono text-[10px] tabular-nums text-stone-400">
            {valuation.currency} · KES
          </span>
        </div>
      </header>

      {valuation.fx_required ? (
        <div className="px-3 pt-3">
          <Alert tone="warning" title="KES taxes not stated">
            No exchange rate was entered, so only the invoice-currency chain is shown. Enter
            this cycle's rate to compute duty, IDF, RDL, and VAT in shillings.
          </Alert>
        </div>
      ) : null}

      <div className="px-0 pt-2">
        <div className="grid grid-cols-[1fr_7rem_8.5rem] gap-2 border-b border-stone-100 px-3 pb-1 text-[10px] uppercase tracking-wider text-stone-500">
          <span>Component</span>
          <span className="text-right">{totals.currency}</span>
          <span className="text-right">KES</span>
        </div>
        <Row
          invoice={money(totals.fob, totals.currency)}
          kes={kes ? money(kes.cif, "KES") : null}
          label={totals.incoterm ? `Customs value (CIF · ${totals.incoterm})` : "Customs value (CIF)"}
          hint={`FOB ${money(totals.fob, totals.currency)} + freight ${money(totals.freight, totals.currency)} + insurance ${money(totals.insurance, totals.currency)}`}
        />
        <Row
          invoice={money(totals.import_duty, totals.currency)}
          kes={kes ? money(kes.import_duty, "KES") : null}
          label="Import duty (CET)"
        />
        <Row
          invoice={money(totals.excise, totals.currency)}
          kes={kes ? money(kes.excise, "KES") : null}
          label="Excise duty"
        />
        <Row
          invoice={money(totals.idf, totals.currency)}
          hint={totals.idf_floor_applied ? "Floor applied: KES 5,000" : "2.5% of CIF, floor KES 5,000"}
          kes={kes ? money(kes.idf, "KES") : null}
          label="IDF"
        />
        <Row
          invoice={money(totals.rdl, totals.currency)}
          hint="2.0% of CIF"
          kes={kes ? money(kes.rdl, "KES") : null}
          label="RDL"
        />
        <Row
          invoice={money(totals.vat, totals.currency)}
          hint="16% of CIF + duty + excise"
          kes={kes ? money(kes.vat, "KES") : null}
          label="Import VAT"
        />
        <Row
          invoice={money(totals.clearing_total, totals.currency)}
          kes={kes ? money(kes.clearing_total, "KES") : null}
          label="Clearing & haulage (billed)"
        />
        <div className="border-t border-stone-200" />
        <Row
          emphasis
          invoice={money(totals.total, totals.currency)}
          kes={kes ? money(kes.total, "KES") : null}
          label="Total landed cost"
        />
        <Row
          invoice={money(totals.per_unit, totals.currency)}
          kes={kes?.per_unit ? money(kes.per_unit, "KES") : null}
          label="Total per unit"
        />
      </div>

      {totals.warnings.length ? (
        <div className="border-t border-stone-100 px-3 py-2">
          <ul className="space-y-1">
            {totals.warnings.map((warning) => (
              <li className="flex gap-1.5 text-[11px] text-amber-800" key={warning}>
                <TriangleAlert aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0" />
                {warning}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="border-t border-stone-100 px-4 py-2">
        <p className="text-[10px] uppercase tracking-wider text-stone-500">Line attribution</p>
        <ul className="mt-1 space-y-1">
          {valuation.lines.map((line) => (
            <li
              className="grid grid-cols-[3.5rem_1fr_6rem_7rem] items-baseline gap-2 text-[11px]"
              key={line.line_number}
            >
              <Mono className="text-stone-600">{line.hs_code}</Mono>
              <span className="truncate text-stone-700">{line.description}</span>
              <Mono className="text-right text-stone-600">{line.taxes_total}</Mono>
              <Mono className="text-right text-stone-500">
                {line.cif_share} CIF
              </Mono>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}
