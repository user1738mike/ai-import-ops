# HS Lookup & Landed Cost Calculator (Block 3)

Deterministic Decimal calculator for Kenya import landed cost. Modules:
`apps/landed_cost/calculators/hs_lookup.py`, `landed_cost.py`. Tests:
`apps/landed_cost/tests/test_landed_cost.py`.

## HS taxonomy (`hs_lookup`)

`Hs6Entry(code 6-digit, description, duty_rate fraction, excise_rate
fraction)`; `HS6_ENTRIES` static table (sample codes 853710, 850760, 847130
duty 0, 870323 with excise, 940540). `hs6_prefix(code)` maps a 10-digit ACD
code to its six-digit WCO heading and rejects codes shorter than six digits.
`lookup_hs6(code)` resolves an entry and raises `ValueError("unknown HS
code: ...")` for anything absent from the table; the calculator never
guesses a rate. Rates are configuration, swap the table for the tariff
dataset later.

## Calculator entry point

`calculate_landed_cost(invoice: CommercialInvoice, shipment: Shipment,
transport_document_count: int = 0, fee_schedule: FeeSchedule | None = None)
-> LandedCostBreakdown`

`FeeSchedule(agency_fee default 250.00, per_document_fee default 15.00)`,
quoted in the invoice currency.

Breakdown fields: `shipment_reference`, `incoterm`, `cif_value`,
`import_duty`, `excise`, `idf`, `rdl`, `vat`, `clearing_fees`, `total`,
and `lines` (`LevyLine(name, hs_code, base, rate, amount)` per duty line,
excise line, and each aggregate levy).

## Computation order

1. CIF value (`cif_value_for`): for CIF/CIP/DAP/DPU/DDP use
   `invoice.total`; otherwise `subtotal + freight + insurance`.
   `other_charges` never enter the customs value.
2. Import duty: per invoice line, CIF share `cif * line_total / subtotal`
   times the line's HS6 duty rate; amounts quantized to two Decimal places
   (ROUND_HALF_UP) and summed.
3. Excise: per line with a nonzero HS6 excise rate, on the share plus that
   line's duty amount.
4. IDF = CIF x 0.025; RDL = CIF x 0.015 (constants
   `IMPORT_DECLARATION_FEE_RATE`, `RAILWAY_DEVELOPMENT_LEVY_RATE`).
5. VAT = 16% of (CIF + duty + excise + IDF + RDL), `VAT_RATE`.
6. Clearing fees = agency fee + per-document fee x (2 + transport document
   count) (invoice + packing list + transport documents).
7. Total = sum of the quantized components, so it reconciles exactly.

See [[decimal-precision-and-tolerances]] and
[[core-shipment-document-schemas]].
