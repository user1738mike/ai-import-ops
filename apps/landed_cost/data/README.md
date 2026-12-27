# Vendored WCO Harmonized System dataset

`harmonized-system.csv` is the WCO Harmonized System nomenclature as published
by the [`datasets/harmonized-system`](https://github.com/datasets/harmonized-system)
project, which is the reference machine-readable copy of the HS.

| Field | Value |
| --- | --- |
| Source | `https://github.com/datasets/harmonized-system` |
| File | `data/harmonized-system.csv` |
| Commit | `e2f7ace18b0f361498e0f4662c0fb8688e12e15d` |
| Blob sha | `d730f6642f2f53a6f73738d8ab2d77d6e7c5e841` |
| Size | 850,576 bytes |
| License | ODC-PDDL 1.0 (Open Data Commons Public Domain Dedication and License) |
| Columns | `section`, `hscode`, `description`, `parent`, `level` |

Rows with `level = 6` are the six-digit HS subheadings the engine searches;
shorter rows are chapters and headings retained for context.

## What this dataset is *not*

It carries nomenclature (code + official description) only. It carries **no
duty rates**. EAC CET duty bands and Kenya excise rates are configuration in
`apps/landed_cost/calculators/cet_rates.py`, and a tariff line with no
configured rate must supply an explicit rate on the valuation line — the
engine never guesses a rate.

To refresh the dataset, re-download the same path from a newer commit, update
this table, and re-run `apps/landed_cost/tests/test_hs_lookup.py`.
