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

The backend runs with no database server: `config.settings.dev` (the default for
`manage.py`) falls back to a file-backed SQLite database at `db.sqlite3` in the
repository root whenever `DATABASE_URL` is unset. The file is git-ignored and
survives a restart of the dev server; set `DATABASE_URL` (or fill in `.env`) to
point at Postgres instead.

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements/dev.txt

python manage.py migrate          # creates db.sqlite3 on the first run
python scripts/seed_demo_data.py  # optional: a demo agency and four packets

python manage.py runserver 0.0.0.0:8000
```

```bash
cd frontend
npm install
npm run dev       # http://127.0.0.1:5173, /api proxied to :8000
npm run verify    # typecheck, lint, tests, build — the full frontend gate
```

`npm run build` plus `npx vite preview --host 0.0.0.0 --port 4173` serves the
built bundle with the same `/api` proxy, which is what the preview host uses.

The seed script is demo data for a local database, not part of the product: it
creates the `Coast Customs` agency, two users, one importer, and four packets
(`SHP-2026-0001` a live conflict, `…0002` clean with a client portal link,
`…0003` blocked by the KRA pre-flight, `…0004` still arriving). It rebuilds only
those four references, and only when you run it.

## Environment Variables

Copy `.env.example` to `.env` and fill in the values you need; every key is
documented inline in the template. The database, Redis, and Django core keys
are required, and the AI keys are optional.

### AI provider

`AI_PROVIDER` chooses the client document extraction calls:

| `AI_PROVIDER` | Credentials | Behaviour |
| --- | --- | --- |
| unset or empty | none | deterministic regex extraction, no network calls |
| `anthropic` | `AI_API_KEY` (+ optional `AI_MODEL`) | Claude messages API |
| `cloudflare` | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | Cloudflare Workers AI through its OpenAI-compatible endpoint |

Anything missing or unusable degrades to the deterministic extractor for that
document (the reason is recorded on the extraction result), so a missing key
never fails a packet or blocks startup.

Workers AI calls go to
`https://api.cloudflare.com/client/v4/accounts/<account_id>/ai/v1` and the API
token needs the **Workers AI: Read** permission. `CLOUDFLARE_AI_MODEL`
defaults to `@cf/openai/gpt-oss-120b`; `@cf/meta/llama-3.1-8b-instruct` is the
cheaper option when quota is the constraint. Switch models per environment by
changing that one variable, or per call with `--model` on the probe below.

To check credentials and model against the live endpoint (this spends real
Neurons, so it is not part of `pytest`):

```bash
python manage.py check_ai_provider                     # uses AI_PROVIDER
python manage.py check_ai_provider --model @cf/meta/llama-3.1-8b-instruct
```

It prints the provider, model, latency, and completion; a `429` exits with a
message about quota, and a `5xx` about an upstream error.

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
