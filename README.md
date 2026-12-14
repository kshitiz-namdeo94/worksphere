# WorkSphere

Multi-Tenant Project Management & Workflow Automation Platform.
Step 8 Testing strategy — Assessment 12. The API works in-memory
when no database is configured, with real PostgreSQL migrations and a
CI job that runs the integration tests against a real postgres:16.

> **Status:** Step 8. Working: Next.js 14.2.35 frontend (including an
> Analytics section on the project page showing project health, workload
> by assignee, cycle time, and delivery, plus live task updates over
> Socket.IO with a Live/Offline indicator, attachment file upload/download
> on the project page, and Webhooks + Billing sections on the dashboard),
> Express API (auth with refresh-token reuse detection, orgs, invitations,
> projects with update/delete + search/sort, milestones, tasks with
> optimistic locking, search/filter/sort, subtasks, delete, comments,
> attachment metadata **with real file upload/download** (10 MB, allowlisted
> types; S3 when configured, local storage otherwise), activity with
> filters, rate limiting, plus org-scoped analytics endpoints
> `GET /organizations/:orgId/analytics/project-health`, `/workload`,
> `/cycle-time`, `/delivery` proxied from the FastAPI analytics service —
> 503 `ANALYTICS_UNAVAILABLE` when that service is down), Socket.IO
> realtime (JWT handshake auth, membership-checked `project:<id>` /
> `org:<id>` rooms, `task:created` / `task:updated` / `task:deleted` /
> `comment:added` / `project:updated` broadcasts), BullMQ job queues
> (`notifications`, `reminders`) with an in-memory fallback when `REDIS_URL`
> is unset, idempotent notification jobs, retries with exponential backoff
> and a dead-letter queue, a standalone worker (`npm run worker`), and jobs
> admin endpoints `GET /organizations/:orgId/jobs` and
> `POST /organizations/:orgId/jobs/:jobId/retry`, **plus Assessment 08
> integrations — see "Integrations (Assessment 08)" below**: email (SMTP
> or honestly-labelled log/outbox mode), object storage (S3 or local),
> outbound + inbound webhooks (HMAC-signed, deduped), and Stripe sandbox
> billing (test mode only; 503 when unconfigured), PostgreSQL schema + seed +
> migration 003 (webhooks, inbound/stripe event dedup, email outbox,
> billing columns), FastAPI analytics + streaming Python processor (with a
> `delivery` endpoint and a benchmark), Docker Compose with local-dev and
> production-like environments (live reload via override, restart policies
> + resource limits via prod file, named storage volume, per-service
> `.dockerignore`, recorded image digests), CI (typecheck + tests +
> postgres-integration + lint + security scans + production-build checks
> + Docker builds with compose config validation, plus a manual deploy
> skeleton with a production approval gate — see "CI" and "Deploy"
> below), and a testing strategy (Assessment 12 — see "Tests" below and
> `TESTING.md`): frontend component tests (Jest + React Testing Library),
> Playwright end-to-end tests for the full user journey in a real
> browser, and coverage reporting (backend 68%, Python 82%, frontend
> 58% statements). Not yet built:
> production deployment. That is a later assessment — it is omitted, not
> mocked.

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
docker compose down      # keeps volumes, so data + uploads survive
docker compose down -v   # also removes volumes
```

This is the **local dev** stack: `docker-compose.override.yml` is
auto-loaded, so the API/worker run from TypeScript source via `tsx
watch`, the web runs `next dev`, and analytics runs `uvicorn --reload`
— edits reload live. (The dev commands install the pruned dev tooling
once into the container on first start; see the override file.)

Production-like, without the dev override:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build
```

That adds `restart: unless-stopped` and resource limits. It is still
**not** a real production deploy: HTTPS/reverse proxy, managed
secrets, verified backups, and monitoring are Assessment 14 — see
`docs/evidence/step-06-docker.md` for the full audit and the list of
what is still missing.

Postgres and Redis are **not** published to the host; only the apps
are (api 4000, analytics 8000, web 3000). All services are
multi-stage, non-root runtime images with per-service `.dockerignore`
files; local attachment uploads live in the named `storage_data`
volume. Migrations in `db/migrations/` run on first `db`
initialisation.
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

## Integrations (Assessment 08)

Every integration has two modes, and the code says which one is active.
A partial or mocked integration is never presented as a completed
production integration — nothing fakes an email delivery, an S3 upload,
or a payment.

| Integration | Real provider path (env set) | Local / dev path (env unset) |
|---|---|---|
| **Email** (`backend/src/integrations/email.ts`) | SMTP via nodemailer when `SMTP_HOST` + `SMTP_USER` + `SMTP_PASS` are set (`SMTP_PORT`, `SMTP_FROM`) | Log/outbox mode: the send is recorded in the `email_outbox` table with `mode: 'log'` and `delivered: false` — clearly labelled, never claimed as delivered |
| **Storage** (`backend/src/integrations/storage.ts`) | S3 via the AWS SDK when `S3_BUCKET` + `AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY` are set (`S3_REGION`) | Local storage under `STORAGE_DIR` (default `./storage`, gitignored) |
| **Outbound webhooks** (`backend/src/routes/webhooks.ts`) | Always real: task/comment events are POSTed to each subscription URL with `X-WorkSphere-Signature` (HMAC-SHA256 of the raw body) and `X-WorkSphere-Event-Id`. Secret is returned once on creation, never listed. `POST/GET/DELETE /organizations/:orgId/webhooks` (org_owner only); events are a subset of `task.created`, `task.updated`, `task.deleted`, `comment.added` | — (no provider to configure; a subscription with an unreachable URL simply fails delivery and is logged) |
| **Inbound webhooks** (`POST /api/v1/webhooks/incoming`) | HMAC-verified with `WEBHOOK_INBOUND_SECRET` (header `X-WorkSphere-Signature`); 401 on a bad/missing signature; a replayed event id returns 200 `{ deduped: true }` | 503 `WEBHOOK_NOT_CONFIGURED` when the secret is unset |
| **Billing — Stripe** (`backend/src/integrations/billing.ts`, `backend/src/routes/billing.ts`) | **Test mode only** (never real money): `STRIPE_SECRET_KEY` + test price id `STRIPE_PRO_PRICE_ID` (from a Stripe test-mode product — no live price id is hardcoded). `POST /organizations/:orgId/billing/checkout` (org_owner only) creates a real Checkout session; `POST /api/v1/webhooks/stripe` verifies the Stripe signature against the raw body and applies `checkout.session.completed` (plan `pro`, status `active`), `customer.subscription.updated/deleted`, deduped by Stripe event id | 503 `BILLING_NOT_CONFIGURED` on checkout and on the Stripe webhook when the keys are unset; `GET /organizations/:orgId/billing/subscription` still answers `{ plan: 'free', status: 'none' }`. No fake checkout URL is ever produced |

**No calendar integration is built.** That was considered and explicitly
left out: the outbound webhook path is the calendar-adjacent integration
(subscribe to `task.created` / `task.updated` and create calendar events
in the receiving system).

Attachments: create the metadata first (`POST /tasks/:id/attachments`),
then upload bytes (`POST /tasks/:id/attachments/:attachmentId/upload`,
multipart field `file`, 10 MB, png/jpeg/webp/pdf/txt/csv/docx) and
download them (`GET .../download`; 404 `ATTACHMENT_BYTES_NOT_FOUND`
when no bytes are stored yet). Full detail, setup steps and test
results: `docs/evidence/step-05-integrations.md`.

## Tests

```bash
cd backend && npm test            # Jest + Supertest (64 passed, 5 skipped locally)
cd backend && npm run test:coverage   # same suite with coverage (thresholds 65/45/60/65)
cd analytics && python3 -m pytest -q --cov=app --cov-report=term   # pytest, 20 passed, 82% coverage
cd analytics && python -m app.processing <input.csv> <output.json>   # streaming CSV -> JSON report
cd analytics && python -m app.benchmark    # benchmark the streaming processor
cd frontend && npm test           # Jest + React Testing Library component tests (16 passed)
cd frontend && npx tsc --noEmit   # typecheck (Next build: npm run build)
cd e2e && npx playwright test     # Playwright end-to-end tests in a real browser (3 passed)
```

Full testing story — the pyramid, what each layer covers, how to run
each suite, and the capstone regression tests: see `TESTING.md` and
`docs/evidence/step-08-testing.md`.

Analytics test counts and benchmark numbers: see
`docs/evidence/step-03-analytics.md`. Real-time and job-queue details
(rooms/events, queue design, idempotency, worker behaviour): see
`docs/evidence/step-04-realtime-jobs.md`. Integrations (email, storage,
webhooks, Stripe billing), their two modes, and setup steps: see
`docs/evidence/step-05-integrations.md`.

The 5 skipped backend tests are the Postgres integration suite
(`backend/tests/postgres.test.ts`): they run only when `DATABASE_URL` is
set. In CI the `postgres-integration` job starts a postgres:16 service
container and sets it, so the suite applies migrations 001 + 002 + 003
and the seed and exercises the PostgresStore against a real database.

Rate limits: auth routes 20 requests / 15 min / IP, other API routes
300 / 15 min / IP (env: `RATE_LIMIT_AUTH_MAX`, `RATE_LIMIT_API_MAX`,
`RATE_LIMIT_WINDOW_MS`). Over the limit: 429 `RATE_LIMITED`.

Refresh tokens belong to a family: replaying an already-rotated token
revokes the whole family and logs a `refresh_token_reuse` event.

## CI

GitHub Actions, `.github/workflows/ci.yml`, runs on every push and pull
request. Full job map, including what each job checks and when it runs:
`docs/DEPLOYMENT.md`.

| Job | What it checks |
|---|---|
| `backend` | Backend typecheck + Jest/Supertest suite |
| `python` | Analytics pytest suite (with coverage) |
| `frontend-typecheck` | Frontend typecheck |
| `frontend-tests` | Frontend component tests (Jest + React Testing Library) |
| `e2e` | Playwright end-to-end tests in a real browser; starts the API, analytics and frontend itself, no Postgres/Redis needed |
| `postgres-integration` | Backend suite against a real postgres:16 service container |
| `docker-build` | Compose config validation (base + prod) + `docker compose build`; needs `backend` + `python` |
| `lint` | Frontend `next lint`; backend `lint` (= `tsc --noEmit` — the backend has no ESLint config, so no lint tool is invented for it) |
| `security` | `npm audit --audit-level=high` + Python `pip-audit`; best-effort (`continue-on-error`), so a failed scan never turns the pipeline red |
| `build` | Backend + frontend production builds; no artifacts are uploaded (nothing downstream consumes them — no registry publish, no live deploy) |

## Deploy

Deployment is a **gated skeleton, not a live deployment** — see
`docs/DEPLOYMENT.md` for the release/rollback procedure.
`.github/workflows/deploy.yml` is manual-only (`workflow_dispatch`):
`deploy-staging` prints the deployment checklist and validates the
production compose config (placeholder secrets, like CI), and
`deploy-production` runs after it under the GitHub `production`
environment, so a reviewer must approve before it runs. Neither job
deploys anything — there is no hosting provider, domain, registry, or
credential in the repo, and no registry publishing is set up. A live
deployment is Assessment 14. For now, CI builds the Docker images
(`docker compose build` / GitHub Actions `ci.yml`). Production must:
set real secrets via the host's secret manager (never in git), use
HTTPS + reverse proxy, keep Postgres/Redis on the internal network,
and verify a backup restore before going live.

## API docs

- API guide (Step 9): `docs/API_GUIDE.md` — auth, pagination, rate
  limits, errors, versioning, analytics flow, webhooks, worked curl
  journey (every example run against a live local API).
- OpenAPI spec (Step 9, v0.6.0): `openapi/openapi.yaml` (Node API)
  and `openapi/analytics.yaml` (FastAPI analytics service).
- Swagger UI (when the API is running): http://localhost:4000/api-docs
  (raw spec: http://localhost:4000/openapi.yaml).
- Evidence reports: `docs/evidence/step-01-foundation.md`,
  `docs/evidence/step-02-full-api.md`, `docs/evidence/step-03-analytics.md`,
  `docs/evidence/step-04-realtime-jobs.md`,
  `docs/evidence/step-05-integrations.md`,
  `docs/evidence/step-09-api-docs.md`
- FastAPI docs (when running): http://localhost:8000/docs
