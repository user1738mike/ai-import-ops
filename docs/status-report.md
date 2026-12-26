# AI Import Ops — Platform Status Audit

**Date:** 2026-12-26
**Branch:** `arena/d2281fd8-ai-import-ops` (base `e49697f`, single import commit, no working-tree changes)
**Method:** every claim below was re-verified by running the code, not read from the wiki.

> **Remediation update (same day):** the toolchain breakage in §1 and all three verified
> regressions in §3 were fixed in three batches — see *Remediation update* at the end of this
> report. Sections 4–6 (never-built features, architecture risks, recommended order) stand.

---

## Verdict

A genuinely working **Kenya ACD document-consistency product** is built end-to-end for one
vertical slice: sign in → create shipment packet → upload the four ACD PDFs → deterministic
cross-document check with per-field citations → manual review/override with audit trail →
split-screen PDF verification UI.

The backend is the strong part (261 tests, 96% coverage, consistent migrations). The
periphery is not: **the documented React setup does not install or type-check from a clean
clone**, the **OpenAPI schema endpoint 500s for signed-in users**, both **brand logos are
corrupt files**, and the **lint/format gates are red**. Three headline features that the
wiki/steering describe — landed cost, milestones/demurrage, billing — have no HTTP API and
no UI.

---

## 1. Verification evidence

| Gate | Command | Result |
|---|---|---|
| Backend tests | `pytest` (SQLite override) | **261 passed**, 24s |
| Coverage | `pytest --cov=apps` | **96%** (5,061 stmts, 214 missed) |
| Migrations | `makemigrations --check --dry-run` | No changes detected ✅ |
| Django system check | `manage.py check` | 0 issues ✅ |
| Backend tests, default config | `pytest` | ❌ **error** — needs a live PostgreSQL; no test settings module |
| Ruff | `ruff check apps config tests` | ❌ **36 errors** (26 E501 in migrations; 10 real: I001×4, B009×2, UP035×2, F401, UP037) |
| Black | `black --check apps config tests` | ❌ **30 files** would reformat (100 of 138 `.py` files are CRLF) |
| Frontend install | `cd frontend && npm ci` | ❌ **fails** — `package-lock.json` is truncated at 8,000 bytes (invalid JSON) |
| Frontend typecheck | `tsc --noEmit` | ❌ **3 errors** — `react-pdf` is not a declared dependency |
| Frontend full gate | `npm run verify` (after adding `react-pdf@^9`) | ✅ typecheck + lint + 3 tests + build all pass |
| OpenAPI schema | `GET /api/schema/` anonymous | ✅ 200 |
| OpenAPI schema | `GET /api/schema/` **signed in** | ❌ **500** `AttributeError: 'Request' object has no attribute 'session'` |
| Brand assets | PIL decode `metis-logo.png` (both copies) | ❌ truncated image |

Test suite by app: documents 102, compliance 67, shipments 66, landed_cost 19, accounts 7.

I had to run the backend suite with a temporary SQLite settings override because
`pytest.ini` hard-wires `config.settings.dev`, which requires PostgreSQL + debug toolbar.

---

## 2. What is built and working

**Domain schemas (Block 1)** — `apps/documents/schemas.py`, `apps/shipments/schemas.py`.
Pydantic models for commercial invoice, packing list, BOL/AWB, shipment/clearing file;
Decimal-only money/weight/quantity, quantization, tolerances, milestone state machine,
route-based free-day defaults (sea KEMBA 4, air KENBO 2).

**Extraction with provenance** — `apps/documents/extractors/`. pypdf page-text source,
LLM extractor (Anthropic, optional) behind a dictionary interface, deterministic regex
fallback when no API key or on LLM failure, per-field value + confidence + page + snippet,
`needs_review` flags, persisted as immutable `ExtractionRun` rows.

**ACD rule engine (Blocks 2–3)** — `apps/compliance/rules/`. Versioned ruleset
`acd_v1` (effective 2026-08-03) with declarative cross-field rules over the four ACD
documents, exact/normalized/numeric-tolerance comparisons, majority-reference attribution
of the odd document, missing-document rules per transport mode, registry/version lookup.

**Audit trail** — `CheckResult`/`CheckRun` immutable snapshots: rules version, timestamp,
input document hashes and IDs, field values, pass flag, failures. Every check is disputable.

**Tenancy + auth** — workspaces, memberships with roles, importer clients, session/CSRF
JSON auth (login by username or email), workspace activation, tenant-scoped shipment and
document access, creator-only legacy fallback, account deletion protected while shipments exist.

**Manual review + live compliance** — confirm / correct / override endpoints writing
append-only `DocumentFieldVerification` events (actor, timestamp, reason), which feed fresh
deterministic check runs; compliance checklist/readiness endpoint.

**Django Control Tower** — `/shipments/` list with real triage counts, filters, search,
pagination, CSV export, workspace switching; shipment detail with field evidence and
confidence bands; onboarding flow (create → upload → check).

**React Control Tower** — Vite + TS + Tailwind, navy/white shell, session login,
shipment register with triage counts/search/filters/pagination/CSV, packet create+upload
drawer, split-screen PDF audit against an authenticated tenant-scoped PDF stream, persisted
field review. Deliberately shows no UI for features whose APIs don't exist (per the
zero-dead-UI steering) — that discipline is actually respected.

**Ops scaffolding** — Dockerfile (py3.12, tesseract, gunicorn), compose with Postgres 16 +
Redis + media volume, prod settings with WhiteNoise/proxy header, .env.example,
OpenAPI/Swagger docs, pre-commit config, wiki with entities/concepts/log.

---

## 3. What is broken (verified regressions)

| # | Issue | Impact | Fix size |
|---|---|---|---|
| 1 | `frontend/package.json` does not declare `react-pdf`, though the audit page imports it | `tsc`/build fail from a clean install; only works if a stray root `node_modules` exists | 1 line (`react-pdf@^9` for React 18) |
| 2 | `frontend/package-lock.json` and `metis/package-lock.json` truncated to 8,000 bytes (invalid JSON) | `npm ci`, the documented install, cannot run | Regenerate lockfile |
| 3 | Root `package.json` pins `react-pdf@^11` (requires **React 19**) next to React 18 in `frontend/` | Peer conflict; stray root install is the only reason the app ever built | Delete root package files or align |
| 4 | `/api/schema/` returns **500 when authenticated** | Documented API contract page broken for the actual users; `test_openapi.py` only covers anonymous | ~3 lines (guard `request.session` in `ShipmentSerializer.get_fields`) |
| 5 | Both `metis-logo.png` files truncated at 8,000 bytes | Broken brand image in Django shell, React login, top bar, audit sidebar | Re-add asset (need original) |
| 6 | Ruff 36 errors / Black 30 files | `make lint`, pre-commit fail on fresh clone; "checks clean" in the wiki log is stale | Run `black .` + `ruff --fix`, normalise CRLF |
| 7 | No test settings module, no CI config | `pytest` fails without a live Postgres; nothing enforces the 261-test suite | Add `config/settings/test.py` |
| 8 | Dead code: `invoice_adapter.py`/`packing_adapter.py` only imported by their tests; `getComplianceStatus` exported but unused; `metis/` (39 files) deprecated starter committed | Noise, misleading structure | Delete |
| 9 | README has 6 unfilled `TODO` sections | New contributor has no setup/env/structure docs | Write |

---

## 4. What is still pending (never built)

**Landed cost — engine only, no product.** `calculators/hs_lookup.py` + `landed_cost.py`
have 19 tests and a correct Decimal levy chain (CIF → duty → excise → IDF → RDL → VAT →
clearing). But `apps/landed_cost/{models,views,serializers,urls,admin}.py` are all
`# TODO: implement`: no HTTP endpoint, no persisted line items, no UI. The data is a stub:
**5 hard-coded HS6 codes** and placeholder rates, explicitly "configuration pending tariff
data verification".

**Milestones / demurrage.** Only a Pydantic state machine that validates sequence. No
persisted milestone events, no demurrage accrual calculation, no API. `Shipment.ata_date`,
`free_days_allowed`, `daily_demurrage_rate` exist and are settable, but nothing computes
with them and no screen reads them.

**Export-entry / settlement pack.** Nothing — no code, no format, no schema.

**Billing / subscription / usage ledger.** Nothing. `Workspace.plan_config` is a nullable
JSON column with no reader, no pricing rules, no invoice or usage models, no routes.

**OCR fallback.** `pytesseract` is in `requirements/base.txt` and installed in the Docker
image, and the README advertises it — but it is **never imported anywhere**. A scanned PDF
gets `"PDF text extraction failed; may be scanned image"` and is routed to manual entry.

**Async processing.** `CELERY_BROKER_URL`/`REDIS_URL` exist in settings; there is no Celery
app, no task, no worker. Extraction + checking run synchronously inside the upload request.

**`core` app.** `models.py`, `views.py`, `urls.py`, `admin.py` are all `# TODO: implement`.
No landing page; `config/urls.py` notes the root view is a placeholder. Root URL just
redirects to the Django shipment list.

**Admin.** No admin registration for compliance or landed_cost (their `admin.py` are TODOs);
`apps/compliance/models.py` is empty — check runs actually live in `shipments`.

**Production hardening.** In `config/settings/prod.py`: SSL redirect, secure cookies, HSTS,
nosniff, referrer policy all commented out; S3-compatible media storage and Sentry are TODOs.
No backup/restore runbook.

**Next.js migration.** Deferred by decision; the frontend stays Vite.

---

## 5. Architecture risks worth a decision

1. **Two document vocabularies that don't meet.** Upload (API + Django form) permits only
   `commercial_invoice`, `export_declaration`, `draft_bl`, `freight_invoice`. The Block-2
   bundle rules require `packing_list` + `bill_of_lading`/`airway_bill`. Consequence: the
   mode-aware missing-document engine is **unreachable from the product** — a customer can
   never upload the packing list or B/L it demands. It only runs in unit tests.
2. **`packing_list` is aliased to `export_declaration`** in both `rules/base.py` and
   `services/checker.py`. Two different customs documents collapse into one key, so a
   packing list's weights could be judged as a declaration's.
3. **Weight is compared without units.** `weight` is cross-checked numerically, but
   `weight_unit` appears in `DOCUMENT_FIELD_MAP` and is never compared — `100 KGS` vs
   `100 LBS` passes as a match.
4. **HS comparison hard-codes 10 digits** (`re.fullmatch(r"\d{10}", ...)`), so any shorter
   valid code is flagged as a mismatch regardless of the values agreeing.

---

## 6. Recommended next order

1. **Make the repo installable and green** (hours): regenerate the frontend lockfile, add
   `react-pdf@^9` to `frontend/package.json`, delete the stray root `package.json` +
   lockfile and `metis/`, restore the logo asset, run `black`/`ruff --fix`, add
   `config/settings/test.py` so `pytest` runs without Postgres.
2. **Fix the signed-in schema 500** and add a test that hits `/api/schema/` authenticated.
3. **Reconcile the document vocabulary**: allow `packing_list`/`bill_of_lading`/`airway_bill`
   uploads (or map upload types onto the bundle rules) and remove the
   packing-list→export-declaration alias. This is what makes Block 2 real.
4. **Compare weight units**, then decide on HS code length policy.
5. **Ship landed cost as a feature**: one model, one endpoint, one screen — the calculator is
   already correct and tested. Replace the 5-code stub with the real tariff dataset.
6. Then: milestones/demurrage API → export pack → billing → async extraction + OCR.
7. Replace the six README TODOs with the setup/env/structure docs, and add a CI workflow
   running the backend suite, ruff, black and `npm run verify`.

---

## 7. Bottom line

- **Done and trustworthy:** ACD four-document extraction, rule engine, audit trail, tenancy,
  review workflow, both operational UIs.
- **Done but broken at the edges:** frontend packaging, OpenAPI for signed-in users, brand
  assets, lint gates, test ergonomics.
- **Not started:** landed cost API/UI, milestones/demurrage, export pack, billing, OCR,
  background jobs, landing page, production hardening, docs.

---

## Remediation update (2026-12-26, same day)

Three batches were executed in the order recommended, with the full suite run after each:

| Batch | Scope | Outcome |
| --- | --- | --- |
| 1 — Repo green baseline | Removed the incompatible root `package.json`/`package-lock.json` (`react-pdf@^11`), installed `react-pdf@^9` in `frontend/`, restored the Metis logo asset, normalized CRLF line endings, ran Black/Ruff, added `config/settings/test.py` + `pytest.ini` | `pytest` and `npm run verify` (typecheck, lint, tests, build) both clean |
| 2 — Signed-in schema 500 | `active_workspace_for_request` now tolerates session-less requests (schema generation builds throwaway requests) and falls back to the profile default workspace; regression test covers anonymous *and* authenticated schema requests | `/api/schema/` returns 200 for both anonymous and signed-in callers |
| 3 — Document vocabulary + weight units | `apps/documents/taxonomy.py` is the single source of truth for nine canonical types, applied to the model (migration `0005`), upload API, extraction schemas, ACD field map/rules, checker, and frontend. `packing_list -> export_declaration` alias removed; `export_declaration` remains first class with its ACD cross-checks. Weights normalized to `Decimal` kilograms with exact factors; unitless weights are a finding | `100 KG` vs `100 LBS` fails reconciliation; a sea shipment is asked only for a bill of lading, an air shipment only for an airway bill |

**Final gates:** backend `301 passed`; Ruff "All checks passed!"; Black 146 files
unchanged; `makemigrations --check` no changes; `manage.py check` 0 issues; frontend
`npm run verify` exit 0. Live smoke on a migrated SQLite database confirmed
`/api/schema/` 200 for anonymous and signed-in callers, the `100 KG` vs `100 LBS`
mismatch message, and the `missing_weight_unit` finding for a weightless unit.

Docs updated: `wiki/concepts/canonical-document-taxonomy.md` (new),
`wiki/entities/cross-document-reconciliation-engine.md`,
`wiki/concepts/acd-cross-document-match.md`,
`wiki/concepts/decimal-precision-and-tolerances.md`, `wiki/entities/frontend.md`,
`wiki/entities/extraction-adapter.md`,
`wiki/entities/core-shipment-document-schemas.md`,
`wiki/entities/document-review-and-live-compliance.md`, `wiki/index.md`, `wiki/log.md`.
