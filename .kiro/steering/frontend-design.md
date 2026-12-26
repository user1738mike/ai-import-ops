---
inclusion: fileMatch
fileMatchPattern:
  - "**/*.tsx"
  - "**/*.ts"
  - "**/*.jsx"
  - "**/*.js"
  - "**/*.css"
  - "**/*.scss"
  - "**/*.html"
---

# Strict Frontend Design & Zero-Dead-UI Architecture

You are building the customer-facing frontend for the **AI Import Operations
Department** (for importers, freight forwarders, and customs brokers).

## Core Visual & Layout Standard
- **Aesthetic:** High-density, exception-first operational control tower (`shadcn/ui` + Tailwind CSS + TanStack Table + `react-pdf`).
- **Numbers & Data:** Every currency, weight, quantity, HS code, and container metric MUST use `tabular-nums` (`font-variant-numeric: tabular-nums`) and crisp alignment.
- **No Marketing Fluff:** Never build hero banners, decorative illustrations, testimonial sections, or generic SaaS promo cards inside the app workspace. Open directly into live operational views.

## Mandatory Zero-Dead-UI Rules
1. **100% Backend-Wired Elements:** Every button, tab, filter pill, table row, form input, and route MUST map directly to a real backend endpoint, schema field, or state transition defined in `wiki/index.md`.
2. **Zero Placeholders or Stubs:** Do NOT render `onClick={() => {}}`, disabled "Coming Soon" buttons, empty `<div>` spacers, mock KPI numbers, or unlinked navigation items. If a backend endpoint for an action does not exist yet, do NOT render the UI element for it.
3. **Complete States for Every View:** Every data-fetching component MUST implement three real states tied to live API responses:
   - **Loading:** Structural table/pane skeleton matching exact column widths.
   - **Empty:** Actionable prompt (e.g., *"No shipments uploaded yet"* -> triggers the real document upload modal).
   - **Error:** Explicit API error banner with a working retry trigger.
4. **Source-Grounded Verification:** Every extracted field rendered in the UI must display its confidence badge and, when clicked, trigger the PDF viewer to jump to its exact `document_id` and `page_number`.
5. **Test & Build Gate:** Every frontend block must pass TypeScript type-checking (`tsc --noEmit`), linting, and component/integration tests against real schema fixtures before stopping.
