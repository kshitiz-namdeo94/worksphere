# WorkSphere

Multi-Tenant Project Management & Workflow Automation Platform.
Step 1 foundation — Assessments 01–06 started, 02/03/04 core paths working
in-memory when no database is configured, with real PostgreSQL migrations
ready for Docker / production.

> **Status:** Step 1. Working: Next.js frontend, Express API (auth, orgs,
> invitations, projects, milestones, tasks with optimistic locking, comments,
> activity), PostgreSQL schema + seed, FastAPI analytics + streaming Python
> processor, Docker Compose, CI. Not yet built: real-time (Socket/BullMQ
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
cd backend && npm test            # Jest + Supertest
cd analytics && python3 -m pytest -q
cd frontend && npx tsc --noEmit   # typecheck (Next build: npm run build)
```

## Deploy

See Step 1 scope: deployment is Assessment 14. For now, CI builds the
Docker images (`docker compose build` / GitHub Actions `ci.yml`).
Production must: set real secrets via the host's secret manager (never
in git), use HTTPS + reverse proxy, keep Postgres/Redis on the internal
network, and verify a backup restore before going live.

## API docs

- OpenAPI starter: `openapi/openapi.yaml`
- FastAPI docs (when running): http://localhost:8000/docs
