# Inbox Ingest and Auto-Created Shipments

Phase 1 of the frontend arc: mail becomes a classified packet, and a packet becomes
either an attachment on a shipment that already exists or a draft shipment a clerk
must review. The inbox is now the post-login landing (`/` → `/inbox`); `/shipments`
remains the Control Tower.

## Models — `apps/inbox/models.py`

- `InboxMessage` — workspace FK, `source` (`imap` | `forward`), `message_id`,
  `from_email`, `subject`, `received_at`, `raw_headers`, `attachment_count`,
  `status` (`unprocessed` | `classified` | `matched` | `dismissed`),
  `matched_shipment` (FK, `SET_NULL`, so a deleted shipment never strands the mail),
  `created_at`, index `workspace,status,-received_at`. The conditional unique
  constraint `unique_inbox_message_id_per_workspace` makes Message-ID dedupe a
  database fact, not a race.
- `InboxAttachment` — file under `inbox/%Y/%m/`, `filename`, `file_size`,
  `content_type`, `file_hash` (SHA-256 of the bytes), blank-able `document_type`
  (an unclassified file is blank, never quietly a packing list), `classification_confidence`
  (`Decimal`, null when no verdict was reached), `extraction_run` FK, and a
  `confidence` property for float-facing code.
- `InboxSettings` (`apps/accounts/models.py`) — one row per workspace with `mode`,
  `forward_address`, `imap_host`/`imap_port`/`imap_username`/`imap_password`,
  `last_ingested_at`, and an `imap_configured` property.

## Classification — `apps/inbox/services/classification.py`

Keyword scoring over page text (`KEYWORDS`, `FILENAME_HINTS`) with the LLM as an
optional second opinion through the existing `LlmExtractor` contract. `CLASSIFY_PROMPT`
avoids every forbidden comparison word the extractor rejects. Confidence is stored
per attachment; `is_confident` is `>= 0.8`. Unreadable input degrades to
`unclassified` rather than raising — mail that cannot be read is still mail.

## Matching — `apps/inbox/services/matching.py`

`AUTO_CREATE_MIN_CONFIDENCE = 0.8`. Signals are pulled from the attachment's page
text and its latest `ExtractionRun` (ordered `-created_at`): B/L or AWB, container
numbers, invoice numbers, importer name, POL/POD, ATA. `suggest_shipments` scores
B/L `0.95`, container `0.90`, invoice `0.85`, importer `0.60`; a B/L token is
excluded from the container list so one identifier never counts twice.
`create_draft_shipment` opens a real `SHP-YYYY-NNNN` with `created_from_inbox=True`.

## Ingest — `apps/inbox/services/ingest.py`, `services/mailbox.py`

`store_attachment` hashes and classifies; `create_message` dedupes on Message-ID and
returns `None` for a repeat; `triage_message` is the one rule that matters:

1. A confident match attaches the documents to that shipment and sets `matched`.
2. No match, classification `>= 0.8`, and a named importer → a draft shipment,
   flagged for review (`"Unnamed importer — confirm"` when the pages name nobody).
3. Anything else waits for a clerk. The queue is the product, not an error state.

`mailbox.py` parses saved `.eml` files and polls IMAP over `IMAP4_SSL` for UNSEEN
mail, fetching with `BODY.PEEK[]` rather than `RFC822` so a crash between fetch and
store re-reads instead of leaving the packet `\Seen` and invisible to the clerk.

## Endpoints — `apps/inbox/views.py`, `urls.py`

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/inbox/` | results plus `counts{unprocessed, waiting, attachments}` |
| POST | `/api/inbox/forward/` | provider webhook, `AllowAny`, multipart |
| POST | `/api/inbox/<id>/create-shipment/` | open a shipment from the selected documents |
| POST | `/api/inbox/<id>/attach/` | file the documents on an existing shipment |
| POST | `/api/inbox/attachments/<id>/reclassify/` | clerk override, confidence set to 1.0 |
| DELETE | `/api/inbox/<id>/` | dismiss (204) |
| GET | `/api/inbox/attachments/<id>/file/` | inline PDF for the preview pane |
| GET, PATCH | `/api/accounts/inbox-settings/` | forwarding address and IMAP credentials |

The forward webhook authenticates by address, not by session: `inbox+<uuid>@…`
resolves the workspace (`_token_from_address`), files are capped at 25 MB, and a
repeated Message-ID answers 400. `PATCH` never returns the IMAP password, only
`password_set`.

`python manage.py ingest_inbox --workspace <id>` covers both sources: `--eml` for a
saved message, `--imap` to poll, `--limit`, `--dry-run`, and a refusal when a
forwarding-only workspace is asked to poll.

## The three counts

`GET /api/inbox/` returns `unprocessed` (no classification yet), `waiting`
(unprocessed plus classified-but-unfiled — the queue the rail badge shows, hidden at
zero) and `attachments` (documents inside those waiting messages, which is why the
screen's header says "N documents" beside "N messages").

## Frontend

- `src/lib/inbox-store.tsx` — one fetch of `/api/inbox/` shared by the rail badge and
  the screen, so a dismissed message cannot leave a stale count behind.
- `src/features/inbox/inbox-page.tsx` — three columns: messages with per-attachment
  type pills and confidence badges (green `> 0.8`, amber `0.5–0.8`, red `< 0.5`,
  grey `Not classified` for a null verdict), the suggested match with its basis, and
  the source PDF through the pinned `react-pdf` viewer behind `PdfViewerBoundary`.
  Primary action is "Attach to existing" when a match exists and "Create shipment
  from these N documents" when none does. Empty state: "All caught up — 0 unassigned
  documents." "Reclassify as…" appears only below 0.8 confidence.
- Settings gained an Inbox card: the forwarding address with a copy control, the last
  ingest time, and IMAP behind "Advanced: connect IMAP directly".
- Control Tower rows carry a "Review auto-created shipment" pill when
  `created_from_inbox` is true.
- The intake drawer now offers "Attach to existing shipment": the B/L or reference
  typed in the form is searched against the register (debounced, 350 ms) and the
  queued PDFs can be filed straight onto a row that already exists.

## Tests

- `apps/inbox/tests/test_classification.py` (10), `test_matching.py` (11),
  `test_api.py` (26) and `test_mailbox.py` (17) — together they cover the webhook,
  dedupe, the size cap, the queue, all three ways to empty it, reclassification, the
  file stream (including a file deleted from disk), settings, IMAP polling against a
  stand-in client (which asserts `BODY.PEEK[]`), and the command's four paths.
- `apps/inbox/tests/pdf_builder.py` builds a real single-page Helvetica PDF so the
  suite classifies actual bytes rather than a mocked string.
- Frontend: `inbox-page.test.tsx` (7), `inbox-settings-card.test.tsx` (4), plus
  additions to `app-shell.test.tsx` (rail order and inbox badge), `control-tower-page.test.tsx`
  (review pill) and `intake-sheet.test.tsx` (attach to an existing row).

## Deliberate limits

- A forwarded message with no PDF is refused rather than stored as an empty shell.
- Polling marks nothing read, so a failed ingest can be retried by the next poll.
- Draft shipments are never auto-advanced to `verified`; the flag exists to make a
  human look.

## Phase 1 enhancements — the triage workspace

The inbox page is now a three-column triage workspace and the post-login landing
(`/` → `/inbox`): server-searched, server-filtered and server-paginated message list
on the left (sender, subject, B/L, invoice, container, importer and shipment reference
are all searchable; filters are Unprocessed, Needs review, Matched and, for owners and
admins only, Dismissed), extracted values in the middle with the source document named
beside each value and a jump to its recorded page, and the react-pdf preview on the
right with page navigation, zoom, an authorised download and a copyable SHA-256.
Coordinates are never invented: where extraction recorded none, the evidence list
navigates to the recorded page and snippet instead.

- **Deferred processing.** Ingestion stores the message and bytes and returns; a Celery
  task (`apps/inbox/tasks.py`, eager-inline when Celery is disabled in tests) classifies,
  extracts, matches and triages. Per-attachment and per-message processing status is
  persisted, failures keep the message visible with a Retry action, and one bad attachment
  never discards the rest of the packet.
- **Webhook hardening.** Optional HMAC verification (`X-Inbox-Signature: sha256=<hex>`
  over the raw body when `INBOX_WEBHOOK_SECRET` is set), total-payload and per-file size
  limits, per-file scanning behind `scan_attachment` (`INBOX_ATTACHMENT_SCANNER`,
  fail-closed), unsupported or corrupt PDFs rejected per file with the valid files still
  ingested, and a duplicate forward answers `200` with the existing message instead of a
  retry storm.
- **Matching with receipts.** Candidates carry supporting and conflicting identifiers
  (a differing B/L or importer is shown, not hidden); the clerk attaches to the suggestion,
  chooses a different shipment, rejects the suggestion, or creates a draft — with the
  extracted metadata correctable before creation. Attach and create are both idempotent.
- **Reclassification with an audit trail.** “Reclassify as…” records the reviewer and the
  timestamp; a filed document's type is locked, and a second clerk override of the same
  attachment is refused rather than silently overwriting the first verdict.
- **Settings.** “Forward Documents to Your Inbox” shows the agency forwarding address,
  Copy Address and View Setup Instructions; “Connect Email Account Directly” (IMAP host,
  port, username, password, security mode SSL/STARTTLS/plain) offers Test Connection,
  Save Connection and Disconnect. The stored password is never serialised and never
  appears in an error message.
- **Intelligence Inbox command centre.** `/inbox` is titled Intelligence Inbox and
  opens with an operational overview strip (waiting, needs-review, processing-failed
  and documents-waiting counts, each filtering the queue). URL-synced sections
  (`?view=`) sit beside the triage workspace: **Shipment groups** groups waiting
  packets by suggested/matched shipment (else B/L, else importer) with the weakest
  grouping confidence and packet completeness over eight slots (B/L and AWB share
  one slot; filed shipment documents count toward it); **Needs attention** buckets
  the latest waiting packets by processing failure, unclassified/low-confidence
  documents, ambiguous matches (top two candidates within 0.10), missing
  identifiers and duplicate hashes, with Review and Retry wired to the same APIs
  as Incoming; **Activity** lists received / classified / matched / shipment-created /
  manual-correction / processing-failure events derived from persisted timestamps
  (`GET /api/inbox/activity/`). Groups come from `GET /api/inbox/groups/`; the list
  counts additionally carry `processing_pending`, `processing_failed` and
  `duplicate_attachments` (extra copies of a waiting hash). No section renders a
  control the API cannot serve.
- **Auto-created badge.** Inbox-created shipments show “Auto-created: Needs Review” in the
  Control Tower until the shipment passes the verified stage.
