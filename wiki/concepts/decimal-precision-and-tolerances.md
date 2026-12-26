# Decimal precision and reconciliation tolerances

All currency, weight, and quantity values in the domain layer are
`decimal.Decimal`, never floats. Maximum decimal places are enforced by
field validators at parse time: money 2 dp, unit prices 4 dp, weights and
quantities 3 dp, dimensions 3 dp, CBM 6 dp.

Cross-checks (line totals vs quantity x unit price, invoice totals vs header,
packing-list totals vs item sums, declared CBM vs dimensions) use explicit
`Decimal` tolerances: 0.05 for money, 0.005 for weights, 0.0001 for CBM.
Constants live in `apps/documents/schemas.py` and are the single source of
truth for both validators and tests. See
[[core-shipment-document-schemas]].

## Cross-document weight normalization

Those schema tolerances govern each document's *internal* consistency.
Cross-document weight reconciliation is separate and lives in
`apps/compliance/rules/weights.py`: every declared weight is converted to
kilograms first, using exact `Decimal` factors (`1 LB = 0.45359237 KG`,
`1 MT/TONNE = 1000 KG`, `1 G = 0.001 KG`), so no float rounding can turn a
real discrepancy into a pass.

- A weight with no explicit unit is ambiguous and raises
  `MissingWeightUnitError`; the engine reports `missing_weight_unit` and does
  not compare it.
- Non-numeric weight text raises `UnparseableWeightError`.
- Normalized kilograms are compared within `WEIGHT_KG_TOLERANCE = 0.001 KG`
  (one gram: enough to absorb last-place conversion rounding, far too small to
  hide a real gap — `100 KG` vs `100 LB` differs by about 54.64 kg).
- `format_kg()` renders normalized values in findings, and messages quote both
  the raw and normalized numbers.

The five weight-bearing documents are listed in
`WEIGHT_BEARING_DOCUMENT_TYPES` (see [[canonical-document-taxonomy]]).
