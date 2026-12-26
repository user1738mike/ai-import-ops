# Canonical document taxonomy (nine types)

`apps/documents/taxonomy.py` is the single source of truth for document
identity. The Django model enum, the upload/ingestion API, the extraction
field schemas, the frontend selectors, and the compliance rule sets all
import from it, so the layers cannot drift apart again.

## The nine canonical types

Order is meaningful: it is the presentation order in selectors and the
tie-break order when the engine attributes a mismatch to "the odd document
out".

| # | Type | Label |
| --- | --- | --- |
| 1 | `commercial_invoice` | Commercial invoice |
| 2 | `packing_list` | Packing list |
| 3 | `bill_of_lading` | Bill of lading |
| 4 | `airway_bill` | Airway bill |
| 5 | `export_declaration` | Export declaration |
| 6 | `certificate_of_origin` | Certificate of origin |
| 7 | `insurance_certificate` | Insurance certificate |
| 8 | `idf_permit` | IDF / permit |
| 9 | `freight_invoice` | Freight invoice |

Every one of the nine is **first class**: they are distinct documents, never
folded into each other. In particular `export_declaration` is its own type
with its own extraction schema, its own field map, and its own ACD rules; it
is never aliased to `packing_list`, and a packing list is never treated as an
export declaration.

## Legacy aliases

Ingestion and the rule engine still accept older spellings through
`LEGACY_DOCUMENT_ALIASES`. Each legacy key maps to exactly one canonical
type; `canonical_document_type()` resolves them and raises `ValueError` for
anything unknown.

| Legacy key | Canonical type |
| --- | --- |
| `invoice` | `commercial_invoice` |
| `draft_bl` | `bill_of_lading` |
| `awb`, `air_waybill` | `airway_bill` |
| `coo` | `certificate_of_origin` |
| `insurance` | `insurance_certificate` |

`draft_bl` was a historical name for the bill of lading, so it is folded into
`bill_of_lading` by migration `0005_canonical_document_taxonomy` (the reverse
migration is a deliberate no-op). `packing_list` and `export_declaration` have
no aliases at all.

## Transport document family

A sea shipment carries a bill of lading, an air shipment an airway bill. They
are distinct types that occupy the same rule slot:

- `TRANSPORT_DOCUMENT_FAMILY = {bill_of_lading, airway_bill}`
- `TRANSPORT_DOCUMENT_BY_MODE = {sea: bill_of_lading, air: airway_bill}`
- `transport_document_for_mode(mode)` — the expected type for a mode, or
  `None` for road/rail/unknown.
- `family_is_satisfied(type, present)` — true when the type, or a member of
  its family, is present. This is why a rule naming both transport documents
  does not demand both.
- `resolve_required_documents(required, present, transport_mode)` — collapses
  a required list to what this shipment must actually carry: the uploaded
  transport document when there is one, otherwise the mode's expected type
  (defaulting to `bill_of_lading` when the mode does not say).

Both the compliance checker and the status/checklist endpoint resolve through
this helper, so a sea shipment is asked only for a bill of lading and an air
shipment only for an airway bill.

## Weight-bearing documents

`WEIGHT_BEARING_DOCUMENT_TYPES` names the five documents whose declared
weight participates in cross-document reconciliation:
`commercial_invoice`, `packing_list`, `bill_of_lading`, `airway_bill`,
`export_declaration`. All of them are compared in kilograms — see
[[decimal-precision-and-tolerances]].

## Drift guards

The taxonomy is asserted, not just documented:

- `apps/documents/models.py` asserts the model choices match the taxonomy and
  builds `DocumentType` from it.
- `apps/compliance/rules/base.py` asserts `DOCUMENT_FIELD_MAP` follows the
  same order and sets `DOCUMENT_KEYS = CANONICAL_DOCUMENT_TYPES`.
- `apps/documents/extractors/schema.py` asserts its `DOCUMENT_SCHEMAS` keys
  equal the taxonomy, so every type is extractable.
- `apps/documents/tests/test_taxonomy.py` checks the model, serializer,
  schema, and rule layers against the taxonomy, plus aliases and the
  transport family.

See [[cross-document-reconciliation-engine]] and
[[acd-cross-document-match]].
