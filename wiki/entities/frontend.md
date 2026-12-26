# Frontend Architecture: React Client and JSON API

The customer-facing React UI currently lives in `frontend/` as a Vite
application using React, TypeScript, Tailwind CSS, shadcn-style components,
TanStack Query, and React PDF. It has an authenticated Control Tower and
split-screen document audit. The existing Django server-rendered shipment
workflow is documented in [[django-control-tower]]. A Next.js migration remains
a future architecture step.

The METIS logo is used in the shared Django shell and the current React shipment
header. The source asset is available at `static/img/metis-logo.png` for Django
and `frontend/public/metis-logo.png` for the React/Next.js app.

## API wiring

| UI operation | Endpoint | Bound fields |
| --- | --- | --- |
| Load and refresh shipment register | `GET /api/shipments/` | `ShipmentSerializer`: `id`, `reference`, `importer_name`, `created_at`, `documents`, `latest_check` |
| Create a shipment packet | `POST /api/shipments/` | `Shipment.reference`, `Shipment.importer_name` |
| Upload a PDF to a shipment | `POST /api/shipments/{id}/documents/` | Multipart `file`, `document_type` (one of the nine canonical types) |
| Session check and sign-in | `GET /api/accounts/auth/session/`, `GET /api/accounts/auth/csrf/`, `POST /api/accounts/auth/login/` | Django session cookie with CSRF header; login accepts username or email |
| Switch organization | `POST /api/accounts/workspaces/{id}/activate/` | Workspace membership and session selection |
| Filter clients | `GET /api/accounts/importer-clients/` | Active-workspace client records |
| Run / refresh compliance | `POST /api/compliance/shipments/{id}/` | Persisted deterministic ruleset result |
| Review extracted fields | `POST /api/documents/{id}/fields/{field}/{confirm,correct,override}/` | Append-only reviewer event; each update refreshes the persisted compliance result |
| Open source PDF | `GET /api/documents/{id}/file/` | Authenticated, tenant-scoped PDF stream |

The upload endpoint accepts one PDF per request and permits all nine
canonical document types from [[canonical-document-taxonomy]]
(`commercial_invoice`, `packing_list`, `bill_of_lading`, `airway_bill`,
`export_declaration`, `certificate_of_origin`, `insurance_certificate`,
`idf_permit`, `freight_invoice`), which is also the order shown in the packet
drawer's selector. It does not accept ZIP files. The drawer offers all nine
types without computing requirements client-side: which documents a shipment
still needs comes from the server checklist, which resolves the transport slot
to `bill_of_lading` for sea and `airway_bill` for air (see
[[acd-cross-document-match]]). If shipment creation succeeds but upload fails,
the drawer keeps the created shipment ID so retrying does not create a
duplicate shipment.

The register renders persisted shipment reference, ID, importer, document
count/types, creation date, and latest check. Its flag count is the number of
persisted `latest_check.result.failures`; a missing check is displayed as
`Not checked`, not as zero flags. It does not infer clearance stages, ETA, or
customs statuses.

## States and validation

- Loading uses a fixed-column table skeleton.
- An empty API response offers the real create-and-upload flow.
- API errors are shown with a retry action.
- The upload form displays API validation errors and preserves a shipment
  created before a failed upload.

The upload response's extraction snapshot carries field values, confidence,
source snippets, and page numbers. The tenant-scoped PDF file route supports
the split-screen source viewer; clicking a cited page in the audit controls
jumps the viewer to that page.

The current Control Tower uses the authenticated shipment API for live
exception counts, client filters, search, client-side pagination, CSV export,
and packet creation/upload. The split-screen audit route uses the protected
PDF stream and the field-review APIs. Document selection, zoom, page jump, and
rotation are local viewer controls; review decisions are persisted by Django.

## Deferred workflows

The following UI is intentionally absent until it has real backend support:

- Landed-cost and HS-code editing: calculator and lookup are Python functions
  without HTTP endpoints or persisted line-item edits.
- Milestones and demurrage: milestone validation exists in a Pydantic schema,
  but shipment records have no persisted event/arrival fields or API.
- Billing: no subscription, usage-ledger models, or API routes exist.

The current shell leaves these routes out until their backend workflows are
implemented. The tariff dataset, CBK exchange-rate inputs, milestone updates,
export-entry pack formats, and billing ledger are not invented in the UI.

## Development and checks

The application is still Vite-based; the React customer workflows are active
and verified. Migrate to Next.js only as a separate architecture task.
