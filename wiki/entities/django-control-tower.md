# Django Control Tower

The current Django pages provide an authenticated shipment workflow using
server-rendered templates and the persisted shipment, document, extraction, and
check-run records. The UI uses a deep-navy navigation rail, compact white
header, cool-gray workspace canvas, and responsive shipment table.

## Routes and templates

| Route | View / template | Behavior |
| --- | --- | --- |
| `/shipments/` | `ShipmentListView` / `shipments/list.html` | Workspace-scoped Control Tower, triage counts, search, date/mode/stage filters, pagination, and loading-free server response. |
| `/shipments/export.csv` | `ShipmentExportView` | CSV of the same filtered, tenant-scoped rows; spreadsheet formula-leading cells are escaped. |
| `/shipments/<id>/` | `ShipmentDetailView` / `shipments/detail.html` | Existing shipment evidence and latest compliance-check detail. |
| `/onboarding/` | `OnboardingStartView` / `shipments/onboarding_start.html` | Creates a shipment packet for the active workspace and signed-in user. |
| `/onboarding/<id>/upload/` | `OnboardingUploadView` / `shipments/onboarding_upload.html` | Uploads the four supported PDFs and shows extraction status. |
| `/onboarding/<id>/check/` | `OnboardingCheckView` | Runs the existing deterministic check and returns to evidence. |
| `/accounts/workspace/switch/` | `WorkspaceSwitchView` | POST-only switch to a workspace where the signed-in user has membership. |

`base.html` provides the shared authenticated shell, METIS logo, workspace
selector, global search, date-period selector on the Control Tower, review-queue
link, shipment-upload action, messages, and sign-out form. Anonymous login and
registration pages use a compact public header.

## Dashboard data rules

- Shipments are queried through `shipments_for_request`; delivered (`gate_out`)
  shipments are excluded from the active register and its four summary cards.
- Missing paperwork is computed from the four supported onboarding document
  types and any missing document types recorded in the latest check result.
- Mismatch counts use only latest-check failures whose code is `mismatch`.
- Readiness requires a persisted passing check and no missing paperwork,
  mismatches, or unextractable documents.
- The header review-queue count is the number of active shipments with missing
  paperwork, mismatches, unextractable documents, or a failed latest check.
- Free-day dates use only persisted ATA and `free_days_allowed`. The risk card
  includes shipments with two or fewer calendar days remaining and overdue
  shipments. Monetary demurrage is not estimated.
- Search covers shipment reference, B/L or AWB, route ports, importer/client
  names, and extracted invoice/container numbers. Date filtering uses shipment
  creation date; mode, clearance stage, and triage filters are independent.
- Pagination is server-side with 5, 10, 25, or 50 rows per page. CSV export applies
  the same search and filters and never includes another tenant's shipments.
- No simulator, billing, tariff editor, or unsupported workflow links are
  presented in this Django shell.

## Validation

`apps/shipments/tests/test_dashboard_ui.py` covers tenant scoping, workspace
switching, dashboard counts, ATA/free-day calculations, extracted-field search,
filters, pagination, CSV export, empty state, and readiness criteria.
