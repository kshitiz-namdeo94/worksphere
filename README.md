# WorkSphere

Multi-Tenant Project Management & Workflow Automation Platform.
Step 4 real-time + job queues — Assessment 07. The API works in-memory
when no database is configured, with real PostgreSQL migrations and a
CI job that runs the integration tests against a real postgres:16.

> **Status:** Step 4. Working: Next.js 14.2.35 frontend (including an
> Analytics section on the project page showing project health, workload
> by assignee, cycle time, and delivery, plus live task updates over
> Socket.IO with a Live/Offline indicator), Express API (auth
> with refresh-token reuse detection, orgs, invitations, projects with
> update/delete + search/sort, milestones, tasks with optimistic locking,
> search/filter/sort, subtasks, delete, comments, attachment metadata,
> activity with filters, rate limiting, plus org-scoped analytics
> endpoints `GET /organizations/:orgId/analytics/project-health`,
> `/workload`, `/cycle-time`, `/delivery` proxied from the FastAPI
> analytics service — 503 `ANALYTICS_UNAVAILABLE` when that service is
> down), Socket.IO realtime (JWT handshake auth, membership-checked
> `project:<id>` / `org:<id>` rooms, `task:created` / `task:updated` /
> `task:deleted` / `comment:added` / `project:updated` broadcasts),
> BullMQ job queues (`notifications`, `reminders`) with an in-memory
> fallback when `REDIS_URL` is unset, idempotent notification jobs,
> retries with exponential backoff and a dead-letter queue, a standalone
> worker (`npm run worker`), and jobs admin endpoints
> `GET /organizations/:orgId/jobs` and
> `POST /organizations/:orgId/jobs/:jobId/retry`, PostgreSQL schema + seed +
> migration 002 (refresh-token families, search indexes), FastAPI analytics
> + streaming Python processor (with a `delivery` endpoint and a
> benchmark), Docker Compose, CI (including a
> postgres-integration job). Not yet built: email delivery for
> notifications (Assessment 08 — jobs only store in-app notification
> records), third-party storage/payment integrations, production
> deployment. Those are later assessments — they are omitted, not mocked.

## Architecture summary

Browser → Next.js (frontend, port 3000) → Express API (backend, port 4000)
→ PostgreSQL (system of record, port 5432). FastAPI analytics (port 8000)
is a separate service for project-health / workload / cycle-time analytics
and streaming CSV processing. Redis (6379) backs the BullMQ job queues
(`notifications`, `reminders`); without `REDIS_URL` the API uses an
in-memory queue instead. The API also runs a Socket.IO server on port
4000 (same origin as the REST API) for live updates. See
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

# Optional — standalone worker (only does work when REDIS_URL is set;
# without it the worker exits and the API processes jobs in-process)
# cd backend && REDIS_URL=redis://localhost:6379 npm run worker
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

## Real-time & background jobs (Step 4)

**Live updates (Socket.IO).** The API runs a Socket.IO server on the
same origin as the REST API (port 4000). Clients connect with the JWT
access token in the handshake (`auth: { token }`), then join rooms
with `join-project { projectId }` or `join-org { orgId }` — membership
is checked first, non-members never join. The server broadcasts
`task:created`, `task:updated`, `task:deleted`, `comment:added`, and
`project:updated` to the `project:<projectId>` room, each carrying
`{ organizationId, projectId, taskId?, actorId, version?, at }`. The
project page shows a Live/Offline indicator and refreshes its task
list on task events; if the socket is unreachable the page keeps
working via normal fetching. Single-process only (in-memory adapter)
for now — a multi-process deployment needs the Redis adapter.

**Job queues (BullMQ, with an in-memory fallback).** Two queues,
`notifications` and `reminders`. With `REDIS_URL` set they are real
BullMQ queues (3 attempts, exponential backoff, a `dead_letter`
queue); without it the API uses an in-memory queue with the same
dedup/retry semantics — dev-only, jobs are lost on restart. Every job
has a stable idempotency key
(`notif:task:<taskId>:v<version>:<event>:<recipientId>`,
`reminder:task:<taskId>`), so a retried or re-enqueued event never
creates a duplicate notification. Handlers store one in-app
notification record per job in the `notifications` table — no email is
sent (Assessment 08). Run the standalone worker with
`REDIS_URL=redis://localhost:6379 npm run worker` (from `backend/`);
the API process also runs workers when `REDIS_URL` is set, so jobs are
processed even without it. Queue status and manual retries:
`GET /organizations/:orgId/jobs` (org_owner / project_manager) and
`POST /organizations/:orgId/jobs/:jobId/retry` (org_owner only).

## Tests

```bash
cd backend && npm test            # Jest + Supertest (39 passed, 4 skipped locally)
cd analytics && python3 -m pytest -q
cd analytics && python -m app.processing <input.csv> <output.json>   # streaming CSV -> JSON report
cd analytics && python -m app.benchmark    # benchmark the streaming processor
cd frontend && npx tsc --noEmit   # typecheck (Next build: npm run build)
```

Analytics test counts and benchmark numbers: see
`docs/evidence/step-03-analytics.md`. Real-time and job-queue details
(rooms/events, queue design, idempotency, worker behaviour): see
`docs/evidence/step-04-realtime-jobs.md`.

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

- OpenAPI spec (Step 4, v0.4.0): `openapi/openapi.yaml`
- Evidence reports: `docs/evidence/step-01-foundation.md`,
  `docs/evidence/step-02-full-api.md`, `docs/evidence/step-03-analytics.md`,
  `docs/evidence/step-04-realtime-jobs.md`
- FastAPI docs (when running): http://localhost:8000/docs
