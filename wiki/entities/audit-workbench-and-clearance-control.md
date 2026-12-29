# Audit Workbench and Clearance Control (Block D)

Block D turns the shipment file into one screen of work: a 50/50 audit
workbench, the HS/landed-cost grid, the six-stage clearance chain with its
demurrage clock, the gated export pack, and the two routes that sit beside the
register (`/simulator`, `/billing`). Every value on these screens is either
typed by the operator or computed by the deterministic engine in
`apps/landed_cost` and `apps/compliance`; nothing is estimated in the browser.

## Endpoints added

| Purpose | Endpoint | Payload |
| --- | --- | --- |
| Read the milestone chain | `GET /api/shipments/{id}/stage/` | `current_stage`, six `stages` with `status`/`occurred_at`/`actor`, `next_stage`, `blockers`, `is_final`, `check`, `days_in_stage`, `history` |
| Advance one stage | `POST /api/shipments/{id}/stage/` | Optional `target_stage`, `note`; `409` with `blockers[{code,message}]` while the packet is not clean, otherwise the refreshed payload plus `advanced` |
| Read the demurrage clock | `GET /api/shipments/{id}/demurrage-settings/` | `ata_date`, `free_days_allowed`, `free_days_remaining`, `days_overdue`, `status`, `daily_demurrage_rate`, `monetary_demurrage`, `notice` |
| Edit the clock | `PATCH /api/shipments/{id}/demurrage-settings/` | `ata_date`, `free_days_allowed` (0–60), `daily_demurrage_rate` (nullable) |
| Export readiness | `GET /api/shipments/{id}/export-pack/` | `ready`, `gates[4]`, `blockers`, `downloads[3]`, `check_rules_version`, `preflight_status`, `preflight_checked_at`, `generated_at` |
| Customs entry data | `GET /api/shipments/{id}/export/csv/` | `<ref>-customs-entry.csv`; `409` + blockers when not ready |
| Audit report | `GET /api/shipments/{id}/export/audit-report/` | `<ref>-audit-report.json`: rules version, per-document hashes and extraction runs, valuation totals, milestones |
| Cost summary | `GET /api/shipments/{id}/export/cost-summary/` | `<ref>-landed-cost.csv`: the statutory chain in invoice currency beside KES |
| Plan and cycle register | `GET /api/billing/usage/` | `plan`, `cycle`, `fee`, per-shipment rows |
| Session bundle | `GET /api/accounts/auth/me/` | Session, profile, plan, usage counts |

## Milestone semantics

`ClearanceEvent` (`apps/shipments/models.py`, migration `0006_clearance_events`)
is append-only and unique per `(shipment, stage)`. The order is
`packet_received → verified → entry_lodged → duties_paid → customs_release →
gate_out`, with `verified` as the gate stage. Filing a packet stamps
`packet_received` through a `post_save` receiver
(`apps/shipments/signals.py`), so the chain always starts with a real timestamp
and actor instead of a synthetic one.

`stage_blockers` refuses to leave `verified` while the latest check is absent,
any mandatory document is missing, any document is unextractable, or any
cross-document finding is unresolved. The blocker codes are stable
(`no_check`, `missing_documents`, `unextractable_document`,
`unresolved:<code>`), which is what the workbench banner and the export dialog
key their "Resolve" links on. Moving *into* `docs verified` is never gated: that
transition is when the operator cleans the packet, and the earlier stages get
backfilled on the first successful advance so the timeline is not empty.

## Demurrage without invented money

The free-day clock is the Block C `free_days_state` helper: sea at `KEMBA` 4
days, air at `KENBO` 2 days, an operator override on the shipment, `tight` at
three days or fewer, overdue below zero. `daily_demurrage_rate` is nullable and
has no default; the payload only carries `monetary_demurrage`
(`amount = rate × days_overdue`, KES) when the operator typed the shipping
line's contracted rate. Without it the card shows the clock and says the fee is
not configured.

## Export gates

`export_readiness` evaluates four gates and reports each with a human detail
string:

1. **Critical discrepancies resolved** — the latest check exists and nothing is
   unresolved. A packet that was never audited fails here with `no_check`.
2. **Mandatory documents complete** — per the transport mode, from the shared
   compliance status payload.
3. **Valuation present and priced** — a saved `LandedCostValuation` whose KES
   column exists, i.e. an explicit exchange rate, source, and date.
4. **KRA pre-flight clear** — the latest `PreflightRun` exists and is not `blocked`; otherwise
   `preflight_not_run` or one `preflight:<check>` blocker per finding. A warning passes the gate.
   See [[kra-preflight]].

The three downloads are individually `enabled` only when every gate passes; the
server refuses them with `409` and the same blocker list, so the dialog can never
offer a file the API would reject. The entry CSV carries the declaration header
(reference, importer, B/L or AWB, mode, ports, rules version), one row per
valuation line with HS code and rates, and the KES totals; the cost summary walks
`FOB → CIF → duty → excise → IDF → RDL → VAT → clearing → total` in the invoice
column and KES beside it, flags the IDF floor when it applied, and states the FX
provenance. The audit report is the disputable record: document hashes,
extraction run ids, reviewer decisions, discrepancy resolutions, the valuation
totals, and the milestone history.

## Billing is configuration, not pricing

`apps/billing` reads `Workspace.plan_config` only. Keys are `tier`,
`subscription_amount`, `per_shipment_amount`, `currency`, `cycle_day`; with none
of them set the API reports `plan.configured = false`, `fee.total = null`, and
`fee.message = "Pricing not configured in workspace settings."` rather than
inventing a subscription. The cycle is the current local month, the register
counts shipments created inside it, and each row states `included`,
`per_shipment`, or `unconfigured` so the UI never implies a charge that was not
configured.

## Workbench behaviour

`/shipments/:id` is one file with a pinned header (reference + copy, importer,
B/L or AWB, Incoterm, mode and port, readiness pill, re-audit, add document,
export pack) and three badge-count tabs:

- **Document audit** (`/verify`) — the 50/50 split. Left: document switcher with
  per-document dots (red unresolved finding, amber unextractable, emerald clean),
  page navigation, zoom, fit-width, rotation, a pinned-page citation pill, and
  the raw file link. The pane is never blank: a viewer that throws is caught by
  its own boundary, a viewer that reports a load error or never settles within
  20 s swaps to a card naming the failure, offering "try again" and the raw file
  link, and the audit column keeps working throughout. Right: the discrepancy
  banner (one card per open finding
  with both source values, jump-to-page, accept source A, accept source B, or a
  reason-bearing override), the field inspector (filters, confidence and page
  citation, confirm/correct/override, manual entry for scanned documents,
  `J`/`K` movement with `Enter` to confirm), and the collapsed audit trail built
  from field verifications and discrepancy resolutions.
- **HS codes and landed cost** (`/landed-cost`) — invoice basis, HS6 combobox
  over `/api/tariffs/search/` with configured duty and excise, per-line
  exciseable/exempt toggle, clearing charges, then the saved waterfall with an
  amber "unsaved edits" alert while the form drifts from the stored valuation.
- **Milestones and paperwork** (`/milestones`) — the six-stage stepper with the
  day count in the current stage, the gate blockers, the history, the document
  checklist matrix with per-type upload, and the demurrage card.

`/simulator` runs the same engine through `POST /api/simulator/landed-cost/` and
converts a saved quote into a live shipment (importer name required), landing on
the new file's workbench. `/billing` shows the plan, the cycle, the fee or its
absence, and the register with a CSV export built from the response rows.

## Deleting a source document

A clerk who files the wrong invoice needs it out of the checklist, the workbench
and the next audit. `DELETE /api/documents/<id>/` is destructive on purpose: the
row, the stored bytes and everything extracted from it (extraction runs, field
verifications, consistency verdicts) go, so nothing describes a file that no
longer exists and the next check asks for the document again.

Two things stop that from becoming a silent loss of evidence.

- **A stage lock.** The route answers `409` once the shipment has left
  `packet_received`/`verified`: a lodged entry keeps the documents it was lodged
  with, and a correction goes in as a new upload. The workbench disables the
  trash control at the same point, with `title="A lodged entry keeps its source
  documents"`, so the control is not offered where the server would refuse.
- **An append-only record.** `DocumentDeletion` keeps the identity of the removed
  file (type, filename, hash, who uploaded it, when) and who removed it, without
  holding a foreign key to a row that no longer exists. The shipment payload
  carries the twenty most recent removals as `document_deletions`, and the
  workbench audit trail renders each as a `deleted` event next to the field
  reviews and discrepancy resolutions.

The workbench re-runs the audit after a successful delete (the report must not
cite a file the clerk just removed) and then refreshes; a failed re-audit never
hides the deletion that already happened — it raises a toast that names the
`Re-audit` control instead. The confirm dialog carries the file name, says the
removal cannot be undone, and shows the server's refusal inline when it happens
(three states, no dead control).

## Deliberate scope notes

- The client switcher in the shell still scopes nothing: `/api/shipments/` has no
  `importer_client` filter yet, so no control was added that would look live and
  filter nothing.
- No customer-facing quote PDF: the simulator's waterfall is the deliverable
  until a print route is scoped.
- Intake remains PDF only until the OCR path exists.
- Money and weights travel as strings from `Decimal` on the server and are never
  re-derived in TypeScript; percentages typed in the grid are converted to
  decimal fractions only at the API boundary (`valuation-draft.ts`).
