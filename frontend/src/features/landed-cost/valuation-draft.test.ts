import { describe, expect, it } from "vitest";

import type { LandedCostValuation } from "../../lib/types";
import {
  draftFromValuation,
  emptyDraft,
  money,
  percent,
  toValuationInput,
} from "./valuation-draft";

const valuation: LandedCostValuation = {
  id: 7,
  shipment: 11,
  converted_shipment: null,
  currency: "USD",
  incoterm: "FOB",
  freight: "5.00",
  insurance: "1.00",
  exchange_rate: "129.500000",
  rate_source: "CBK",
  rate_date: "2026-12-20",
  calculated_at: "2026-12-21T09:00:00Z",
  created_at: "2026-12-21T09:00:00Z",
  fx_required: false,
  cet_duty_bands: ["0", "10", "25", "35"],
  clearing_charges: [{ description: "Clearing agent", currency: "KES", amount: "12000.00" }],
  totals: {
    currency: "USD",
    incoterm: "FOB",
    fob: "25.00",
    freight: "5.00",
    insurance: "1.00",
    cif: "31.00",
    import_duty: "7.75",
    excise: "0.00",
    idf: "0.78",
    rdl: "0.62",
    vat: "6.33",
    clearing_total: "0.00",
    total: "46.48",
    per_unit: "4.648",
    kes: null,
    warnings: [],
  },
  lines: [
    {
      line_number: 1,
      description: "Switchgear panel",
      quantity: "10.000",
      unit: "pcs",
      unit_price: "2.5000",
      hs_code: "853710",
      hs_description: "Boards, panels",
      duty_rate: "0.2500",
      excise_rate: "0.0000",
      line_fob: "25.00",
      cif_share: "31.00",
      import_duty: "7.75",
      excise: "0.00",
      taxes_total: "15.48",
    },
  ],
};

describe("valuation draft", () => {
  it("round-trips a saved valuation without inventing a rate", () => {
    const draft = draftFromValuation(valuation);
    expect(draft.lines[0]?.duty_rate).toBe("25");
    expect(draft.lines[0]?.non_excisable).toBe(true);

    const input = toValuationInput(draft);
    expect(input.lines[0]?.duty_rate).toBe("0.25");
    expect(input.lines[0]?.excise_rate).toBe("0");
    expect(input.exchange_rate).toBe("129.500000");
    expect(input.clearing_charges).toEqual([
      { description: "Clearing agent", currency: "KES", amount: "12000.00" },
    ]);
  });

  it("keeps a blank exchange rate blank instead of defaulting one", () => {
    const draft = emptyDraft();
    draft.lines[0] = { ...draft.lines[0]!, unit_price: "10", hs_code: "853710" };

    const input = toValuationInput(draft);

    expect(input.exchange_rate).toBeNull();
    expect(input.rate_source).toBe("");
    expect(input.rate_date).toBeNull();
    expect(input.lines[0]?.excise_rate).toBeNull();
  });

  it("drops a clearing charge that has no amount", () => {
    const draft = emptyDraft();
    draft.clearing_charges = [{ description: "Haulage", currency: "KES", amount: " " }];

    expect(toValuationInput(draft).clearing_charges).toEqual([]);
  });

  it("formats rates and money for the grid", () => {
    expect(percent("0.2500")).toBe("25%");
    expect(percent(null)).toBe("—");
    expect(money("31.00", "USD")).toBe("USD 31.00");
    expect(money(null, "KES")).toBe("—");
  });
});
