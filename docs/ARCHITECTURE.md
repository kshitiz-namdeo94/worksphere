# WorkSphere Architecture — Step 1

## Services and boundaries

| Service | Owns | Does NOT own |
|---|---|---|
| Next.js frontend (`frontend/`, :3000) | UI, routing, role-specific layouts, form validation (client-side only, for UX) | Business rules, auth decisions, data |
| Express API (`backend/`, :4000) | Organisations, users, memberships, invitations, projects, milestones, tasks, comments, attachments metadata, activity/audit, auth (JWT + refresh rotation + revocation), tenant checks | Analytics computation, heavy CSV processing |
| FastAPI analytics (`analytics/`, :8000) | Project health, workload, cycle-time analytics; streaming CSV processing (Assessment 05/06) | Authoritative business data — it receives task data as input and returns computed metrics only |
| PostgreSQL 16 (`db`) | System of record — all entities in `db/migrations/001_init.sql` | Cache, jobs |
| Redis 7 (`redis`) | Cache and BullMQ job queue (Step 1: worker skeleton in `backend/src/worker.ts`) | Authoritative data |
| Worker (`worker` service) | Background jobs: notifications, reminders, analytics refresh | HTTP requests |

## Data flow — one user journey

1. Browser loads Next.js page; `lib/api.ts` sends `fetch` with
   `Authorization: Bearer <access token>` and `X-Request-Id`.
2. Next.js is presentation only. It never decides authorisation.
3. Express `requestId` middleware → `auth` middleware (verify JWT, 15 min)
   → `tenant` middleware (is the caller a member of `organization_id`?)
   → Zod `validate` middleware → controller → service → store.
4. Store: if `DATABASE_URL` is set, `PostgresStore` (pg Pool, parameterised
   queries, transactions for multi-row writes); otherwise `MemoryStore`
   (same `Store` interface, same behaviour, documented in
   `backend/src/db/memory.ts`). This fallback exists only so Step 1 can be
   run and tested in an environment without Postgres; production always
   uses Postgres.
5. Response is always `{ success: true, data, pagination? }` or
   `{ success: false, error: { code, message } }`. No stack traces leak.
6. Every important change writes an `activity_events` row (audit trail).

## Optimistic locking (capstone, started in Step 1)

Tasks carry `version INT DEFAULT 1`. A client sends the `version` it read
(or an `If-Match: <version>` header). The update succeeds only if the
stored version matches, and increments it. Otherwise `409 CONFLICT`
(`STALE_TASK_VERSION`). This prevents silent overwrites when two users
edit the same task at once. The activity log preserves both attempts.

## Trade-offs

- **In-memory fallback vs Postgres-only:** chosen for evaluability without
  Docker in this VM. Risk: in-memory data is lost on restart and is not
  shared between processes. Mitigation: identical interface, Postgres is
  the default in Docker/production, and Step 2 adds DB integration tests.
- **Monolithic Express service vs microservices:** one Express API for all
  business entities keeps transactions simple (project + tasks + audit in
  one transaction). FastAPI is separate only because analytics/processing
  is a clearly bounded, CPU-heavy responsibility.
- **JWT access (15 min) + rotating refresh tokens:** short-lived access
  limits damage from a leaked token; rotation + revocation list lets
  logout actually work. Refresh tokens are stored hashed, never plaintext.
- **No real-time yet:** Socket/BullMQ live updates are Assessment 07.
  Step 1 has a worker skeleton only; notifications are recorded in the
  `notifications` table, not sent.

## Request IDs, logging, health

Every request gets `X-Request-Id` (client-supplied or generated). Logs are
single-line JSON: timestamp, level, requestId, method, path, status,
durationMs. `GET /health` = process alive; `GET /ready` = process +
database mode reachable. Graceful shutdown on SIGTERM/SIGINT closes the
HTTP server and the pg pool.
