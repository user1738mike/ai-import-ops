# Frontend Architecture: React Client and JSON API

The customer-facing React UI lives in `frontend/` as a Vite application using
React 18, TypeScript (strict), Tailwind CSS, shadcn/ui primitives built on
Radix, `motion/react`, `@tanstack/react-table`, and React PDF. Signed-in routes
share one shell — a white `motion` rail on an `bg-indigo-50` canvas with a 48px
context header — documented in [[control-tower-triage-and-intake]]. The
shipment file, its three tabs, the simulator, and billing are documented in
[[audit-workbench-and-clearance-control]]; the exception queue that a clerk lands on,
with its bulk accept and its drawer, is documented in
[[queue-prioritisation-and-worklist]]; the server-rendered Django workflow is
documented in [[django-control-tower]].

The old METIS artwork is retired from the React shell; the rail carries a plain
`AI` mark so the workspace label, active pill, and exception badge do the
identification. `static/img/metis-logo.png` and `frontend/public/metis-logo.png`
remain for the Django templates only.

## API wiring

| UI operation | Endpoint | Bound fields |
| --- | --- | --- |
| Control Tower page (rows, counts, filters, pagination) | `GET /api/shipments/` | `status`, `search`, `transport_mode`, `port_of_discharge`, `clearance_stage`, `page`, `page_size`; envelope `{summary, pagination, filters, results}` |
| Sidebar badge and tab counts | `GET /api/shipments/summary/` | `counts.all_active`, `missing_paperwork`, `data_mismatches`, `demurrage_risk`, `ready_to_lodge` |
| Export the filtered register | `GET /api/shipments/export/` | Same filters as the list; CSV download |
| Create a packet from queued files | `POST /api/shipments/ingest/` | Multipart metadata plus parallel `document_types` / `files`; returns the shipment, the triage fields, and the audit run |
| Upload one more PDF to a shipment | `POST /api/shipments/{id}/documents/` | Multipart `file`, `document_type` (one of the nine canonical types) |
| Session check and sign-in | `GET /api/accounts/auth/session/`, `GET /api/accounts/auth/csrf/`, `POST /api/accounts/auth/login/` | Django session cookie with CSRF header; login accepts username or email |
| Switch organization | `POST /api/accounts/workspaces/{id}/activate/` | Workspace membership and session selection |
| Filter clients | `GET /api/accounts/importer-clients/` | Active-workspace client records |
| Run / refresh compliance | `POST /api/compliance/shipments/{id}/` | Persisted deterministic ruleset result |
| Read the checklist and findings | `GET /api/compliance/shipments/{id}/` | Checklist, discrepancies, unresolved count, readiness |
| Resolve a cross-document finding | `POST /api/shipments/{id}/discrepancies/{finding_key}/resolve/` | `resolution_action`, `reason`; appends a `DiscrepancyResolution` |
| Review extracted fields | `POST /api/documents/{id}/fields/{field}/{confirm,correct,override}/` | Append-only reviewer event; each update refreshes the persisted compliance result |
| Open source PDF | `GET /api/documents/{id}/file/` | Authenticated, tenant-scoped PDF stream |
| Milestone chain | `GET|POST /api/shipments/{id}/stage/` | Six stages with actors, `next_stage`, blockers; `POST` answers `409` with the blocker list while the packet is unclean |
| Demurrage clock | `GET|PATCH /api/shipments/{id}/demurrage-settings/` | `ata_date`, `free_days_allowed`, nullable `daily_demurrage_rate`; money only when a rate exists |
| Export pack | `GET /api/shipments/{id}/export-pack/` plus `export/{csv,audit-report,cost-summary}/` | Gates (including the KRA pre-flight, see [[kra-preflight]]), blockers, per-file availability; downloads refuse with `409` until every gate passes |
| Landed cost | `GET|POST /api/shipments/{id}/landed-cost/`, `GET /api/tariffs/search/` | Saved valuation, invoice and KES columns, HS6 search with configured rates |
| Simulator | `POST /api/simulator/landed-cost/`, `POST /api/simulator/convert-to-shipment/` | Quote on the same engine, then a live shipment |
| Billing | `GET /api/billing/usage/` | Plan, cycle, fee or its absence, per-shipment register |
| Session bundle | `GET /api/accounts/auth/me/` | Session, profile, plan, usage counts |

The intake drawer queues several PDFs at once and asks for one canonical
document type per file, defaulted from the filename and always editable. All
nine types from [[canonical-document-taxonomy]] are offered
(`commercial_invoice`, `packing_list`, `bill_of_lading`, `airway_bill`,
`export_declaration`, `certificate_of_origin`, `insurance_certificate`,
`idf_permit`, `freight_invoice`). Requirements are never computed client-side:
which documents a packet still needs arrives in `audit_status.missing_document_types`,
resolved to `bill_of_lading` for sea and `airway_bill` for air (see
[[acd-cross-document-match]]). Intake is PDF only until the OCR path lands.

The register renders what the server computed: reference, creation timestamp,
importer, clearance stage, B/L or AWB, mode, port of discharge, free-day
countdown, audit badges (missing, mismatch, unreadable, clean), and the
lodgement state. Numbers — references, B/L numbers, free-day counts, countdown
days, page counts, timestamps — render in JetBrains Mono with `tabular-nums`.
A packet with no check shows `Not audited`, never a zero.

## States and validation

- Loading renders an inline spinner with explicit copy plus the real header,
  filters, and footer, so the layout never jumps between states.
- An empty register offers the real intake drawer, or a filter reset when a
  filter is what emptied it.
- API errors render the exact DRF message (`detail` or the field key) beside a
  working retry.
- The intake drawer reports API field errors verbatim and retries the same
  queue without re-picking files.

The upload response's extraction snapshot carries field values, confidence,
source snippets, and page numbers. The tenant-scoped PDF file route backs the
50/50 audit workbench: the left half pages, zooms, and rotates the source, and a
field's `p.3 · 96%` citation re-opens the document at that page with a pinned-page
pill above the canvas.

The Control Tower reads one server page at a time and drives the five triage
tabs, the secondary filters, the TanStack grid, and the pagination footer from
that response; the same filters are sent to the CSV export so the file matches
the screen.

`/shipments/:id` is one file with three tabs and a pinned header shown on every
tab: reference with a copy control, importer, B/L or AWB, Incoterm, mode and
port, the readiness pill, the KRA pre-flight pill and run button, re-audit, add
document, and export entry pack. Tab
badges carry live counts (open findings and unconfirmed fields, valuation
state, filed documents). The rail links Inbox, Exception Queue, Control
Tower, Simulator and Billing, and its header holds the one profile menu —
identity, agency, KRA PIN, routes, client scope and hold-to-sign-out (see
[[shell-profile-menu]]);
its red badge counts unresolved mismatches plus missing paperwork, because
demurrage risk is money rather than a document exception and has its own
Control Tower stat card. A `401` from any API call redirects to `/login?next=`
instead of rendering a blank panel.

## Deferred workflows

The shell links only routes that exist. Absent today:

- The client switcher: `/api/shipments/` still has no `importer_client` filter,
  so no control is rendered that would look live and scope nothing.
- A customer-facing quote PDF: the simulator's waterfall is the deliverable
  until that print route is scoped.
- OCR intake: the intake drawer and per-type upload accept PDFs with a text
  layer only; a scanned page is reported as unextractable and gets manual field
  entry instead.

## Development and checks

The application is still Vite-based; the React customer workflows are active
and verified. Migrate to Next.js only as a separate architecture task.
