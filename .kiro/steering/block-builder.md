---
inclusion: fileMatch
fileMatchPattern:
  - "apps/**/*.py"
  - "tests/**/*.py"
  - "wiki/**/*.md"
---

# Block Builder Protocol

How a block of this platform gets built, verified, and recorded. Every block
follows the same shape; no block is "done" until its gate is green.

## 1. Read before writing

- `wiki/index.md` and the entity/concept pages the block touches. If the wiki
  and the code disagree, the code wins and the wiki gets corrected in the same
  block.
- `.kiro/steering/frontend-design.md` before any `frontend/` work.
- The existing tests for the same layer. New endpoints mirror the conventions
  of the endpoint beside them (tenant scoping through
  `apps/shipments/access.py`, DRF `APIView` + `extend_schema`, append-only
  audit rows, `POST` returning the refreshed snapshot).

## 2. Scope one block at a time

A block is one coherent capability with its endpoints, migrations, tests, and
documentation. Do not start a second block to escape a failing test in the
first. Do not add screens or endpoints that belong to a later block.

Non-negotiables that every block must respect:

- **Nine canonical document types** from `apps/documents/taxonomy.py`.
  `export_declaration` is never aliased to `packing_list`.
- **`Decimal` only** for money, weight, and quantity. Weights reconcile in
  kilograms through `apps/compliance/rules/weights.py`; a weight with no
  explicit unit is a finding, never a guess.
- **Use no estimates.** No hardcoded FX rate, no invented tariff rate, no
  invented demurrage fee, no placeholder pricing. Unset inputs block the
  calculation and say so.
- **Determinism in the engine.** Rule semantics live in `apps/compliance`,
  never in an LLM prompt and never in the UI.

## 3. Verify with the whole gate

```bash
python -m pytest -q                     # whole suite, not just the new tests
ruff check .
black --check .
python manage.py makemigrations --check --dry-run --settings=config.settings.test
```

Frontend blocks additionally run `npm run verify` in `frontend/` (typecheck,
lint, vitest, production build). A block that only passes its own new tests is
not green.

## 4. Record the block

- Update the affected `wiki/entities/*` and `wiki/concepts/*` pages, add any new
  page to `wiki/index.md`, and append one dated entry to `wiki/log.md` with the
  gate numbers and the pages touched.
- Note deliberate deviations and open decisions in the log entry rather than
  leaving them implicit in the code.

## 5. Stop

Report the block's delta, the exact gate output, and what the next block now
owns. Wait for the next instruction; do not roll into the following block.
