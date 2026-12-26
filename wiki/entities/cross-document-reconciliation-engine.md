# Cross-Document Reconciliation & Missing Paperwork Engine (Block 2)

The versioned, deterministic rules are implemented in
`apps/compliance/rules/{base.py,acd_v1.py,registry.py}`. They use no LLM
decision-making. `reconcile(bundle, version="acd_v1")` evaluates validated
Block 1 schema objects; `reconcile_document_dicts(document_set)` applies the
declarative cross-field checks to extracted dictionaries.

## Missing paperwork by transport mode

`required_document_types(mode)` returns these mandatory document sets:

| Mode | Required documents |
| --- | --- |
| Sea | Commercial invoice, packing list, bill of lading |
| Air | Commercial invoice, packing list, airway bill |
| Road / rail | Commercial invoice, packing list, plus at least one transport document |

`MissingDocumentsRule` reports absent members of the mode-specific set as an
error. `TransportDocumentPresenceRule` separately requires a transport
document for road and rail; no road- or rail-specific document schema is
defined yet. Certificate-of-origin, insurance, IDF, and PVoC requirements
are not inferred by this ruleset because their conditional legal rules have
not been specified.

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

## Cross-field extraction checks

`DOCUMENT_FIELD_MAP` defines the extraction fields associated with each
legacy ACD document key:

| Key | Expected fields |
| --- | --- |
| `draft_bl` | `product_name`, `weight`, `weight_unit`, `container_number`, `shipper_name`, `consignee_name` |
| `commercial_invoice` | `hs_code`, `product_name`, `quantity`, `unit_price`, `value`, `currency`, `weight`, `freight_amount`, `shipper_name`, `consignee_name` |
| `freight_invoice` | `freight_amount`, `currency`, `prepaid_or_collect` |
| `export_declaration` | `hs_code`, `product_name`, `quantity`, `weight`, `value`, `currency` |

The published `ACD_V1_CROSS_FIELD_RULES` compares HS code and currency
exactly; product name and shipper/consignee names after case/whitespace
normalization; and value, weight, and freight amount numerically with zero
tolerance. A field is compared only when at least two present documents are
defined to carry it. Missing documents are handled by the bundle rules,
not inferred from an incomplete cross-field comparison. Quantity is not a
cross-document comparison in this version.

Dictionary aliases are retained for compatibility: `invoice` maps to
`commercial_invoice`, `airway_bill` and `bill_of_lading` map to `draft_bl`,
and `packing_list` maps to `export_declaration`. Unknown keys do not
participate in the field-map comparisons.

## Audit and tests

`run_cross_field_audit` records the applied rule version, check timestamp,
input identifiers or stable field hashes, exact field snapshots, pass/fail,
and findings. Focused tests are in
`apps/compliance/tests/test_reconciliation.py`,
`test_cross_field_rules.py`, and `test_audit.py`.
