# Landed cost composition

Landed cost = CIF value + Import Duty + Excise + IDF + RDL + VAT + explicit
clearing charges.

The customs value derives from the Incoterm: CIF-family totals already include
freight and insurance, so the goods value is used as-is; FOB/EXW-family
valuations add the stated freight and insurance. Duty and excise are
HS-dependent and computed per line against that line's share of CIF
(`CIF x line_fob / FOB`); IDF (2.5%, minimum KES 5,000), RDL (2.0%) and VAT
(16%) are value-based, with VAT applied to `CIF + duty + excise + IDF + RDL`.
Every amount is a `Decimal` quantized to two places with ROUND_HALF_UP, and the
reported total is the exact sum of its components.

## The no-estimates rules, structurally

- **Duty** must be one of the four EAC CET bands (0%, 10%, 25%, 35%). A line
  with no configured band must state one; the engine never picks a band.
- **Excise** is 0% only for a line explicitly marked non-excisable. Otherwise
  the rate must be configured or supplied.
- **FX** never defaults. Without `exchange_rate`, `rate_source`, and
  `rate_date` the result has no KES column at all and says why; supplying a
  rate without its provenance is an error.
- **IDF floor** is a KES rule, so it applies only when a rate exists. When it
  binds, the invoice-currency IDF is the KES 5,000 equivalent at that rate.
- **Clearing charges** are only ever the ones a user typed, in the valuation's
  currency. The engine adds no agency or per-document fee.

Implemented in [[hs-lookup-and-landed-cost-calculator]]. The KES floor, the
2.0% RDL and the band policy came from the Finance Act 2023 / KRA schedule that
replaced the earlier 1.5% sample rate in Block B.
