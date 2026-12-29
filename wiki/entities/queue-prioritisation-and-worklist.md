# Queue Prioritisation and the Worklist

Phase 2, Block A. The Control Tower answers *what is the state of everything*; the
queue answers *what do I do next*. `/queue` is one ranked list of every file still
in the clearing process, and the ranking is a pure function of facts the register
already holds — never a model guess, never an estimate.

## The ranking — `apps/shipments/services/queue.py`

`build_queue()` triages each shipment once (reusing `triage_shipment`, so the queue
and the Control Tower can never disagree about a file's state), scores it, and sorts
by `(-score, reference)`. The reference tie-break matters: two clerks refreshing the
same workspace must see the same top row.

| Component | Weight | Why |
| --- | --- | --- |
| Past free time | `100 + 10 × min(days_overdue, 10)` | money is already charging |
| Inside the last 2 free days | `40 − 10 × free_days_remaining` | the clock is the urgency |
| No audit run yet | `+25` | nothing can be verified |
| Unresolved findings | `+8` each, capped at 5 | blocks lodgement |
| Missing mandatory documents | `+6` each, capped at 4 | blocks lodgement |
| Ready to lodge | `+30` | the one state where the clerk's action unblocks revenue |

Both caps exist so one abandoned file cannot bury the rest of the list, and the
overdue term is capped at ten days for the same reason.

## Urgency bands

`urgency_for()` names *why* a row is present, and the UI's filter buttons are those
bands:

- `overdue` — past free time, storage charging
- `demurrage` — inside the last two free days
- `blocked` — no audit, missing paperwork, or unresolved findings
- `ready` — clean packet, nothing blocks lodgement
- `in_flight` — none of the above; nothing acute

`gate_out` shipments are excluded (`ACTIVE_STAGES`): a delivered file is not work.

## Money

`demurrage_accrual()` prices `daily_rate × days_overdue` **only** when the shipment
carries an explicit `daily_demurrage_rate`. An overdue file with no rate is counted in
`summary.unpriced_overdue` and the drawer says "No daily rate on file — exposure not
priced" — never `0.00`. The summary's `exposure` amounts are strings
(`"3750.00"`), because the envelope dict bypasses the serializer that would otherwise
coerce the Decimal and DRF's JSON encoder would emit the float `3750.0`.

## Endpoint

`GET /api/shipments/queue/` → `{rows, summary, generated_at}`.

Unpaged and unfiltered on purpose. A page boundary and a server-side band filter both
let the header counts describe rows the clerk was never given; the UI bands the one
ranked list it received, so what it counts and what it shows are the same objects.
Row money and rates pass through `QueueRowSerializer` and are strings.

## Frontend

- `src/lib/queue-store.tsx` — one fetch shared by the rail badge (`overdue` count,
  hidden at 0) and the screen.
- `src/features/queue/queue-page.tsx` — the ranked table (free time, blocking
  reasons, urgency pill, score), band filter buttons carrying the server's counts,
  the exposure/unpriced pills, and the key map: **J/K** move, **Enter** opens the
  row, **O** opens the shipment file, **E** downloads the customs entry CSV,
  **P** runs the document audit. `?` opens the shared shortcut sheet.
- `src/features/queue/queue-row-drawer.tsx` — reasons in scoring order, free-time and
  demurrage cards, paperwork counts, missing-document pills, and three actions that
  hit real endpoints: open the file, run the audit, download the entry CSV (the gated
  endpoint's 409 blockers are shown verbatim), plus an explicit stage advance whose
  blockers come back from `POST /api/shipments/<id>/stage/`.

`SHORTCUT_BINDINGS` was corrected to match: it previously advertised `E`/`O`/`P`/`U`
as workbench actions that were never wired. `U` ("share the client link") is gone
because the portal endpoint it would call does not exist yet.

## Tests

- `apps/shipments/tests/test_queue_scoring.py` (14) — the clock, the caps, the
  ordering, the tie-break, delivery exclusion, and unpriced exposure.
- `apps/shipments/tests/test_queue_api.py` (7) — envelope, ordering, empty queue,
  unpriced reporting, delivery exclusion, workspace scoping, session requirement.
- `frontend/src/features/queue/queue-page.test.tsx` (8) — rows, empty, error+retry,
  local banding without a second request, the J/K/Enter/O key path, audit refresh,
  the export refusal, and the unpriced drawer copy.
  Plus a rail-badge case in `app-shell.test.tsx`.

## Deliberate limits

- No drag-to-reorder: the order is a claim about the business, so it is computed, not
  curated.
- No bulk actions yet — every decision the drawer takes is per file.
- The band filter is client-side on a bounded list; if the register ever grows past a
  few hundred active files this becomes a server query with a stable cursor.
