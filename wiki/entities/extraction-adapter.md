# Document Extraction Adapter (Block 4)

Deterministic PDF/page-text to schema pipeline. Modules under
`apps/documents/extractors/`: `errors.py`, `pdf_source.py`, `parsing.py`,
`invoice_adapter.py`, `packing_adapter.py`. Tests:
`apps/documents/tests/test_extraction.py`.

## Standardized extractor stack

Alongside the schema adapters, `extractors/` now exposes a dictionary-returning
stack with the same interface for every backend:

- `base.py`: `Extractor` (abstract `extract(document_key, pages,
  document_id)`), `ExtractionResult` (`document_key`, `document_id`,
  `fields`), `FieldExtraction` (`value`, `confidence` in [0,1], optional
  `page`, `document_id`), `ExtractorError`, and
  `REVIEW_CONFIDENCE_THRESHOLD` (0.9). `to_field_values()` flattens a result
  into the plain field->value dictionary the rule engine consumes;
  `needs_review()` lists fields below the confidence threshold for the UI;
  `missing_fields(required)` reports absent canonical fields.
- `llm_extractor.py`: `LlmExtractor(api_key, model, provider,
  transport=None, fallback=None, prompt)` calls Anthropic or OpenAI (SDKs
  imported lazily; provider errors fall through to the injected fallback
  extractor) and parses the JSON payload into `FieldExtraction`s. The
  prompt asks for extraction only, and the class refuses to construct when
  its prompt contains comparison vocabulary (`FORBIDDEN_PROMPT_TERMS`:
  compare/comparison/match/mismatch/tolerance) — rule semantics stay in the
  engine, never in prompts. Tests inject a `transport` callable, so no test
  touches the network or needs an API key.
- `fallback_extractor.py`: `RegexExtractor` label-scans pages for the
  canonical fields (hs_code digits after an HS label, product name, quantity,
  declared value/total, gross weight, weight unit, currency) with confidence 1
  and page attribution; absent fields stay absent rather than being invented.
  Weight units are canonicalized: any `kg`/`kgs`/`kilograms` spelling becomes
  `weight_unit: "KG"` so the engine receives one unit string regardless of how
  the source PDF formatted it.
- `schema.py`: `DOCUMENT_SCHEMAS` defines the expected field set for all nine
  canonical document types, and asserts its keys equal the taxonomy, so every
  uploadable type is extractable. See [[canonical-document-taxonomy]].

Contract split: extractors return raw values plus confidence; the rule
engine (`reconcile_document_dicts`) never reads confidence and applies its
exact/normalized/tolerance rules to whatever was extracted; low confidence
only drives the UI review flag via `needs_review()`. See
[[deterministic-extraction-with-citations]].



## Errors (`errors.py`)

`ExtractionError(ValueError)` — raised for unreadable PDFs, empty
documents, missing fields, and unparseable numeric text; every message
names the document, page, and field involved.

## Text source (`pdf_source.py`)

`PdfTextSource(path).pages() -> list[str]` reads a PDF with pypdf and
returns one text blob per page, 1-based; unreadable files and pages raise
`ExtractionError` instead of leaking pypdf exceptions.

## Page-attributed search (`parsing.py`)

`PageTexts(pages).find(pattern, field_name) -> (value, page)` returns the
first capture group with the page it was found on; `.find_all(pattern,
field_name)` returns every match's groups with pages in document order.
Both raise `ExtractionError` naming the field when nothing matches.
`decimal_field(raw, field_name, page, document_id)` parses comma-tolerant
money/weight text into `Decimal` and raises `ExtractionError` for
non-numeric values.

## Adapters

`parse_invoice(pages, document_id) -> CommercialInvoice` (Block 1 schema)
recognises label lines `Invoice Number:`, `Invoice Date:` (ISO),
`Incoterm:`, `Currency:`, `Seller:`, `Buyer:`, totals labels
(`Subtotal/Freight/Insurance/Other charges/Total`), and row lines
`L<n>|<product>|HS <10-digit>|<qty> <UNIT> x <unit price> = <line total>`.
Line items and header totals all pass through the schema's Decimal
precision and reconciliation validators, so an extracted invoice is by
construction internally consistent.

`parse_packing_list(pages, document_id) -> PackingList` recognises
`Packing List Number:`, `Invoices: a, b`, item rows
`P|<package count>|<net>|<gross>`, and `Packages/Net weight/Gross
weight/CBM:` totals (CBM optional).

Both attach `SourceCitation(document_id, page, confidence=1)` per field:
header citations keyed `invoice_number`, `issue_date`, `incoterm`,
`currency`, `seller.name`, `buyer.name`, totals names; line-item
citations keyed `hs_code` and `line_total` (invoice) or `net_weight`
and `gross_weight` (packing). Confidence 1 marks the deterministic parser;
an AI extraction path later replaces the finder layer and supplies lower
confidences while keeping the same adapter outputs.

Tests generate real two-page PDFs in-memory (minimal valid PDF bytes with
a WinAnsi-encoded Helvetica page tree) and run both adapters through
`PdfTextSource`, asserting values, citation pages (header page 1, totals
page 2), `ExtractionError` for missing fields and bad PDFs, and
`ValidationError` propagation for unreconciled extracted totals and
over-precise quantities. See [[core-shipment-document-schemas]] and
[[deterministic-extraction-with-citations]].
