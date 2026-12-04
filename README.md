# WorkSphere

Multi-Tenant Project Management & Workflow Automation Platform.
Step 3 analytics — Assessments 05, 06. The API works in-memory
when no database is configured, with real PostgreSQL migrations and a
CI job that runs the integration tests against a real postgres:16.

> **Status:** Step 3. Working: Next.js 14.2.35 frontend (including an
> Analytics section on the project page showing project health, workload
> by assignee, cycle time, and delivery), Express API (auth
> with refresh-token reuse detection, orgs, invitations, projects with
> update/delete + search/sort, milestones, tasks with optimistic locking,
> search/filter/sort, subtasks, delete, comments, attachment metadata,
> activity with filters, rate limiting, plus org-scoped analytics
> endpoints `GET /organizations/:orgId/analytics/project-health`,
> `/workload`, `/cycle-time`, `/delivery` proxied from the FastAPI
> analytics service — 503 `ANALYTICS_UNAVAILABLE` when that service is
> down), PostgreSQL schema + seed +
> migration 002 (refresh-token families, search indexes), FastAPI analytics
> + streaming Python processor (with a `delivery` endpoint and a
> benchmark), Docker Compose, CI (including a
> postgres-integration job). Not yet built: real-time (Socket/BullMQ
> workers beyond a skeleton worker), third-party email/storage/payment
> integrations, production deployment. Those are later assessments — they
> are omitted, not mocked.

## Architecture summary

Browser → Next.js (frontend, port 3000) → Express API (backend, port 4000)
→ PostgreSQL (system of record, port 5432). FastAPI analytics (port 8000)
is a separate service for project-health / workload / cycle-time analytics
and streaming CSV processing. Redis (6379) is for cache/jobs. See
`docs/ARCHITECTURE.md` and `docs/DATABASE.md`.

Tenant rule: every tenant-owned row carries `organization_id NOT NULL`.
Every API request checks the caller is a member of that organisation;
a non-member gets 403/404 and learns nothing about whether the resource exists.

## Prerequisites

- Node.js 20+ (tested on Node v24.22.1), npm 10+
- Python 3.11+ (tested on 3.12.3)
- Docker + Docker Compose (for the full stack only; **not required** locally)
- git

## Setup

```bash
git clone <repo-url> worksphere && cd worksphere
cp .env.example .env   # fill in the JWT secrets + SERVICE_API_KEY
```

## Run locally — without Docker (no Postgres/Redis needed)

The API falls back to a documented in-memory store when `DATABASE_URL`
is unset, using the same service interface as the Postgres store.
This is for local development / evaluation in this VM only — production
must set `DATABASE_URL`.

```bash
# Terminal 1 — API (port 4000)
cd backend && npm install && cp ../.env.example .env 2>/dev/null || true
npm run dev
# curl http://localhost:4000/health

# Terminal 2 — Analytics (port 8000)
cd analytics && python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
SERVICE_API_KEY=dev-service-key uvicorn app.main:app --reload --port 8000

# Terminal 3 — Frontend (port 3000)
cd frontend && npm install
NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1 npm run dev
```

Seed user for the in-memory demo (created on first register):
register at `POST /api/v1/auth/register` or via the login page's
"Create account" link — there is no hard-coded demo password.

## Run with Docker (full stack)

```bash
cp .env.example .env   # set JWT_ACCESS_SECRET, JWT_REFRESH_SECRET, SERVICE_API_KEY
docker compose up --build
# web http://localhost:3000  api http://localhost:4000/health
# analytics http://localhost:8000/health
docker compose down -v   # also removes volumes
```

Postgres is **not** published to the host; only the apps are.
Migrations in `db/migrations/` run on first `db` initialisation.
Seed (synthetic data only): `docker compose exec db psql -U worksphere -d worksphere -f /docker-entrypoint-initdb.d/../seed.sql`
or locally: `psql "$DATABASE_URL" -f db/seed.sql`

## Tests

```bash
cd backend && npm test            # Jest + Supertest (23 passed, 4 skipped locally)
cd analytics && python3 -m pytest -q
cd analytics && python -m app.processing <input.csv> <output.json>   # streaming CSV -> JSON report
cd analytics && python -m app.benchmark    # benchmark the streaming processor
cd frontend && npx tsc --noEmit   # typecheck (Next build: npm run build)
```

Analytics test counts and benchmark numbers: see
`docs/evidence/step-03-analytics.md`.

The 4 skipped backend tests are the Postgres integration suite
(`backend/tests/postgres.test.ts`): they run only when `DATABASE_URL` is
set. In CI the `postgres-integration` job starts a postgres:16 service
container and sets it, so the suite applies migrations 001 + 002 and the
seed and exercises the PostgresStore against a real database.

Rate limits: auth routes 20 requests / 15 min / IP, other API routes
300 / 15 min / IP (env: `RATE_LIMIT_AUTH_MAX`, `RATE_LIMIT_API_MAX`,
`RATE_LIMIT_WINDOW_MS`). Over the limit: 429 `RATE_LIMITED`.

Refresh tokens belong to a family: replaying an already-rotated token
revokes the whole family and logs a `refresh_token_reuse` event.

## Deploy

See Step 1 scope: deployment is Assessment 14. For now, CI builds the
Docker images (`docker compose build` / GitHub Actions `ci.yml`).
Production must: set real secrets via the host's secret manager (never
in git), use HTTPS + reverse proxy, keep Postgres/Redis on the internal
network, and verify a backup restore before going live.

## API docs

- OpenAPI spec (Step 3, v0.3.0): `openapi/openapi.yaml`
- Evidence reports: `docs/evidence/step-01-foundation.md`,
  `docs/evidence/step-02-full-api.md`, `docs/evidence/step-03-analytics.md`
- FastAPI docs (when running): http://localhost:8000/docs
