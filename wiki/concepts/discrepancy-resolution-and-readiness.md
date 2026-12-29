# Discrepancy resolution and review-adjusted readiness

The deterministic engine answers "do these documents agree?" — a question with
no reviewer in it. Lodgement readiness answers a different question: "has a
human settled everything that disagreed, and is the packet complete?" The two
are kept apart on purpose, so an audited judgement never rewrites the evidence.

## Findings have stable identities

Every finding of a check is addressable by

```
finding_key = sha1(code | field_name | sorted(document_types))
```

(`apps/compliance/discrepancies.py`). The key excludes the offending values:
accepting a conflict means "this kind of conflict, on this field, between these
documents, is settled", and that decision must survive a re-upload that
produces the same conflict with new numbers. Keys are computed from the
persisted `CheckRun.result`, so older snapshots stay addressable without a
migration.

## Two different actions, two different endpoints

| Reviewer intent | Endpoint | Effect |
| --- | --- | --- |
| "This value is right" (one document) | `POST /api/documents/{id}/fields/{field}/{confirm,correct,override}/` | Appends a `DocumentFieldVerification` and re-runs the check; the *value* changes, so the finding usually disappears on its own |
| "I cannot read this document" | `POST /api/documents/{id}/fields/manual/` | Appends a `manual` verification (reason required, `unit` optional but validated) and re-runs the check |
| "This conflict is settled" (cross-document) | `POST /api/shipments/{id}/discrepancies/{finding_key}/resolve/` | Appends a `DiscrepancyResolution`; the documents are **not** edited, the finding simply stops blocking readiness |

The split matters: a correction changes evidence, a resolution records a
decision. Only the discrepancy banner in the split-screen audit calls the
resolution endpoint; only individual field rows call the field-review
endpoints.

## Resolvable versus repairable findings

`RESOLVABLE_FINDING_CODES` is deliberately short:

| Code | Resolvable | Why |
| --- | --- | --- |
| `mismatch` | yes | Two documents state different values; a reviewer may accept one |
| `missing_weight_unit` | yes | The paper omits a unit; a reviewer may accept the reading |
| `missing_document` | no | Upload the paperwork |
| `missing_field` | no | Enter the value |

A missing document or missing field is repaired, never acknowledged away, so
the resolution endpoint refuses those keys with `400`.

`accept_source_a` / `accept_source_b` require a conflict between exactly two
documents and record the accepted document type. Anything else needs
`override` with a required audit reason.

## Readiness maths

`apps/compliance/services/status.py` builds one payload for both the status
endpoint and the resolution endpoint:

```
ready_for_lodgement =
    a check exists
    and no required document is missing
    and no required document is unextractable
    and every finding of the latest check has a resolution
```

Because the empty case holds trivially, this is identical to the old
`check_run.passed` rule when nothing has been resolved. Resolving a finding
flips readiness without touching `CheckRun.passed`, which keeps reporting the
RAW engine verdict — so the audit trail can always show "the documents
disagree" next to "a reviewer accepted it on this date for this reason".

## Who is allowed to decide

A resolution is a decision, so the queue distinguishes three kinds of unsettled finding:

- **Decidable** — one side carries a checkable fact the other does not (an ISO 6346 check
  digit that confirms, the only ten-digit HS code, the only ISO 4217 currency, the only
  positive number). The rules engine reports the source it would accept and a confidence
  between 0.85 and 0.97, and only at or above 0.80 may the machine close it in bulk.
- **Equivocal** — the values differ only in casing or punctuation. Reported at 0.75: shown
  to the clerk, never bulk-accepted, because "these might be the same thing" is a
  judgement about the paper, not a fact about the format.
- **Not a decision at all** — `missing_document`, `missing_transport_document`,
  `missing_field`. These are repairs: the finding can carry the values of the documents
  that *did* state the field, but there is no second source to accept, so the queue shows
  guidance and offers no accept button. Resolution still refuses them, and a resolution
  row that exists only in the queue's imagination would be worse than none.

Every recommendation records the document it came from, so the audit trail reads
"the machine accepted commercial_invoice because only it carried a ten-digit code", next
to the clerk-read rows.

Phase 3 adds the second opinion a clerk actually uses in the workbench: the copilot
([[reconciliation-copilot]]) recommends a source from the workspace's own pattern library
and from each document's internal arithmetic, and only once five decisions back the
pattern. Accepting it is still a resolution — recorded with the distinct
`accept_recommended` action and the copilot's reasoning as its reason — so the question
"how often was the machine's suggestion kept?" is a query, not an inference. Disagreeing
is also recorded: `flag-pattern` writes an append-only `PatternFlag` and teaches the
library, which is how a wrong pattern loses its confidence instead of being overwritten.

## Audit trail

`DiscrepancyResolution` is append-only: `shipment`, `finding_key`,
`finding_code`, `field_name`, `documents`, `resolution_action`,
`accepted_document`, `reason`, `resolved_by`, `resolved_at`. The latest row per
key wins; superseded rows remain as history, exactly like
`DocumentFieldVerification`.

Tests: `apps/compliance/tests/test_discrepancy_resolution.py` and
`apps/documents/tests/test_manual_fields.py`. See
[[document-review-and-live-compliance]] and
[[cross-document-reconciliation-engine]].
