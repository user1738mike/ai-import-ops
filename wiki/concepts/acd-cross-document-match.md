# ACD cross-document match (deterministic core)

The deterministic `acd_v1` core compares declared value and currency against
the invoice, gross weight and package counts against transport documents,
and Incoterms across shipment, invoice, and bill of lading. These bundle
comparisons use exact equality; invoice and packing-list schemas independently
validate their internal totals using documented tolerances. Every invoice
line is checked for the required 10-digit HS format. Missing mandatory
documents are flagged per transport mode, with the bill of lading and airway
bill treated as one family so a shipment is never asked for both. Rules run
as versioned sets (`acd_v1`, effective 2026-08-03) resolved through a
registry, so a future threshold change ships as `acd_v2` while dated re-checks
keep using v1.

Rules exist in two equivalent shapes: declarative `FieldRule` entries in
`ACD_V1_RULE_SET` applied to per-document extraction dictionaries
(`RULES_VERSION`, `reconcile_document_dicts`) and bundle rule classes applied
to validated schema objects. The dictionary path covers the nine canonical
document types from [[canonical-document-taxonomy]], with HS code exact and
length-sensitive, names normalized for case and whitespace, and the
configured numeric fields using the stated tolerance. Weight is the special
case: the five weight-bearing documents (`commercial_invoice`,
`packing_list`, `bill_of_lading`, `airway_bill`, `export_declaration`) are
converted to kilograms with exact `Decimal` factors before comparison, a
weight with no explicit unit is reported as `missing_weight_unit` instead of
being compared, and `100 KG` vs `100 LBS` therefore fails. Quantity is
cross-checked across invoice, packing list, and export declaration.
Comparison logic stays in the engine; extractors, including any LLM path,
only produce field dictionaries. These rules run without any AI call;
extraction confidence may later rank which mismatched field to re-read first.
Implemented in [[cross-document-reconciliation-engine]]; unit conversion
details in [[decimal-precision-and-tolerances]].
