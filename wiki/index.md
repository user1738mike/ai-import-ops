# Wiki Index

## Sources

(none yet)

## Entities

- [[workspaces-auth-and-tenant-models]]: JSON auth/session, workspace and importer-client CRUD, plan-pricing schema, and workspace-scoped shipment/document persistence.
- [[core-shipment-document-schemas]]: Pydantic schemas for Shipment/clearing file, commercial invoice, packing list, bill of lading / airway bill, with Decimal precision rules and source citations.
- [[cross-document-reconciliation-engine]]: deterministic compliance engine comparing invoice, packing list, and transport document; nine-document field map, kilogram-normalized weight comparison, and missing paperwork per transport mode with a bill-of-lading/airway-bill family.
- [[document-review-and-live-compliance]]: tenant-scoped field confirmation, manual correction/entry, discrepancy override, keyed cross-document discrepancy listing and resolution, append-only reviewer audit, and live compliance checklist/readiness endpoints.
- [[hs-lookup-and-landed-cost-calculator]]: vendored WCO nomenclature search, EAC CET band and excise policy, and the Decimal landed-cost chain (CIF, duty, excise, IDF with KES 5,000 floor, RDL, VAT, clearing charges) exposed through the shipment valuation and simulator endpoints.
- [[extraction-adapter]]: pypdf page-text source, page-attributed regex finders, and invoice/packing-list adapters producing Block 1 schemas with per-field citations.
- [[frontend]]: Vite React/TypeScript client on the shared indigo shell — session sign-in and registration, TanStack Control Tower over the paginated triage API, multi-document intake drawer over the nine canonical document types, and the three-tab shipment file with its pinned header and live tab badges.
- [[audit-workbench-and-clearance-control]]: Block D — the 50/50 audit workbench, HS/landed-cost grid, six-stage clearance chain with its demurrage clock, the gated export pack, the simulator, and configuration-only billing.
- [[control-tower-triage-and-intake]]: server-side triage (mandatory packet per mode, free-day countdown, unresolved findings, readiness), the `summary`/`export`/`ingest` endpoints, the paged list envelope, and the `motion` shell with its `225px`/`58px` rail, 48px header, `Ctrl K` search, and intake drawer.
- [[django-control-tower]]: current Django shipment operations shell, real-data dashboard filters/counts, CSV export, and workspace switching.
- [[inbox-ingest-and-auto-created-shipments]]: Phase 1 — in-app inbox as the landing screen: forwarding webhook and IMAP ingest, per-attachment classification with stored confidence, matching by B/L/container/invoice/importer, review-flagged auto-created shipments, and the clerk's three ways to empty the queue, now headed by an operational overview
  strip and URL-synced Shipment groups / Needs attention / Activity sections backed
  by `/api/inbox/groups/` and `/api/inbox/activity/`. Phase 1 enhancements: three-column
  triage workspace (server search/filters/pagination, extracted-vs-verified panel, PDF
  preview with page/zoom/download), deferred Celery classification/extraction/matching,
  signed and size-limited webhook with per-file scanning, candidate supporting/conflicting
  identifiers, audited reclassification, and IMAP test-connection/disconnect in Settings.
- [[reconciliation-copilot]]: Phase 3 — the copilot behind the workbench card: the pattern library (one pair of documents per importer/supplier/HS/field, smoothed confidence), append-only pattern flags, internal arithmetic and plausibility checks per extraction run, the 5-sample gate that returns null instead of guessing, `GET .../recommendation/`, `POST .../flag-pattern/`, `accept=recommended` on the resolve endpoint, and the card's recommended/why/flag states.
- [[queue-prioritisation-and-worklist]]: Phase 2 — the exception queue: one row per unresolved exception, money at risk (valuation × open conflicts + demurrage) with unpriced rows never zero, checkable recommendations gated at 0.80, paperwork kept out of the accept path, `GET /api/queue/` with server-side sort and filters, the per-item `POST /api/queue/bulk-accept/` report, and the `/queue` screen with its J/K/Enter/E/O/Esc map, three-state drawer, and bulk toolbar as the post-login landing.
- [[client-portal]]: Phase 4 — the capability-link portal: `ClientPortalLink` with rotate-in-one-transaction and revoke-without-deleting, `/portal/<uuid>` in a stripped branded layout (stage bar, grouped plain-English blockers, upload CTA into the agent's queue, read-only landed cost and audit trail, ask-a-question), a payload assembled from a whitelist so no reviewer identity, override reason or rate can leak, `410` for withdrawn links, and the agent's Share/Copy/Revoke header controls with a polling unread badge that toasts only when activity increases.
- [[shell-profile-menu]]: the rail's one profile menu — Kokonut UI `profile-dropdown` adapted in place: real session/workspace/KRA-PIN data, Control Tower / Importer Clients / Agency Settings routes pushed through React Router (plus `⌘,`), the client-scope dialog and `+ New Importer Client`, hold-to-sign-out, a `size-10` avatar trigger for the 58px rail that still opens the 288px panel, and presence/theme as `localStorage` device preferences driving a `.dark` remap of the stone palette.
- [[kra-preflight]]: Phase 5 — the KRA submission simulator: eight deterministic checks (ten-digit HS code in the CET, English description against its tariff line, IDF number shape, ISO 6346 container check digits, B/L number shape and carrier, FOB + freight + insurance against the declared customs value, a warning-not-block unit-value band built from real history, and an active KRA PIN that names the consignee), `PreflightRun` as the append-only verdict, `POST .../preflight/` + `GET .../latest/` + `GET .../export/preflight-report/`, the fourth export gate with `preflight:<check>` blockers, and the header button/pill, the report dialog with page-jumping rows, and the gated export dialog.
- [[supplier-layout-library]]: Phase 6 — the extraction pipeline checks for a structurally matching learned layout (heading/letterhead fingerprint, Jaccard ≥ 0.85, earned at five samples) before the generic LLM prompt and steers the prompt with the supplier's known headings on a match; the match is stamped on the extraction run, `/settings/layouts` manages learned layouts (confidence, samples, last seen, re-learn, delete), and Verify badges the match or offers to mark a new supplier layout.

## Concepts

- [[canonical-document-taxonomy]]: the nine canonical document types, their labels and legacy aliases, the transport-document family, and the drift guards that keep model, API, schema, and rules aligned.
- [[decimal-precision-and-tolerances]]: Decimal-only money/weight/quantity handling, the reconciliation tolerance constants, and cross-document kilogram normalization (LB/MT/G factors).
- [[acd-cross-document-match]]: the ACD-mandated cross-document agreements and how each is checked, including unit-aware weight reconciliation.
- [[landed-cost-composition]]: levy chain, CIF derivation by Incoterm, and the structural no-estimates rules for duty bands, excise, FX provenance, and clearing charges.
- [[deterministic-extraction-with-citations]]: how parsed documents become validated schema instances with page-level provenance.
- [[compliance-audit-trail]]: the CheckResult record — rule version, timestamp, input hashes/IDs, field values, pass flag, failures — and why it makes decisions disputable.
- [[discrepancy-resolution-and-readiness]]: stable finding keys, resolvable-versus-repairable findings, who is allowed to decide (checkable facts, the 0.75 equivocal band, the copilot's evidence and its 5-sample gate, and repairs that are never offered as decisions), and how an audited resolution unblocks lodgement without rewriting the check result.
- [[blank-page-prevention]]: why React leaves an empty document (an uncaught render throw unmounts the root) and the layers that now stop it — the static boot panel in `index.html`, `TerminalBoundary` above `<App />`, the per-screen `RouteBoundary`, the pane-level `PdfViewerBoundary`, the stale-bundle detector that reloads once instead of looping, and the `Promise.withResolvers` polyfill pdf.js needs on pre-2024 browsers.

## Operations

- `DELETE /api/documents/{id}/`: owner/workspace-admin document deletion; removes the stored file and row, cascades extraction data, preserves dependent check runs as `stale`, retains the deletion audit identity, and returns `204`/`403`/`404`/`409` as applicable.
- `POST /api/dev/seed-acd/`: DEBUG-only ACD fixture seeding with `{mode: "good"|"mismatch"}` or `{delete: true}`; returns `404` outside debug.
- `cleanup_orphan_media`: management command that deletes files under `media/documents/` with no Document row; supports `--dry-run`.
- `seed_acd_test_shipment`: management command for `TEST-ACD-GOOD` / `TEST-ACD-MISMATCH` (`--mismatch`, `--user=<email>`, `--delete`), using the checked-in ACD fixture packs through the normal upload/extraction/check pipeline.

## Answers

(none yet)
