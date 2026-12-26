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

Review events append to `DocumentFieldVerification`. The existing database
columns `actor` and `created_at` are also exposed as `reviewed_by` and
`reviewed_at` on the JSON response. Value changes use `overridden` status;
confirmation uses `confirmed`. Events preserve the extracted value, reviewed
value, optional page/snippet, reviewer, timestamp, and reason.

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

`ready_for_lodgement` is true only when a persisted check passes, every
required document is present, and no required document remains unextractable.
The status payload is tenant-scoped through the same shipment access service
as uploads and checks.

## Validation

`apps/documents/tests/test_review_api.py` covers scanned manual-entry
correction, reviewer confirmation, reason-required discrepancy override,
readiness transition, audit metadata, and tenant isolation. The full backend
suite later passed with 261 tests after the customer UI/API work.
