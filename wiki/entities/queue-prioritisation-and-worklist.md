# The Exception Queue and the Worklist

Phase 2. The Control Tower answers *what is the state of everything*; the queue answers
*what is stopping money today*. `/queue` is one row per **unresolved exception** — not
one row per shipment — and every number on it comes from facts the register already
holds. It is the default landing screen for a signed-in clerk.

## What makes a row — `apps/shipments/services/exception_queue.py`

`build_exceptions()` walks the shipments still in process (`ACTIVE_STAGES`; a delivered
file is not work), and for each one reads `shipment_status_payload`, the same function
the shipment file and the Control Tower use. One exception becomes exactly one row:

| Type | Key | Source |
| --- | --- | --- |
| `discrepancy` | the finding's `finding_key` (sha1) | unresolved cross-document findings |
| `missing_document` | `missing_document:<type>` | the required-document checklist, per mode |
| `unextractable_document` | `unextractable:<type>` | documents filed but not readable |
| `audit_pending` | `audit_pending` | no audit has run, so nothing was compared |

Keys are stable across requests, which is what lets the bulk endpoint name a row, and
what makes a duplicate key mean "already handled" rather than "another row".

### Paperwork is not a conflict

The engine reports a field it could not cross-check as `missing_document` **and** it
carries the values of the documents that *did* state that field. Read naively those look
exactly like a conflict with a decidable winner, and an early build did read them that
way: the queue offered an "accept" that the resolution service refused, once per field
the missing document would have carried. So a finding whose code is
`missing_document`/`missing_transport_document` is classified as paperwork — one row per
unfiled document, folded into the checklist so it is never reported twice, `resolvable`
false, no recommendation, and **no effect on the exposure arithmetic**.

## Money at risk

`money_at_risk()` = landed-cost total × unresolved **conflicts** + demurrage
(`days_overdue × daily_demurrage_rate`). A shipment with a valuation in KES, two open
conflicts and 2 days overdue at KES 500/day reads `201000.00`. Rules that keep the
number honest:

- A single currency or nothing. USD valuation plus KES demurrage cannot be added here,
  so the parts are reported (`duty_at_risk`, `demurrage_at_risk`) and
  `money_at_risk` stays `null` with `money_at_risk_unpriced: true`.
- No valuation means unpriced, never `0.00`. Unpriced rows sort last and the summary
  counts them (`unpriced`, `priced_rows`), because "we do not know" is not "nothing".
- Amounts are strings produced from `Decimal` (`"201000.00"`), so no float crosses the
  wire and the browser never re-derives a number.

## Recommendations — `apps/compliance/services/recommendations.py`

Every row may carry `recommended_action {kind, document, reason, confidence}`. A
recommendation may only come from a signal that is *checkable*, never from a hunch:

| Field | Rule | Confidence |
| --- | --- | --- |
| `container_number` | the only value whose ISO 6346 check digit confirms itself | 0.97 |
| `hs_code` | the only value that is a full ten-digit tariff line | 0.95 |
| `currency` | the only ISO 4217 code on the table | 0.90 |
| `incoterm` | the only Incoterms 2020 code | 0.90 |
| numbers (`quantity`, `weight`, `value`, `freight_amount`, `declared_value`) | the only positive number | 0.85 |
| any field | the values differ only in casing/punctuation (OCR noise) | 0.75 |

Nothing is recommended when zero or several documents pass — including two well-formed
but different HS codes, where guessing is worse than asking. There is deliberately **no
majority vote**: findings are reported pairwise, so with two documents there is no
majority to take, and the "same text, different noise" case is already covered by the
0.75 rule. `BULK_ACCEPT_THRESHOLD` is `0.80`, so the noise case is shown to the clerk and
never closed by machine.

## Endpoints

`GET /api/queue/?sort=&min_money_at_risk=&max_free_days=&blocked_only=&customer_tier=`

→ `{rows, summary{total, by_type{…}, blocked, tier_a, with_recommendation, unpriced,
priced_rows, exposure{currency, amount}}, sort, filters{…echo…}, generated_at}`.

Sorting is `money_at_risk` (default; unpriced last), `free_days` (ascending, nulls last),
or `customer_tier` (A→B→C→unranked), always with a stable `exception_key` tie-break.
Filtering and sorting are server-side because they are part of the contract; the echo
lets the client prove which view it is showing. The list is unpaged: a clerk works a
bounded list, and a page boundary would let the header counts describe rows nobody was
given. Bad parameters are a `400`, not a silently ignored filter.

`POST /api/queue/bulk-accept/ {exception_keys: [...]}` (≤ 200 keys)

→ `{results[{exception_key, status, message, resolution_id}], accepted, skipped, failed,
threshold}`. The endpoint is a **report**, not a transaction: a key that cannot be
accepted comes back with its own reason while the others are applied, because they were
independent decisions. `accepted` only ever describes rows at or above the threshold;
below it the message is `Confidence 0.75 is below the 0.80 bulk threshold — a clerk has
to decide`; a key that is no longer open is `failed`; a repeated key inside one batch is
`skipped`/`Already handled`.

## Screens and keys

- `src/lib/queue-store.tsx` — one fetch shared by the rail badge and the screen. It
  keeps the *unfiltered* `openCount` beside the filtered rows, so narrowing the list
  never makes the rail badge lie.
- `src/features/queue/queue-page.tsx` — sort buttons, four priority chips (money > KES
  500k, free days ≤ 2, blocked, tier A), a bulk toolbar that counts what it will send
  (`1/2` when one selected row is below the gate), the attention banner of skipped and
  failed messages, and the table: checkbox, exception, money, free days, tier,
  recommended action. **J/K** move, **Enter** accepts the recommendation on the focused
  row (or opens the drawer when there is none), **E** edits the source value, **O**
  overrides, **Esc** closes, `?` opens the shared sheet. Every key is ignored while the
  caret is in a field.
- `src/features/queue/queue-row-drawer.tsx` — one drawer with three intents: `view`
  (evidence per document with an Accept per document, the recommendation card with its
  confidence pill and, below the gate, the "below the bulk threshold" note), `edit`
  (the correct value, applied through the field-review endpoint), `override` (a required
  reason). Findings that are repairs, not decisions, get guidance instead of a button.
- Landing and navigation: `/queue` is the post-login landing, the rail lists **Exception
  Queue above Control Tower**, and the Control Tower carries an "Open Exception Queue"
  link the other way.
- Importer tiers are settable on the clients screen (Unranked/A/B/C), so the tier column
  and the tier filter are fed by data a clerk can actually enter.

## Tests

- `apps/shipments/tests/test_exception_queue.py` (17) — envelope and echo, row shapes,
  pricing rules incl. the cross-currency refusal, sort orders, filters, bad parameters,
  resolved findings leaving the queue, and the paperwork-is-one-repair-row regression.
- `apps/shipments/tests/test_queue_bulk_accept.py` (6) — mixed accept/skip, the
  threshold through the service, duplicate and unknown keys, missing paperwork,
  payload validation, authentication.
- `apps/compliance/tests/test_recommendations.py` (13) — the threshold constant, each
  rule, the ISO 6346 check digit, the 0.75 noise case, and the abstentions.
- `frontend/src/features/queue/queue-page.test.tsx` (7) — rows and their formatting, the
  three states, the server-side filter/sort calls, the J/K/Enter/E/O/Esc path, and the
  bulk gate. Plus the rail badge and the nav order in `app-shell.test.tsx`.

## Deliberate limits

- One row per exception means one file can occupy several rows; the money is reported
  per row and the summary's `exposure` is the sum over priced rows only.
- No drag-to-reorder: the order is a claim about the business, so it is computed.
- The rail badge is open exceptions, not overdue files — a file's clock is a column on
  the row, not a second counting scheme.
- Bulk accept is bounded at 200 keys; past that a clerk is bulk-closing work nobody read.
