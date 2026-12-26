# Cross-Document Reconciliation & Missing Paperwork Engine (Block 2)

The versioned, deterministic rules are implemented in
`apps/compliance/rules/{base.py,acd_v1.py,registry.py,weights.py}`. They use no
LLM decision-making. `reconcile(bundle, version="acd_v1")` evaluates validated
Block 1 schema objects; `reconcile_document_dicts(document_set)` applies the
declarative cross-field checks to extracted dictionaries.

All document vocabulary comes from `apps/documents/taxonomy.py`; see
[[canonical-document-taxonomy]] for the nine canonical types.

## Missing paperwork by transport mode

`required_document_types(mode)` returns the mandatory document set per mode:

| Mode | Required documents |
| --- | --- |
| Sea | Commercial invoice, packing list, bill of lading |
| Air | Commercial invoice, packing list, airway bill |
| Road / rail | Commercial invoice and packing list, plus some transport document |

`MissingDocumentsRule` reports absent members of the mode-specific set as an
error. `TransportDocumentPresenceRule` separately requires a transport
document for road and rail; no road- or rail-specific document schema exists
yet. Certificate-of-origin, insurance, IDF, and PVoC requirements are not
inferred by this ruleset because their conditional legal rules have not been
specified.

The bill of lading and the airway bill are a **family**: either satisfies the
transport-document slot (`family_is_satisfied`,
`resolve_required_documents`). A rule naming both therefore never demands
both, and the `/api/compliance/shipments/{id}/` checklist resolves the required
list through the same helper using the shipment's transport mode.

## Validated bundle checks

The `acd_v1` bundle rules also check:

- Declared currency and value against the commercial invoice when shipment
  declaration values are present (exact equality).
- Packing-list gross weight and package count against each transport
  document (exact equality).
- Shipment, invoice, and bill-of-lading Incoterms for agreement.
- Ten-digit HS-code format on each invoice line.
- Packing-list references to the invoice (warning only).

Each finding has a stable `FindingCode`, severity, message, and related
document references. Rule versions are resolved by the registry; unknown
versions raise instead of falling back to another ruleset.

## Weight normalization

Every cross-document weight comparison happens in kilograms, through
`apps/compliance/rules/weights.py` and exact `Decimal` factors (no floats):

| Unit | Factor to KG |
| --- | --- |
| `KG`, `KGS`, `KILOGRAM(S)` | `1` |
| `LB`, `LBS`, `POUND(S)` | `0.45359237` |
| `MT`, `T`, `TON`, `TONS`, `TONNE(S)` | `1000` |
| `G`, `GM`, `GR`, `GRAM(S)` | `0.001` |

`document_weight_kg(document)` reads the document's weight and unit, converts
to KG, and raises `MissingWeightUnitError` when the weight carries no usable
unit (a bare `100` is ambiguous, never guessed) or
`UnparseableWeightError` for non-numeric text. `weights_match(left, right)`
compares normalized kilograms within `WEIGHT_KG_TOLERANCE` (0.001 KG — one
gram, which absorbs last-place conversion rounding but cannot hide a real
discrepancy). `format_kg()` renders the normalized value in messages.

Consequences in the engine:

- A weight stated without an explicit unit produces a
  `missing_weight_unit` failure on that document and is excluded from the
  comparison rather than compared against a guess.
- `100 KG` against `100 LBS` fails: the LB side normalizes to `45.359237 KG`.
- Mismatch messages quote both the raw and the normalized values, e.g.
  `weight: commercial_invoice=100 (100 KG) does not match packing_list=100
  (45.359237 KG) after normalization to KG`.

The regex extractor canonicalizes any KG spelling to `weight_unit: "KG"` so
the same unit string reaches the comparison regardless of source formatting.

## Cross-field extraction checks

`DOCUMENT_FIELD_MAP` defines the extraction fields associated with each
canonical document type. `DOCUMENT_KEYS = CANONICAL_DOCUMENT_TYPES`, and the
map is asserted to follow taxonomy order.

| Key | Expected fields |
| --- | --- |
| `commercial_invoice` | `hs_code`, `product_name`, `quantity`, `unit_price`, `value`, `currency`, `weight`, `weight_unit`, `freight_amount`, `shipper_name`, `consignee_name` |
| `packing_list` | `hs_code`, `product_name`, `quantity`, `weight`, `weight_unit`, `package_count` |
| `bill_of_lading` | `product_name`, `weight`, `weight_unit`, `container_number`, `shipper_name`, `consignee_name` |
| `airway_bill` | `product_name`, `weight`, `weight_unit`, `shipper_name`, `consignee_name` |
| `export_declaration` | `hs_code`, `product_name`, `quantity`, `weight`, `weight_unit`, `value`, `currency` |
| `certificate_of_origin` | `hs_code`, `product_name`, `origin_country` |
| `insurance_certificate` | `insured_value`, `currency` |
| `idf_permit` | `idf_number`, `importer_name` |
| `freight_invoice` | `freight_amount`, `currency`, `prepaid_or_collect` |

The published `ACD_V1_CROSS_FIELD_RULES` compares HS code and currency
exactly; product name and shipper/consignee names after case/whitespace
normalization; and value, weight, and freight amount numerically — weight
after kilogram normalization, the rest within the configured tolerance. A
field is compared only when at least two present documents are defined to
carry it, and only among documents actually present (a transport document
present is enough to satisfy its family slot). Missing documents are handled
by the bundle rules, not inferred from an incomplete cross-field comparison.

Legacy dictionary keys are still accepted and resolved one-to-one through
`LEGACY_DOCUMENT_ALIASES` (`invoice`, `draft_bl`, `awb`/`air_waybill`, `coo`,
`insurance`). `packing_list` and `export_declaration` are separate documents
with no alias between them. Unknown keys do not participate in the field-map
comparisons.

## Audit and tests

`run_cross_field_audit` records the applied rule version, check timestamp,
input identifiers or stable field hashes, exact field snapshots, pass/fail,
and findings. Focused tests are in
`apps/compliance/tests/test_reconciliation.py`,
`test_cross_field_rules.py`, `test_audit.py`,
`test_weight_normalization.py`, and `apps/documents/tests/test_taxonomy.py`.
