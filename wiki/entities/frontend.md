# Frontend Architecture: React Client and JSON API

The customer-facing React UI currently lives in `frontend/` as a Vite
application using React, TypeScript, Tailwind CSS, shadcn-style components,
and React PDF. It has an authenticated Control Tower and split-screen
document audit. The existing Django server-rendered shipment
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
| Upload a PDF to a shipment | `POST /api/shipments/{id}/documents/` | Multipart `file`, `document_type` |
| Session check and sign-in | `GET /api/accounts/auth/session/`, `GET /api/accounts/auth/csrf/`, `POST /api/accounts/auth/login/` | Django session cookie with CSRF header; login accepts username or email |
| Switch organization | `POST /api/accounts/workspaces/{id}/activate/` | Workspace membership and session selection |
| Filter clients | `GET /api/accounts/importer-clients/` | Active-workspace client records |
| Run / refresh compliance | `POST /api/compliance/shipments/{id}/` | Persisted deterministic ruleset result |
| Review extracted fields | `POST /api/documents/{id}/fields/{field}/{confirm,correct,override}/` | Append-only reviewer event; each update refreshes the persisted compliance result |
| Open source PDF | `GET /api/documents/{id}/file/` | Authenticated, tenant-scoped PDF stream |

The upload endpoint accepts one PDF per request and currently permits
`commercial_invoice`, `export_declaration`, `draft_bl`, and `freight_invoice`.
It does not accept ZIP files or the separate `packing_list` / `bill_of_lading`
schema types. If shipment creation succeeds but upload fails, the drawer keeps
the created shipment ID so retrying does not create a duplicate shipment.

The register renders persisted shipment reference, ID, importer, document
count/types, creation date, and latest check. Its flag count is the number of
persisted `latest_check.result.failures`; a missing check is displayed as
`Not checked`, not as zero flags. It does not infer clearance stages, ETA, or
customs statuses.

## States and validation

- Loading uses explicit operational status text and a spinner in the Control
  Tower.
- An empty API response offers the real create-and-upload flow.
- API errors are shown with a retry action.
- The upload form displays API validation errors and preserves a shipment
  created before a failed upload.

The upload response's extraction snapshot carries field values, confidence,
source snippets, and page numbers. The tenant-scoped PDF file route supports
the split-screen source viewer; clicking a cited page in the audit controls
jumps the viewer to that page.

The current Control Tower uses the authenticated shipment API for live
exception counts, client, transport-mode, discharge-port, clearance-stage,
search, client-side pagination, CSV export, and packet creation/upload. Its
five triage filters and sidebar counts are computed from authenticated
shipment records. The warm stone/indigo shell has a persisted 225px/48px
sidebar, Operational and Workspace groups, a live Control Tower exception
badge, workspace identity, and packet upload action. The mobile sidebar opens
as a dismissible off-canvas panel. B/L and AWB values can be copied from the
table, and verified rows expose the authenticated source-file route.
The split-screen audit route uses the protected PDF stream and field-review
APIs. Clicking a source value jumps to its extracted page; the review panel
offers source-value acceptance and reasoned overrides, persisted through the
existing document field-review API. Document selection, zoom, page jump,
rotation, source-page filters, keyboard field navigation, raw-file opening,
and citation focus are local viewer controls; review decisions and the
immutable field-review history are persisted by Django.

## Current visual pass

- Sign-in uses a centered 400px stone/indigo card with the existing real
  register and login actions.
- Control Tower uses five live triage cards, compact table rows, status pills,
  real pagination, the existing client selector, CSV export, and packet drawer.
- Sidebar collapse is persisted in local storage. Desktop icon buttons expose
  tooltips; mobile navigation opens as a dismissible off-canvas panel.
- Triage cards pair live monospaced counts with semantic status pills. The
  shipment table includes exception breakdown, copyable B/L/AWB identifiers,
  context-aware file actions, and free-day status pills.
- Each discrepancy accept action records an audit reason and refreshes the
  deterministic compliance result.
- No simulator, landed-cost, milestones, export-pack, or billing controls are
  shown because the required APIs and persisted workflows are not implemented.
  The small HS lookup is not a complete approved tariff dataset and is not
  exposed as a tariff search interface.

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
