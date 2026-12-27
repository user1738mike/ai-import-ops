# Frontend Architecture: React Client and JSON API

The customer-facing React UI lives in `frontend/` as a Vite application using
React 18, TypeScript (strict), Tailwind CSS, shadcn/ui primitives built on
Radix, `motion/react`, `@tanstack/react-table`, and React PDF. Signed-in routes
share one shell — a white `motion` rail on an `bg-indigo-50` canvas with a 48px
context header — documented in [[control-tower-triage-and-intake]]. The
server-rendered Django workflow is documented in [[django-control-tower]].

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
source snippets, and page numbers. The tenant-scoped PDF file route supports
the split-screen source viewer; clicking a cited page in the audit controls
jumps the viewer to that page.

The Control Tower reads one server page at a time and drives the five triage
tabs, the secondary filters, the TanStack grid, and the pagination footer from
that response; the same filters are sent to the CSV export so the file matches
the screen. The split-screen audit route uses the protected PDF stream, the
field-review APIs, and the discrepancy resolution API. Document selection,
zoom, page jump, and rotation stay local viewer controls.

## Deferred workflows

The shell links only routes that exist. Absent today:

- Landed-cost grid, HS editing, and the simulator screen: the endpoints exist
  (`GET /api/tariffs/search/`, `GET|POST /api/shipments/{id}/landed-cost/`,
  `POST /api/simulator/landed-cost/`, `POST /api/simulator/convert-to-shipment/`)
  but their screens are Block D's.
- Milestones and the demurrage card: free days are computed and shown in the
  register, but the six-stage stepper, document checklist matrix, and milestone
  endpoints are Block D's.
- Export pack dialog and billing: no endpoint exists yet, so no route or
  control is rendered for either.

## Development and checks

The application is still Vite-based; the React customer workflows are active
and verified. Migrate to Next.js only as a separate architecture task.
