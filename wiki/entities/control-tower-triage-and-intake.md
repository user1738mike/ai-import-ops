# Control Tower Triaging, Summary Counts, and Packet Intake

The landing surface of the platform answers one question per row: what stops
this packet from being lodged? Nothing on that screen is computed in the
browser. `apps/shipments/services/triage.py` derives a `ShipmentTriage` from a
shipment's already-prefetched relations, and the same triage drives the list
rows, the five bucket counts, the CSV export, and the sidebar badge.

## Triage primitives

| Concept | Rule |
| --- | --- |
| Free storage days | Explicit `Shipment.free_days_allowed`, else the lane default: 4 days for sea at `KEMBA`, 2 days for air at `KENBO`. An unrecognised lane has no assumed allowance. |
| Free-day clock | `free_days_remaining = ATA + allowed − today`. `remaining == 0` is the last free day; `remaining < 0` is overdue by `−remaining` days. |
| Free-day status | `awaiting_ata` (no ATA or no allowance), `overdue` (`remaining < 0`), `tight` (`remaining <= 3`), `healthy`. |
| Demurrage risk | `remaining <= 2`. Exposure is a countdown, not a fee: no monetary demurrage is shown without `daily_demurrage_rate`. |
| Missing paperwork | The mode's mandatory packet from `apps/compliance/rules/acd_v1.py` — commercial invoice, packing list, and one transport document — resolved through `apps/documents/taxonomy.resolve_required_documents` so a sea packet is never asked for an airway bill. Road and rail accept either transport document. Certificates of origin and insurance are never "missing". |
| Data mismatch | Unresolved findings on the latest check whose code is `mismatch`; a recorded `DiscrepancyResolution` removes it from the bucket without rewriting the check. |
| Ready to lodge | A check exists, no mandatory document is missing, no document is unextractable, and no finding is unresolved. |

`summarise()` turns a triage list into the five counts the UI labels
**All active**, **Missing paperwork**, **Data mismatches**, **Demurrage
risk**, and **Ready to lodge**. The buckets overlap by design: one packet can
be both missing paperwork and overdue at the port.

## Endpoints

| Endpoint | Purpose | Notes |
| --- | --- | --- |
| `GET /api/shipments/` | Control Tower page | Params `status`, `search`, `transport_mode`, `port_of_discharge`, `clearance_stage`, `page`, `page_size` (10/25/50). Returns `{summary, pagination, filters, results}`. |
| `GET /api/shipments/summary/` | Sidebar badge and tab counts | `{counts, filters, generated_at}`; honours the secondary filters so a filtered register and its counts always agree. |
| `GET /api/shipments/export/` | CSV of the filtered register | Same filter params as the list, no pagination; one row per shipment with audit and free-day columns. |
| `POST /api/shipments/ingest/` | Multi-document intake | Multipart: shipment metadata plus parallel `document_types` / `files` lists. Creates the shipment, files every document under its canonical type, and runs the audit in one transaction. |

Pagination is server-side because triage cannot be expressed as a cheap SQL
predicate: the list serializer now carries `audit_status` and `free_days`, and
the view attaches the triage it already computed so a row is triaged once per
request. Invalid `status`, `transport_mode`, `clearance_stage`, `page`, or
`page_size` values are rejected with a field-specific `400` rather than being
silently ignored.

Intake is PDF-only on purpose. The extraction pipeline reads PDF text; image
scans need the OCR path that Block E owns, so the serializer returns a 400
naming that gap instead of accepting a file it cannot audit. A duplicate
canonical document type in one packet is refused, as is a packet whose files
and types do not line up one-to-one.

## Signed-in shell

`frontend/src/components/layout/` holds the frame every signed-in route shares:

- `sidebar.tsx` — the `motion` rail: `225px` expanded, `58px` collapsed, white
  on `bg-indigo-50`, active item as an `bg-indigo-100 text-indigo-800` pill,
  exception badge only when the count is greater than zero (it sums missing
  paperwork and data mismatches; demurrage risk is its own Control Tower card),
  the Simulator and Billing links, and the collapse
  toggle with a 180° chevron at the foot. Collapsed width persists in
  `localStorage` under `ai-import-ops.sidebar.collapsed`.
- `context-header.tsx` — the 48px strip: route breadcrumb, the omni-search
  trigger, and `+ New Shipment Packet`.
- `omni-search.tsx` — `Ctrl K`, debounced 250ms, one request per settled term,
  searching every register field including extracted document values.
- `app-shell.tsx` — account dialog (workspace switch, sign out), help dialog,
  and the intake drawer, mounted once so every screen can reach it through
  `useShellActions()`.

The Control Tower grid is `@tanstack/react-table` over the server page: sorting
is client-side within the page, pagination and filtering are server-side, and
the footer reports `showing_from–showing_to of count`. Loading shows an inline
spinner with explicit copy, the empty state offers both the real intake drawer
and a filter reset, and API errors render the DRF message with a working retry.

Two deliberate deviations from `.kiro/steering/frontend-design.md` are recorded
in `wiki/log.md`: the block uses inline `Loader2` copy instead of skeleton
blocks (an explicit instruction for this build), and the intake drawer accepts
PDF only.
