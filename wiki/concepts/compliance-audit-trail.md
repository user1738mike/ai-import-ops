# Compliance audit trail

Every compliance decision must be reproducible after the fact. A
`CheckResult` (see [[cross-document-reconciliation-engine]]) records the
rule-set version applied (`rules_version`, e.g. `acd_v1`), when it ran
(`checked_at`, aware UTC), the documents compared (`input_documents`:
SHA-256 of each document's extracted fields, or its repository ID when the
caller has one), the field values each document carried
(`field_values`), whether the run passed, and every violation (`failures`
with code, severity, message, and offending documents). Because the record
holds both the version and the inputs, a disputed shipment can be replayed
against the exact rules that produced the decision, and a later rule
version can be compared run-for-run against the stored v1 outcomes. The
accumulated stream of records is also the product's data advantage:
failure frequencies by field, document type, customer, and extraction
confidence tell you which extractors to harden and which compliance
patterns recur. Deterministic inputs and versioned rules are what make the
trail trustworthy; nothing in the record depends on model behaviour at
audit time.
