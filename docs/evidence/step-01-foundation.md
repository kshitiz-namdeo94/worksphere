# WorkSphere — Assessment 01 Foundation: Implementation Notes

Date: 2026-12-03. Environment: Node v24.22.1, npm 10.9.4, Python 3.12.3,
git 2.43.0. **No Docker, Postgres, or Redis in this VM** — see "How to run
without Docker" below. Docker Compose is written for the evaluator's
environment but was **not** validated locally (no `docker` binary).

## What was built

- **Root:** `README.md`, `.env.example` (placeholders only, no secrets),
  `.gitignore`, `docker-compose.yml` (web, api, analytics, db postgres:16,
  redis:7, worker — healthchecks, volumes, internal network, non-root
  runtime users), `package.json` (npm workspaces: backend, frontend),
  `.github/workflows/ci.yml` (backend typecheck+tests, Python tests,
  frontend typecheck, Docker build — build only, no push/secrets).
- **Backend — Express + TypeScript (`backend/`):** versioned `/api/v1`
  routes for auth, organisations, invitations, projects, milestones,
  tasks, comments, activity. Auth: bcrypt, JWT access 15 min, rotating
  refresh tokens (hashed, revocation on logout/reuse). Tenant check on
  every route (non-member → 403/404, no existence leak). Tasks carry
  `version` — stale update → `409 STALE_TASK_VERSION` (optimistic
  locking). Consistent `{success, data, pagination?}` /
  `{success:false, error:{code,message}}` format, Zod validation,
  request IDs, structured JSON logs, `/health`, `/ready`, graceful
  shutdown, BullMQ worker skeleton (`src/worker.ts`, exits cleanly
  without Redis). Store interface with two implementations:
  `MemoryStore` (used only when `DATABASE_URL` is unset) and
  `PostgresStore` (pg Pool, parameterised queries, transactions).
- **Database (`db/`):** `migrations/001_init.sql` — organisations, users,
  memberships (unique org+user, role enum), invitations, projects,
  milestones, tasks (`version INT DEFAULT 1`, status enum, subtask
  `parent_task_id`), comments, attachments, append-only
  `activity_events`, notifications, `refresh_tokens`, indexes on
  `(organization_id, project_id)`, `(organization_id, status)`, etc.
  `seed.sql` — synthetic data only (2 orgs, 2 users, 2 projects, 3 tasks).
- **Analytics — FastAPI (`analytics/`):** `/health`, `/ready`,
  `POST /api/v1/analytics/project-health`, `/workload`, `/cycle-time`
  (Pydantic validation, `X-Service-Key` auth). `app/processing.py` —
  streaming CSV processor: generator reads row-by-row, never loads the
  whole file, computes productivity/overdue metrics in one pass.
  Sample CSV in `tests/fixtures/sample.csv`.
- **Frontend — Next.js 14 App Router (`frontend/`):** landing, login/
  register, protected `(app)` layout with role-based nav (admin/owner
  see Admin link), dashboard (create org, list projects), projects list
  with Zod + react-hook-form `ProjectForm`, project detail with
  `TaskCard` list + create task. `lib/api.ts` fetch wrapper (token +
  request ID), `lib/auth.tsx` context.
- **Docs:** `docs/ARCHITECTURE.md` (service boundaries, data flow,
  trade-offs), `docs/DATABASE.md` (ER, tenant rule, locking, audit),
  `openapi/openapi.yaml` (starter spec for auth/orgs/projects/tasks —
  validated as YAML).

## How to run

Without Docker (this VM):
```bash
cp .env.example .env   # set JWT secrets + SERVICE_API_KEY
cd backend && npm install && npm run dev          # :4000
cd analytics && python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
SERVICE_API_KEY=dev-service-key uvicorn app.main:app --reload --port 8000
cd frontend && npm install && npm run dev         # :3000
# API runs in-memory when DATABASE_URL is unset (dev/eval only).
```
With Docker (evaluator / production-like):
```bash
cp .env.example .env   # set JWT_ACCESS_SECRET, JWT_REFRESH_SECRET, SERVICE_API_KEY
docker compose up --build   # web :3000, api :4000, analytics :8000; db/redis internal only
psql "$DATABASE_URL" -f db/seed.sql   # optional synthetic seed
```

## Test results (all passing, run 2026-12-03)

| Suite | Result |
|---|---|
| Backend `npx tsc --noEmit` | clean (0 errors) |
| Backend `npm test` (Jest + Supertest) | **9 passed, 9 total** — health/ready, auth success/invalid, refresh rotation + logout revocation, unauthenticated 401, tenant isolation Org A vs Org B, pagination, task 409 stale version + version bump, validation 400, comments + activity |
| Backend `npm run build` | clean; smoke test of built server: `/health` ok, `/ready` db=memory, register + create org returned 201 |
| Analytics `python3 -m pytest -q` | **10 passed** — health, project-health, workload, cycle-time, service-key 401, Pydantic 422, streaming generator, metrics, JSON/CSV reports, bad header |
| Analytics live smoke | uvicorn on :8001: `/health` ok, project-health returned healthy, completion_rate 1.0 |
| Frontend `npx tsc --noEmit` | clean (0 errors) |
| Frontend `npm run build` | **succeeds, 7 routes** — `/`, `/dashboard`, `/login`, `/projects`, `/projects/[id]` (+ _not-found). One ESLint warning only: dashboard `useEffect` missing `load` dependency (cosmetic). |
| OpenAPI | YAML parses cleanly |

## Known limitations (Step 1 — not faked, just not yet built)

- In-memory store loses data on restart and is single-process; Postgres
  is the production path. `PostgresStore` is implemented but **not**
  integration-tested here (no Postgres in this VM) — Step 2 adds DB tests.
- No real-time updates, no email/storage/payment integrations, no
  production deployment — those are Assessments 07, 08, 14.
- Worker only logs notification jobs; it does not send email.
- Docker Compose not validated locally (no Docker in this VM); CI's
  `docker-build` job is the first place it is exercised.
- Frontend role comes from the first organisation's membership and is
  UI-only; the API enforces authorisation.
- `next@14.2.5` install warns of a known security vulnerability — upgrade
  to a patched 14.x in Step 2.
- No `.env` file is committed; the evaluator must create one from
  `.env.example`.

## What Step 2 will be

Assessment 02 (full Express API — attachments, subtask endpoints,
filtering/sorting, rate limiting) + Assessment 03 (PostgreSQL integration
tests against a real database in CI/Docker, migration discipline,
seed verification, query/index evidence). Then Assessment 04 hardening
(refresh-token reuse detection, role checks per endpoint).
