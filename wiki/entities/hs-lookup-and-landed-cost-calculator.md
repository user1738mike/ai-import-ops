# HS Lookup & Landed Cost Engine (Block 3, extended in Block B)

Deterministic `Decimal` landed-cost engine for Kenya imports, the vendored WCO
nomenclature behind it, and the HTTP surface that exposes both.

| Module | Role |
| --- | --- |
| `apps/landed_cost/data/harmonized-system.csv` | Vendored WCO HS nomenclature (5,613 six-digit subheadings, ODC-PDDL) |
| `calculators/hs_lookup.py` | Dataset index, prefix resolution, code/description search |
| `calculators/cet_rates.py` | EAC CET bands, Kenya excise configuration, rate resolution |
| `calculators/landed_cost.py` | The statutory chain, invoice currency and KES |
| `models.py` | `LandedCostValuation`, `ValuationLine`, `ClearingChargeLine` |
| `services/valuation.py` | Compute, persist, and convert a quote into a shipment |
| `views.py` | Tariff search, shipment valuation, simulator, conversion |

Tests: `tests/test_landed_cost.py` (engine and rates),
`tests/test_valuation_api.py` (endpoints).

## Nomenclature (`hs_lookup`)

The dataset is parsed once per process into an index of `Hs6Entry(code,
description, section, duty_rate, excise_rate)`. Only `level = 6` rows are
indexed; chapters and headings are retained in the file for context.

- `hs6_prefix(code)` — the six-digit heading of a longer national code;
  raises `HsLookupError` for anything shorter.
- `lookup_hs6(code)` — resolves 6-to-10-digit codes, raises for codes the
  nomenclature does not contain (`123456` is absent; `999999` exists and means
  "commodities not specified according to kind").
- `lookup_hs6_or_none(code)` — lenient variant for pre-validation.
- `search_hs6(query, limit)` — code-prefix match for digit queries, otherwise
  every whitespace-separated token must appear in the description.
- `entry_count()` — how many HS6 lines the vendored file carries (asserted
  above 4,000 by the test suite, actual 5,613).

The dataset carries **no rates**. A line's rate is `None` unless
`cet_rates.CONFIGURED_DUTY_RATES` names it, and the API reports
`duty_rate: null` so a client must ask an operator rather than inherit a
default.

## Rates (`cet_rates`)

| Constant | Value |
| --- | --- |
| `EAC_CET_DUTY_BANDS` | `0%`, `10%`, `25%`, `35%` — the only acceptable duty rates |
| `IMPORT_DECLARATION_FEE_RATE` | `2.5%` of CIF |
| `IMPORT_DECLARATION_FEE_MIN_KES` | `KES 5,000` |
| `RAILWAY_DEVELOPMENT_LEVY_RATE` | `2.0%` of CIF (Finance Act 2023) |
| `VAT_RATE` | `16%` of `(CIF + duty + excise + IDF + RDL)` |

`resolve_duty_rate(hs_code, supplied)` prefers an explicit rate, falls back to
configuration, and refuses both a missing rate and a rate outside the four
bands. `resolve_excise_rate(hs_code, supplied, non_excisable=...)` returns the
configured rate, the supplied rate, or `0` **only** when the line is explicitly
marked non-excisable; silence raises `TariffRateError`.

## Engine (`landed_cost`)

`calculate_valuation(ValuationRequest) -> ValuationResult`, both Pydantic models,
no I/O and no floats:

1. `FOB = Σ round(quantity × unit_price, 2)`.
2. `CIF = cif_value_for(FOB, freight, insurance, incoterm)` — CIF-family terms
   already contain freight and insurance, so CIF is the goods value there.
3. Import duty per line on that line's CIF share (`CIF × line_fob / FOB`).
4. Excise per line on `(CIF share + duty)`.
5. `IDF = 2.5% of CIF` with the `KES 5,000` floor, `RDL = 2.0% of CIF`.
6. `VAT = 16% of (CIF + duty + excise + IDF + RDL)`.
7. `+ explicit clearing charges` (user-entered, single currency).
8. `total` and `per_unit` are the exact sums of the quantized components.

`ROUND_HALF_UP` to two places, `Decimal` throughout; `result.kes` is `None`
unless an `exchange_rate`, `rate_source`, and `rate_date` are all supplied. The
IDF floor is a KES rule, so it is applied only with a rate: when it binds, the
KES amount is authoritative and the invoice-currency IDF is its equivalent,
and `idf_floor_applied` says so. Warnings travel with the result instead of
being logged silently.

## Endpoints

| Method / route | Behaviour |
| --- | --- |
| `GET /api/tariffs/search/?q=` | Search the nomenclature (min. 2 characters, limit 1–50). Returns `results` with `hs_code`, `description`, `section`, `duty_rate` (`null` when unconfigured), `duty_rate_configured`, `excise_rate`, plus `cet_duty_bands` and a `nomenclature` block naming the dataset and its HS6 count. |
| `GET /api/shipments/{id}/landed-cost/` | The shipment's single saved valuation (or `null`), `fx_required`, and the CET bands. |
| `POST /api/shipments/{id}/landed-cost/` | Validate, compute, and replace that valuation; stores the frozen totals snapshot plus every line and clearing charge. |
| `POST /api/simulator/landed-cost/` | Same engine, stored as a quote (`shipment = null`) owned by the caller and their active workspace. |
| `POST /api/simulator/convert-to-shipment/` | Creates a real `Shipment` with a generated `SHP-YYYY-NNNN` reference, copies the quote's lines, links `converted_shipment`, and returns the shipment and its valuation. Re-converting the same quote is refused. |

Error mapping: `ValuationError` (unknown HS code, missing or out-of-band duty
rate, silent excise, absent FX provenance, mixed clearing currency) becomes a
`400` with `detail`; a quote that is not the caller's is a `404`.

See [[landed-cost-composition]] for the levy chain and
[[decimal-precision-and-tolerances]] for the numeric policy.
