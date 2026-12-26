# AI Import Operations Department

## Project Overview

<!-- TODO: describe the product: document intake and cross-document
consistency checks for importers, freight forwarders, and customs brokers
in Kenya, starting with the Kenya ACD four-document match. -->

## Prerequisites

- Python 3.12, pip, virtualenv
- PostgreSQL 16 (or Docker)
- Redis (or Docker)
- Git
- Node.js 20+ and npm for the React frontend.
- Optional: `tesseract-ocr` system package for the OCR fallback used with
  `pytesseract` when scanned shipping documents arrive as images.

## Local Setup

<!-- TODO: step-by-step clone, venv, install, env copy commands. -->

## Environment Variables

<!-- TODO: table of each variable from .env.example with its purpose. -->

## Customer UI

The supported customer flow uses Django templates. Start the server, visit
`/accounts/register/` to create an importer account, then create a shipment,
upload documents, and run checks from the shipment pages.

## React Customer UI

`frontend/` is the React/TypeScript customer UI. It uses Django session
authentication with CSRF-protected writes, shows the live workspace shipment
register, creates packets and uploads supported PDFs, and provides a split
source-document audit backed by the tenant-scoped review APIs. Start Django
with `python manage.py runserver`, then in a separate terminal run:

```text
cd frontend
npm ci
npm run dev
```

Vite proxies `/api` to `http://127.0.0.1:8000` by default. From `frontend/`,
run `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, or
`npm run verify` to validate UI changes. The unused `metis/` directory is a
deprecated starter and is not part of the application.

## API Schema

The OpenAPI schema is available at `/api/schema/` (use
`/api/schema/?format=json` for JSON). Interactive documentation is available at
`/api/schema/swagger-ui/` (Swagger UI).

## Account and Shipment Onboarding

The Django-template onboarding flow starts at `/accounts/register/`; existing
users can sign in at `/accounts/login/`. After registration, create a shipment,
upload each supported PDF, and run the first check from the shipment page. The
shipment and check/document APIs require authentication and only expose
shipments owned by the signed-in user.

`Shipment.created_by` is nullable to preserve existing rows. Shipments without
an owner are not visible to customer accounts and must be assigned before those
customers can access them. Account deletion is prevented while owned shipments
exist, preserving the associated check and document audit history.

## Cross-Origin Frontend

Set `FRONTEND_ORIGIN` to the exact frontend origin, including its scheme and
optional port (for example, `https://app.example.com`, with no trailing slash).
The same origin is added to CORS and CSRF trusted origins. If it is unset or
blank, no cross-origin origin is allowed. Local Vite development uses the
`/api` proxy and does not require CORS.

## Data Durability

The application defaults to PostgreSQL and stores uploaded documents under
`MEDIA_ROOT`. Docker Compose mounts named volumes for PostgreSQL data and media,
so both survive container restarts. These local volumes are not a backup
strategy: production deployments must configure PostgreSQL backups and mount
media on persistent storage or use S3-compatible storage. Do not deploy with
SQLite or ephemeral local media. `CheckRun.result` remains a PostgreSQL JSON
field and is persisted with its check-run record.

## Running Tests

<!-- TODO: pytest commands and coverage notes. -->

## Docker

<!-- TODO: docker compose up / down workflow and volume notes. -->

## Project Structure

<!-- TODO: short map of apps/ (accounts, shipments, documents, compliance,
landed_cost, core) and what each owns. -->
