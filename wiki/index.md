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
- [[inbox-ingest-and-auto-created-shipments]]: Phase 1 — in-app inbox as the landing screen: forwarding webhook and IMAP ingest, per-attachment classification with stored confidence, matching by B/L/container/invoice/importer, review-flagged auto-created shipments, and the clerk's three ways to empty the queue.
- [[reconciliation-copilot]]: Phase 3 — the copilot behind the workbench card: the pattern library (one pair of documents per importer/supplier/HS/field, smoothed confidence), append-only pattern flags, internal arithmetic and plausibility checks per extraction run, the 5-sample gate that returns null instead of guessing, `GET .../recommendation/`, `POST .../flag-pattern/`, `accept=recommended` on the resolve endpoint, and the card's recommended/why/flag states.
- [[queue-prioritisation-and-worklist]]: Phase 2 — the exception queue: one row per unresolved exception, money at risk (valuation × open conflicts + demurrage) with unpriced rows never zero, checkable recommendations gated at 0.80, paperwork kept out of the accept path, `GET /api/queue/` with server-side sort and filters, the per-item `POST /api/queue/bulk-accept/` report, and the `/queue` screen with its J/K/Enter/E/O/Esc map, three-state drawer, and bulk toolbar as the post-login landing.

## Concepts

- [[canonical-document-taxonomy]]: the nine canonical document types, their labels and legacy aliases, the transport-document family, and the drift guards that keep model, API, schema, and rules aligned.
- [[decimal-precision-and-tolerances]]: Decimal-only money/weight/quantity handling, the reconciliation tolerance constants, and cross-document kilogram normalization (LB/MT/G factors).
- [[acd-cross-document-match]]: the ACD-mandated cross-document agreements and how each is checked, including unit-aware weight reconciliation.
- [[landed-cost-composition]]: levy chain, CIF derivation by Incoterm, and the structural no-estimates rules for duty bands, excise, FX provenance, and clearing charges.
- [[deterministic-extraction-with-citations]]: how parsed documents become validated schema instances with page-level provenance.
- [[compliance-audit-trail]]: the CheckResult record — rule version, timestamp, input hashes/IDs, field values, pass flag, failures — and why it makes decisions disputable.
- [[discrepancy-resolution-and-readiness]]: stable finding keys, resolvable-versus-repairable findings, who is allowed to decide (checkable facts, the 0.75 equivocal band, the copilot's evidence and its 5-sample gate, and repairs that are never offered as decisions), and how an audited resolution unblocks lodgement without rewriting the check result.
- [[blank-page-prevention]]: why React leaves an empty document (an uncaught render throw unmounts the root) and the layers that now stop it — the static boot panel in `index.html`, `TerminalBoundary` above `<App />`, the per-screen `RouteBoundary`, the pane-level `PdfViewerBoundary`, the stale-bundle detector that reloads once instead of looping, and the `Promise.withResolvers` polyfill pdf.js needs on pre-2024 browsers.

## Answers

(none yet)
