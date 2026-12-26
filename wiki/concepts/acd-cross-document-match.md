# ACD cross-document match (deterministic core)

The deterministic `acd_v1` core compares declared value and currency against
the invoice, gross weight and package counts against transport documents,
and Incoterms across shipment, invoice, and bill of lading. These bundle
comparisons use exact equality; invoice and packing-list schemas independently
validate their internal totals using documented tolerances. Every invoice
line is checked for the required 10-digit HS format. Missing mandatory
documents are flagged per transport mode. Rules run as versioned sets
(`acd_v1`, effective 2026-08-03) resolved through a registry, so a future
threshold change ships as `acd_v2` while dated re-checks keep using v1.
Rules exist in two equivalent shapes: declarative `CrossFieldRule` entries
applied to per-document extraction dictionaries (`RULES_VERSION`,
`reconcile_document_dicts`) and bundle rule classes applied to validated
schema objects. The dictionary path uses the legacy ACD field map; HS code
is exact and length-sensitive, names normalize case and whitespace, and the
configured numeric fields use zero tolerance. Quantity is not cross-checked
in this rule version. Comparison logic stays in the engine; extractors,
including any LLM path, only produce field dictionaries. These rules run
without any AI call; extraction confidence may later rank which mismatched
field to re-read first. Implemented in
[[cross-document-reconciliation-engine]].
