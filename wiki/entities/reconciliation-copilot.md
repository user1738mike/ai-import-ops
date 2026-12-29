# The Reconciliation Copilot

Phase 3. Phase 2 asked *what does this exception cost*; the copilot answers the next
question a clerk asks in the workbench: **which side of this conflict does this team
normally keep?** It answers with evidence, never with a model: every claim it makes is
either a row in the pattern library or a failed internal check on one of the two
documents, and it says which.

## The three records — `apps/compliance/models.py`

| Model | What it holds |
| --- | --- |
| `PatternLibraryEntry` | one pair of documents in one context (importer, supplier, HS code, field): `document_type` was overruled, `usually_correct_document_type` was kept, `sample_count` decisions, `disagreement_count` times the copilot was overruled, `confidence`, `last_seen_at` |
| `PatternFlag` | append-only audit of a clerk's disagreement: shipment, `finding_key`, the two documents, what the clerk said was right, what the copilot had said, `agreed`, note, who and when |
| `DocumentConsistencyCheck` | one internal check of one `ExtractionRun` — `arithmetic` or `plausibility`, `passed`, `message`, `field_name`, unique per (run, type, field) so a re-read updates a verdict instead of stacking another |

A row's confidence is a smoothed share, `sample_count / (sample_count + disagreements + 2)`.
Two sightings read 0.50 and five read 0.71; nothing reaches 1.0 on a handful of
decisions, which is what keeps a lucky pair from looking like a rule.

## Internal checks — `apps/compliance/services/consistency.py`

Two arithmetic identities and a set of bounds, each reported only when its inputs exist:

- `quantity x unit_price == value` (a cent of tolerance), and `weight_net <= weight`;
- `quantity` a positive whole number, `value` positive, `weight` inside `0 < w <= 200 t`,
  `weight_unit` in KG/LB/MT/G, `hs_code` a full ten-digit tariff line, `currency` an
  ISO 4217 code, `incoterm` an Incoterms 2020 code.

A field the document never states is *not* an inconsistency: that is the cross-document
checker's finding, and accusing a document for it would be circular. Checks are written
when a document is uploaded and computed lazily on first read for documents that predate
the model, so an old file still gets an opinion.

## The recommendation — `apps/compliance/services/copilot.py`

`recommend_for_finding(shipment, finding)` returns `recommended_document_type`,
`confidence`, `reasons`, `weaker_document`, `sample_count` and the evidence it used.

1. A finding is only worth an opinion if it names exactly two documents; otherwise the
   answer is "repair the packet" with confidence 0.
2. Candidate rows must describe this exact pair in either orientation, and every context
   key the row names must match (a blank supplier or HS code is a wildcard, and less
   specific than a row that names it). Rows for another importer never apply.
3. **`MIN_PATTERN_SAMPLES = 5`.** Below that the endpoint returns
   `recommended_document_type: null` with `confidence: "0.00"` and reasons that say how
   many decisions exist; the card falls back to Accept Doc A / Accept Doc B / Override and
   labels itself "No recommendation available — sample count too low."
4. At or above the gate, the recommendation is the row's kept document, and the internal
   checks move the confidence: +0.05 when the recommended document fails fewer checks than
   the other, −0.20 when it fails more (a pattern that keeps pointing at the broken
   document should not sound sure), and `weaker_document` names the side with more
   failures.
5. Reasons cite the count, the context, the losing document, each document's first failure
   and the arithmetic of the final confidence. Confidence travels as a string, so no float
   ever decides what a clerk is shown.

## Endpoints

- `GET /api/shipments/{id}/discrepancies/{key}/recommendation/` — the answer above, plus
  `pattern`, `min_samples`, `consistency` per document and `generated_at`. A repair finding
  is `400` (there is no source to recommend), an unknown key or a file with no audit is
  `404`, and it is tenant-scoped like every other shipment route.
- `POST /api/shipments/{id}/discrepancies/{key}/flag-pattern/`
  `{correct_document_type, note?}` — records the disagreement and teaches the library: the
  clerk's pick gains a sample, and the row that claimed the other side gains a
  disagreement, so a pattern that keeps losing can be outranked without deleting history.
  Returns `{flag, pattern_entry, recommendation}` so the card can redraw itself without a
  second request.
- `POST /api/shipments/{id}/discrepancies/{key}/resolve/` now accepts
  `{accept: "recommended" | "doc_a" | "doc_b"}` alongside the historical
  `resolution_action`. `recommended` resolves with the distinct
  `accept_recommended` action, records the accepted document and stores the copilot's
  reasoning on the audit row; when there is no recommendation the request is a `400`
  rather than a guess. Sending both `accept` and `resolution_action` is refused.

## The workbench card — `frontend/src/features/shipments/verify-page.tsx`

Each open, resolvable conflict fetches its own recommendation (AbortController per pass, so
a re-check cancels the stale row) and renders one of three states: checking, ready, or the
error with a retry — the Accept buttons stay live throughout, because the clerk can always
settle the conflict by hand.

- **Primary** `Accept Bill of lading (recommended)` with the confidence in a mono pill;
  **secondary** `Accept Commercial invoice`; **tertiary** `Override`.
- **"Why this recommendation?"** expands to the reasons list and the weaker-document line.
- **"Flag as pattern"** opens an inline panel that starts on the side the clerk disagrees
  with, takes an optional note, posts, raises a toast with the new sample count and redraws
  the recommendation in place.
- Fallback: when the recommendation is null the card says
  "No recommendation available — sample count too low." with `(n of 5)` and shows the two
  Accept buttons and Override as before.

Toasts come from `components/ui/toast.tsx`, mounted once inside the shell.

## Tests

- `apps/compliance/tests/test_consistency_checks.py` (17) — parsing, the two identities,
  every plausibility bound, absent fields, idempotent re-runs, stale verdicts, lazy
  computation for older documents.
- `apps/compliance/tests/test_copilot.py` (23) — smoothing, the 5-sample gate, orientation,
  context matching, the confidence adjustment, weaker document, flag → library, refusal to
  flag outside the pair, `accept=recommended`, `accept=doc_a`, the 400s, tenant scoping,
  string confidence.
- `frontend/src/features/shipments/verify-page.test.tsx` (7) — the lazy viewer failure from
  Phase 1 plus the recommended card, the why panel, the fallback copy, a failed
  recommendation fetch, and the flag → toast flow.

## Deliberate limits

- The copilot never writes document values. It recommends a source; a human accepts it, and
  the acceptance is an audited `DiscrepancyResolution` like any other.
- Only explicit flags teach the library. An ordinary acceptance is a decision about one
  file, not yet evidence about a pattern.
- Nothing here calls an LLM. A conflict the library has not seen returns null, and that is
  the designed answer — not a failure.
