# Workspaces, Auth, and Tenant Models (Block 1)

## Persistent entities

- `Workspace` represents an importer organization or broker tenant. It has a
  name, creator, active/archive state, and nullable JSON `plan_config`.
- `WorkspaceMembership` associates a user with a workspace as `owner`, `admin`,
  or `member`; a user can have at most one membership per workspace.
- `ImporterClient` belongs to one workspace and stores client contact and
  tax-registration data. A client name is unique within its workspace.
- `UserProfile.default_workspace` records a user's preferred workspace.
- `Shipment` has nullable `workspace` and `importer_client` relations for
  legacy compatibility, plus B/L or AWB number, transport mode, Incoterm,
  POL/POD, ATA date, clearance stage, free days, and optional daily demurrage
  rate. Currency/demurrage charges are not inferred.
- `Document` supports the required paperwork types. `DocumentFieldVerification`
  stores append-only reviewer events with extracted/verified values, status,
  user, timestamp, page/snippet, optional bounding box/confidence, and
  mandatory override reason when applicable.

Plan pricing is unconfigured by default (`plan_config: null`). Supported
monthly and per-shipment amounts are Pydantic `Decimal` values and remain
nullable; setting an amount requires an explicit ISO currency. The schema
rejects unknown fields, so FX or other pricing inputs cannot be smuggled into
this configuration.

## JSON authentication and workspace API

All routes are under `/api/accounts/`:

| Method / route | Behavior |
| --- | --- |
| `GET auth/csrf/` | Sets the CSRF cookie for session-authenticated clients. |
| `POST auth/register/` | Creates a user/profile and initial workspace, assigns the user as owner, and starts a session. |
| `POST auth/login/` | Authenticates credentials, selects the user's default/first accessible workspace, and returns session data. |
| `GET auth/session/` | Returns authentication state, user identity, active workspace, and accessible workspaces. |
| `POST auth/logout/` | Ends the authenticated session. |
| `GET/POST workspaces/` | Lists member workspaces or creates one with the creator as owner. |
| `GET/PUT/PATCH/DELETE workspaces/{id}/` | Reads or updates an accessible workspace; only owners/admins update it; delete archives it. |
| `POST workspaces/{id}/activate/` | Selects an accessible workspace for the session and profile preference. |
| `GET/POST importer-clients/` | Lists/creates clients only in the active workspace. |
| `GET/PUT/PATCH/DELETE importer-clients/{id}/` | Retrieves, updates, or soft-deactivates an active-workspace client. |

The active workspace is resolved from the session selection and then the
profile preference. Membership is checked for either value. Workspace
shipment queries include all records for that active tenant and only
creator-owned, workspace-null legacy records; records in another tenant are
not visible. Document uploads and check runs use the same shipment access
scope. Tenantless legacy users retain access to their own legacy files.

## Shipment and document API shape

Existing shipment create/list/retrieve responses now include the Block 1
shipment fields. The `workspace` and `clearance_stage` response fields are
read-only; a new shipment inherits the active workspace. An importer-client
reference is accepted only from the active workspace.

The existing extraction pipeline still accepts only its four implemented
document types (commercial invoice, export declaration, draft B/L, and freight
invoice). The document model additionally recognizes packing list, bill of
lading, airway bill, certificate of origin, insurance certificate, and
IDF/permit so Block 4 can add those upload/extraction paths without changing
the data model again.

Field-verification history is exposed on document responses. Authenticated
workspace members can append confirmation, correction, and discrepancy
override events through the document review endpoints. Every mutation records
the acting user and timestamp, requires a reason for value changes, and
immediately refreshes the shipment's compliance snapshot; see
[[document-review-and-live-compliance]].

## Verification

Focused tests cover registration/login/logout, workspace and client CRUD,
active-workspace isolation, route-specific free-day defaults, explicit
demurrage values, document-field provenance and review audit, and nullable
pricing configuration. Database migrations are generated in each owning app.
