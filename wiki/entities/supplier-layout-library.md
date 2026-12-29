# Supplier Layout Library (Phase 6)

The extraction pipeline learns a supplier's document template from the
documents it has already filed, then checks for that template **before** the
generic LLM prompt on the next one. A match steers the extraction with a
layout-specific prompt and is stamped on the run, so the reviewer can see
which rows were read against a known layout and which were not.

## Contract

| Action | Endpoint | Payload |
| --- | --- | --- |
| List learned layouts | `GET /api/settings/layouts/` | the active workspace's layouts, serialized |
| Teach from a document | `POST /api/settings/layouts/from-document/` | `{"document_id": int}` → `201` the layout |
| Reset and re-learn | `POST /api/settings/layouts/{id}/relearn/` | the refreshed layout |
| Forget a layout | `DELETE /api/settings/layouts/{id}/` | `204` |

List, delete and re-learn are scoped to the session's active workspace; a
layout from another tenant answers `404`, never a leak. `from-document`
resolves the workspace through the document's shipment visibility instead,
because it is called from the verify workbench about a document on screen.

## How a layout is learned

`SupplierLayout` (`apps/documents/models.py`) is one row per
`(workspace, document_type, supplier_key, fingerprint_hash)` — that tuple is
the unique constraint, so the same supplier can hold separate layouts for
invoices and bills of lading, and two different headings sets from one
supplier never collide.

- **Fingerprint** (`apps/documents/extractors/layout.py`): heading/letterhead
  anchors from the page text with values stripped — the words that name the
  boxes, never what is inside them — plus the first page's letterhead words.
  Two invoices from one supplier fingerprint alike even though every number
  differs; a different template does not.
- **Match**: Jaccard similarity over the anchor sets, `≥ 0.85`
  (`LAYOUT_MATCH_THRESHOLD`).
- **Earned at five**: steering is gated at `MIN_LEARNED_SAMPLES = 5`. Below
  that the layout is still recorded (and listed as "Learning · N of 5"), but
  it does not steer a prompt — one odd document should not teach the library.
- **Confidence** is the running mean of observed similarities, folded in by
  `_count_sample` on every filed document. It starts at `1.0000` on the first
  sample, because the first document matches itself perfectly.
- **Supplier identity** comes from the extracted fields —
  `shipper_name`, `supplier_name`, `exporter_name`, `carrier_name`,
  in that order — normalised by `supplier_key` for matching while the display
  name is kept as filed.

## Pipeline integration

`extract_document` fingerprints the pages and looks up a matching earned
layout **before** calling the generic LLM prompt. On a match the provider's
`LlmExtractor` receives `layout_hints` and `build_layout_prompt` appends the
supplier's known headings to the generic prompt — still comparison-free, so
the layout prompt keeps the generic prompt's no-cross-referencing rule. The
match is stamped on the `ExtractionRun` (`supplier_layout` FK, `SET_NULL` so
deleting a layout never deletes history, plus `layout_similarity`).

Three deliberate non-behaviours:

- **Injected extractors are untouched.** Layout steering applies only when
  the pipeline builds the `LlmExtractor` itself; a caller-supplied extractor
  (tests, the regex path) runs exactly as before.
- **A manual mark never double-counts.** Uploading already counted the
  document via `record_sample`; `mark_document_layout` on an existing layout
  only stamps the run. The creation path counts, because that document was
  never folded in.
- **Re-learn never rewrites runs.** `relearn_layout` recomputes confidence and
  sample count from up to 50 filed documents that still fingerprint-match
  (`RELEARN_SAMPLE_LIMIT`), falling back to `0.5000` when none do — a reset
  that admits it found nothing is better than a reset that pretends.

`GET` payloads carry `needs_review` on the extraction run: any field under
the 0.9 confidence floor. That is the signal the frontend uses to offer the
mark action, and the same floor the reviewer already works to.

## Frontend

- **`/settings/layouts`** (`features/settings/layouts-page.tsx`), linked from
  the Settings page's Supplier layouts card: supplier, document type,
  confidence %, sample count, last seen, a `Learned` / `Learning · N of 5`
  pill (`LEARNED_SAMPLES = 5` mirrors the server constant), Re-learn, and a
  delete that asks inline before it removes. Loading, empty (with a link into
  the exception queue) and error-with-retry are the three states the other
  screens use; there is no fourth, decorative one.
- **Verify** (`features/shipments/verify-page.tsx`): the selected document's
  row badges "This layout matches N prior {noun} from [Supplier]" when its
  latest extraction ran against a layout, with singular/plural nouns per
  document type. When no layout carried the extraction and `needs_review` is
  set, the same row offers **Mark as new supplier layout**, which posts the
  document to `from-document/` and reports the server's own answer — if the
  extraction never named a supplier, the server refuses and the toast says
  why, rather than learning from a guess. The filename is deliberately not
  repeated in this row; the document switcher directly above already names
  it, and a second copy broke the delete-confirm strip's single match.

## Proving it

`apps/documents/tests/test_supplier_layouts.py` (8 tests): the fingerprint
ignores values but keeps headings and letterhead; supplier-name resolution;
the layout prompt carries headings without comparison vocabulary; a layout
is learned after five shipments from one supplier and **used on the sixth**
(runs 1–5 unstamped, the sixth stamped at similarity 1.0000); a different
template from another supplier learns separately; and the fallback proof —
with a stub transport that can only answer the "Known layout:" prompt, the
learned supplier's run extracts with the LLM and zero fallback errors while
an unknown supplier still falls back to regex. The API test walks
list → mark → relearn → delete and the Verify payload (`supplier_layout`,
`layout_similarity`, `needs_review`); the scoping test proves another tenant
gets `404` on delete and re-learn.

Frontend: `layouts-page.test.tsx` (5) covers the list with both pills, the
actionable empty state, error retry, re-learn refreshing the confidence, and
delete requiring confirmation; `verify-page.test.tsx` gained the badge and
the mark action (mark posts the document id, toasts, and refreshes).

## Limits

The fingerprint is structural, not visual: it reads heading words from the
extracted text, so a scanned-image PDF with no text layer has nothing to
fingerprint and simply never learns. Confidence is a mean similarity, not an
accuracy measurement — the fallback-drop test above is the accuracy evidence,
and it is a stub-transport proof, not a billing-grade metric. A layout whose
supplier renames itself repeatedly will fragment into several rows under
different `supplier_key`s; the library would rather hold two honest layouts
than merge two suppliers into one guess.
