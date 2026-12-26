Place real (anonymized) trade documents here. Do not commit actual
customer documents. Use redacted or synthetic-but-realistic samples.
Each document must be accompanied by a .expected.json file listing the
fields that should be extracted and their expected values.

Each sidecar may include a `document_type` (`commercial_invoice`,
`export_declaration`, `draft_bl`, or `freight_invoice`) and a `fields` object
whose values are the expected extracted values. If `document_type` is omitted,
the PDF filename must begin with its document type.

Before building the API layer, require 100% exact field-value agreement and
zero missing source snippets or page numbers across a representative,
anonymized sample set. Track extraction coverage separately; do not treat
missing expected values as successful extraction.
