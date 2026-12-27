import type { LandedCostValuation, ValuationInput, ValuationLineInput } from "../../lib/types";

export interface DraftLine {
  description: string;
  quantity: string;
  unit: string;
  unit_price: string;
  hs_code: string;
  duty_rate: string;
  excise_rate: string;
  non_excisable: boolean;
}

export interface DraftCharge {
  description: string;
  currency: string;
  amount: string;
}

export interface ValuationDraft {
  currency: string;
  incoterm: string;
  freight: string;
  insurance: string;
  exchange_rate: string;
  rate_source: string;
  rate_date: string;
  lines: DraftLine[];
  clearing_charges: DraftCharge[];
}

export const CURRENCIES = ["USD", "EUR", "GBP", "CNY", "AED", "ZAR", "INR", "JPY", "KES"];
export const INCOTERMS = ["FOB", "CIF", "CFR", "EXW", "FCA", "DAP"];

export function emptyLine(): DraftLine {
  return {
    description: "",
    quantity: "1",
    unit: "pcs",
    unit_price: "",
    hs_code: "",
    duty_rate: "",
    excise_rate: "",
    non_excisable: false,
  };
}

export function emptyDraft(): ValuationDraft {
  return {
    currency: "USD",
    incoterm: "FOB",
    freight: "",
    insurance: "",
    exchange_rate: "",
    rate_source: "",
    rate_date: "",
    lines: [emptyLine()],
    clearing_charges: [],
  };
}

/** Load a saved valuation back into editable strings, never inventing a value. */
export function draftFromValuation(
  valuation: LandedCostValuation | null,
  fallbackCurrency = "USD",
): ValuationDraft {
  if (!valuation) {
    const draft = emptyDraft();
    draft.currency = fallbackCurrency;
    return draft;
  }
  return {
    currency: valuation.currency,
    incoterm: valuation.incoterm || "FOB",
    freight: valuation.freight,
    insurance: valuation.insurance,
    exchange_rate: valuation.exchange_rate ?? "",
    rate_source: valuation.rate_source,
    rate_date: valuation.rate_date ?? "",
    lines: valuation.lines.length
      ? valuation.lines.map((line) => ({
          description: line.description,
          quantity: line.quantity,
          unit: line.unit,
          unit_price: line.unit_price,
          hs_code: line.hs_code,
          duty_rate: percentInput(line.duty_rate),
          excise_rate: percentInput(line.excise_rate),
          non_excisable: Number(line.excise_rate) === 0,
        }))
      : [emptyLine()],
    clearing_charges: valuation.clearing_charges.map((charge) => ({
      description: charge.description,
      currency: charge.currency,
      amount: charge.amount,
    })),
  };
}

/** Draft rates are typed as percentages; the engine wants decimal fractions. */
export function decimalFromPercent(value: string): string | null {
  const trimmed = value.trim().replace("%", "");
  if (!trimmed) return null;
  const numeric = Number(trimmed);
  if (!Number.isFinite(numeric)) return null;
  return (numeric / 100).toString();
}

export function percentInput(rate: string | null | undefined): string {
  if (!rate) return "";
  const numeric = Number(rate);
  if (!Number.isFinite(numeric)) return "";
  return `${Number((numeric * 100).toFixed(4))}`;
}

function lineInput(line: DraftLine): ValuationLineInput {
  return {
    description: line.description.trim(),
    quantity: line.quantity.trim() || "1",
    unit: line.unit.trim(),
    unit_price: line.unit_price.trim() || "0",
    hs_code: line.hs_code.trim(),
    duty_rate: decimalFromPercent(line.duty_rate),
    excise_rate: line.non_excisable ? "0" : decimalFromPercent(line.excise_rate),
    non_excisable: line.non_excisable,
  };
}

/** Shape the draft into the serializer's contract; blank FX stays blank. */
export function toValuationInput(draft: ValuationDraft): ValuationInput {
  return {
    currency: draft.currency.trim().toUpperCase(),
    incoterm: draft.incoterm.trim().toUpperCase(),
    freight: draft.freight.trim() || "0",
    insurance: draft.insurance.trim() || "0",
    exchange_rate: draft.exchange_rate.trim() || null,
    rate_source: draft.rate_source.trim(),
    rate_date: draft.rate_date.trim() || null,
    lines: draft.lines.map(lineInput),
    clearing_charges: draft.clearing_charges
      .filter((charge) => charge.description.trim() && charge.amount.trim())
      .map((charge) => ({
        description: charge.description.trim(),
        currency: charge.currency.trim().toUpperCase() || draft.currency.toUpperCase(),
        amount: charge.amount.trim(),
      })),
  };
}

export function percent(rate: string | null | undefined): string {
  if (!rate) return "—";
  const numeric = Number(rate);
  return Number.isFinite(numeric) ? `${(numeric * 100).toFixed(numeric * 100 % 1 === 0 ? 0 : 2)}%` : rate;
}

export function money(value: string | null | undefined, currency: string): string {
  if (value === null || value === undefined || value === "") return "—";
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return value;
  return `${currency} ${numeric.toLocaleString("en-KE", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}
