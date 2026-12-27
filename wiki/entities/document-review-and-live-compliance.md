# Document Review and Live Compliance

## Field review endpoints

All routes require an authenticated user and scope the document through the
requester's active workspace or legacy creator-owned shipment access.

| Method / route | Behavior |
| --- | --- |
| `GET /api/documents/{document_id}/file/` | Streams the original PDF inline only for a user who can access the owning shipment. |
| `POST /api/documents/{document_id}/fields/{field_name}/confirm/` | Confirms the current extracted value and appends a `confirmed` review event. |
| `POST /api/documents/{document_id}/fields/{field_name}/correct/` | Accepts a non-empty text or numeric `verified_value` and required `reason`; supports manual values for scanned/unextractable documents. |
| `POST /api/documents/{document_id}/fields/{field_name}/override/` | Accepts a reviewer-selected value and required reason only when the latest compliance snapshot has a mismatch for that document field. |
| `POST /api/documents/{document_id}/fields/manual/` | Records a `manual` entry (`field_name` must belong to the document type, `reason` required, `unit` optional but validated) for a scanned or unextractable document, then refreshes the global compliance snapshot. |

Review events append to `DocumentFieldVerification`. The existing database
columns `actor` and `created_at` are also exposed as `reviewed_by` and
`reviewed_at` on the JSON response. Value changes use `overridden` status;
confirmation uses `confirmed`; reviewer-typed values for unreadable paper use
`manual`. Events preserve the extracted value, reviewed value, optional
page/snippet, reviewer, timestamp, reason, and — for weights — the asserted
`unit`, which the orchestration layer writes into the document's
`weight_unit` field so the checker can normalize to kilograms instead of
guessing.

Each accepted mutation immediately calls the deterministic shipment checker.
The resulting `CheckRun` snapshot contains the effective values, and the
document-set hash includes the latest per-field review event IDs. Repeated
checks with no new upload or review event reuse the existing snapshot. A
reviewed value from a scanned document makes the document usable for checking;
unreviewed extracted values from an invalid run are not passed to the checker.

## Compliance status endpoints

| Method / route | Behavior |
| --- | --- |
| `GET /api/compliance/shipments/{shipment_id}/` | Returns the latest check, required-document checklist, mismatch details, unextractable document types, and readiness. Before the first check, the checklist is derived from currently uploaded documents. The checklist is resolved through `resolve_required_documents`, so a sea shipment is asked only for a bill of lading and an air shipment only for an airway bill. |
| `POST /api/compliance/shipments/{shipment_id}/` | Runs the current ruleset and returns the refreshed status payload. |

`ready_for_lodgement` is true only when a persisted check exists, every required
document is present, no required document remains unextractable, and every
finding of that check has a recorded resolution. The payload also carries
`unresolved_discrepancy_count` and a `discrepancies` list whose items are keyed
by `finding_key`, carry `resolvable`, and embed the latest `resolution` (or
`null`). Readiness is therefore review-adjusted: a resolved conflict no longer
blocks, while `CheckRun.passed` keeps reporting the raw engine verdict. See
[[discrepancy-resolution-and-readiness]].

The status payload is tenant-scoped through the same shipment access service
as uploads and checks.

## Discrepancy endpoints

| Method / route | Behavior |
| --- | --- |
| `GET /api/shipments/{shipment_id}/discrepancies/` | Every finding of the latest check with `finding_key`, `code`, `field_name`, `documents`, `message`, `values`, `severity`, `resolvable`, `unresolved`, and the latest `resolution`; plus `unresolved_count`. |
| `POST /api/shipments/{shipment_id}/discrepancies/{finding_key}/resolve/` | Appends a `DiscrepancyResolution` (`accept_source_a`, `accept_source_b`, or `override` with a required reason), re-runs the check, and returns the resolution, refreshed `CheckRun`, and the full status payload. Unknown keys are `404`; `missing_document` and `missing_field` are refused with `400`. |

## Validation

`apps/documents/tests/test_review_api.py` covers scanned manual-entry
correction, reviewer confirmation, reason-required discrepancy override,
readiness transition, audit metadata, and tenant isolation.
`apps/documents/tests/test_manual_fields.py` covers the manual-entry endpoint
(reason/value validation, per-document field guard, kilogram comparison of a
manual weight with a unit, refusal of unconvertible units, append-only history,
ownership scoping). `apps/compliance/tests/test_discrepancy_resolution.py`
covers finding-key stability, listing, source-A/source-B acceptance, required
override reasons, the repairable-versus-resolvable split, append-only
supersession, survival across re-checks, and tenancy.
