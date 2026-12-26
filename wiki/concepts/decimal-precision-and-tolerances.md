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
