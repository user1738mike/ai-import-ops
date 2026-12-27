# Wiki Index

## Sources

(none yet)

## Entities

- [[workspaces-auth-and-tenant-models]]: JSON auth/session, workspace and importer-client CRUD, plan-pricing schema, and workspace-scoped shipment/document persistence.
- [[core-shipment-document-schemas]]: Pydantic schemas for Shipment/clearing file, commercial invoice, packing list, bill of lading / airway bill, with Decimal precision rules and source citations.
- [[cross-document-reconciliation-engine]]: deterministic compliance engine comparing invoice, packing list, and transport document; flags missing mandatory documents per transport mode.
- [[document-review-and-live-compliance]]: tenant-scoped field confirmation, manual correction, discrepancy override, append-only reviewer audit, and live compliance checklist/readiness endpoints.
- [[hs-lookup-and-landed-cost-calculator]]: six-digit HS taxonomy lookup and Decimal landed-cost chain (CIF, duty, excise, IDF, RDL, VAT, clearing fees).
- [[extraction-adapter]]: pypdf page-text source, page-attributed regex finders, and invoice/packing-list adapters producing Block 1 schemas with per-field citations.
- [[frontend]]: Vite React/TypeScript Control Tower with grouped, persisted icon/off-canvas sidebar, five real triage filters, semantic count cards and exception/free-day pills, sign-in, packet drawer, source-value discrepancy actions, and split-screen source audit; unsupported landed-cost, milestone, export-pack, simulator, and billing routes are withheld until their APIs and data sources exist.
- [[django-control-tower]]: current Django shipment operations shell, real-data dashboard filters/counts, CSV export, and workspace switching.

## Concepts

- [[decimal-precision-and-tolerances]]: Decimal-only money/weight/quantity handling and the reconciliation tolerance constants.
- [[acd-cross-document-match]]: the ACD-mandated cross-document agreements and how each is checked.
- [[landed-cost-composition]]: levy chain and the CIF derivation rules by Incoterm.
- [[deterministic-extraction-with-citations]]: how parsed documents become validated schema instances with page-level provenance.
- [[compliance-audit-trail]]: the CheckResult record — rule version, timestamp, input hashes/IDs, field values, pass flag, failures — and why it makes decisions disputable.

## Answers

(none yet)
