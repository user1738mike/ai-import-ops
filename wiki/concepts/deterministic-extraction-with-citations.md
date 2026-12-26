# Deterministic extraction with citations

Extraction runs without AI: a pypdf-backed page-text source feeds
label-regex finders that attribute every captured value to the page it came
from, and adapters assemble Block 1 schema instances. Because the schema
constructors validate everything (HS code shape, Decimal precision, line
arithmetic, total reconciliation), a successfully parsed document is
already a trusted domain object; parse failures surface as
`ExtractionError` naming the missing field, and inconsistent documents
surface as pydantic `ValidationError`. Every extracted field carries a
`SourceCitation(document_id, page, confidence)`; the deterministic parser
records confidence 1. The standardized extractor stack (`base.py`,
`llm_extractor.py`, `fallback_extractor.py`) returns raw values with
per-field confidence and page attribution for every backend;
`to_field_values()` hands the rule engine plain values, and the engine
stays confidence-blind — low confidence only raises the UI's
"needs human review" flag via `needs_review()`, while rules still run on
whatever was extracted. The same schema outputs, citations included, feed
[[cross-document-reconciliation-engine]] and
[[hs-lookup-and-landed-cost-calculator]]; an AI extraction path can later
replace only the finder layer and supply measured confidences.
