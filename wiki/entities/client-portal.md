# Client portal

## What it is

A capability link, not an account: `/portal/<uuid>` shows one shipment's
client-safe summary to whoever holds the URL, and nothing else. It exists so an
importer can answer "what is holding my goods up" and send the missing document
without being given a login, a workspace, or a view of the agency's internals.

## The token is the whole authorisation

`POST /api/shipments/<id>/client-link/` creates a link and returns its token;
calling it again *rotates* — the previous link is revoked in the same
transaction, so handing out a second URL can never leave the first one alive.
`DELETE` on the same path revokes. Both are workspace-scoped through
`shipments_for_request`, so a rival agency gets 404, not a hint.

Revoked rows are kept (`revoked_at`, never deleted): who asked what through them
is part of the shipment's history. A shipment has at most one active link, which
is what lets the header honestly offer exactly one of *Share client link* or
*Copy link / Revoke*.

`last_viewed_at` is stamped on read but throttled to once a minute — the portal
polls, and without the throttle "last viewed" would only ever say "just now".

## The payload is built from a whitelist, not trimmed by a blacklist

`apps/portal/services.py` assembles the page from client-safe pieces instead of
serialising the agent's objects and removing fields. Nothing internal can leak by
being forgotten in an `exclude`, because it is never selected:

| Shown | Deliberately absent |
|---|---|
| stage, its six steps and reached dates | reviewer identities, `resolved_by*`, any email |
| blockers as one plain-English sentence each | override reasons and resolution payloads |
| received and missing documents (labels only) | file paths, `file_hash`, uploader |
| landed cost figures and clearing charges | exchange rate, its source, per-line duty rates, engine flags |
| stage timeline as sentences | the clerk's free-text `note` and the actor |
| questions the importer asked | check-run internals, rules version, workspace records |

Blockers are grouped: several rules can flag the same field, so all unresolved
disagreements become **one** sentence naming each field once — a client should
not read fourteen near-identical lines. Missing documents and unreadable scans
stay one sentence each, because each is separately actionable.

`410 Gone` for a revoked token, `404` for one that never existed: the page
distinguishes "withdrawn, ask your agent" from "check the address", and only the
transient failure offers a retry.

## Writes are narrow and recorded

- `POST /api/portal/<token>/upload/` — PDF only, ≤20 MB, canonical document type,
  saved through the same `save_uploaded_document` the terminal uses, with
  `uploaded_by=None` because inventing an account for someone who cannot log in
  would poison the audit trail. The document lands on the shipment immediately,
  so the agent's queue and the next audit both see it.
- `POST /api/portal/<token>/question/` — stored as `PortalQuestion` with an
  optional signature and shown back to the importer as "awaiting reply".
- A revoked link answers `410` to both.

## The agent's side

- Shipment header: *Share client link* when nothing is shared, *Copy link* and
  *Revoke* when something is. Copy tells the truth when the clipboard is refused
  by printing the URL instead of pretending it worked; revoke asks first.
- `AgentNotification` is written for each upload and question, scoped to the
  owning workspace (the clerk on shift answers, not one person). The terminal
  header polls `/api/notifications/` every 20 seconds, badges the unread count,
  and toasts **only on an increase** — a reload must not replay old news. Opening
  the list offers *Mark all read*; each row links to the shipment workbench.

## Tests

`apps/portal/tests/test_client_portal.py` (26): sharing, rotation retiring the
old URL, revocation keeping the record, 404 for rivals, the payload's exact key
set plus a scan for internal markers, grouped disagreement sentences, the
last-viewed throttle, landed-cost figures matching the stored totals, the
anonymous trail, `410`/`404` handling, portal upload appearing in the agent's
payload, upload/question raising the badge, workspace-scoped notifications, and
a portal that renders before any audit exists.

Frontend: `portal-page.test.tsx` (10, including "no sidebar, no header, no
control-tower nav"), `client-link-controls.test.tsx` (8), and
`portal-notifications.test.tsx` (5, including "toasts on increase, not on first
load").
