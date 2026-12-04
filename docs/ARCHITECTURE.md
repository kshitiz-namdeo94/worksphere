# WorkSphere Architecture — Step 6

## Services and boundaries

| Service | Owns | Does NOT own |
|---|---|---|
| Next.js frontend (`frontend/`, :3000) | UI, routing, role-specific layouts, form validation (client-side only, for UX) | Business rules, auth decisions, data |
| Express API (`backend/`, :4000) | Organisations, users, memberships, invitations, projects, milestones, tasks, comments, attachments metadata, activity/audit, auth (JWT + refresh rotation + revocation), tenant checks | Analytics computation, heavy CSV processing |
| FastAPI analytics (`analytics/`, :8000) | Project health, workload, cycle-time analytics; streaming CSV processing (Assessment 05/06) | Authoritative business data — it receives task data as input and returns computed metrics only |
| PostgreSQL 16 (`db`) | System of record — all entities in `db/migrations/001_init.sql` | Cache, jobs |
| Redis 7 (`redis`) | BullMQ job queues (`notifications`, `reminders`) and the `dead_letter` queue | Authoritative data |
| Worker (`worker` service) | Background jobs: notification and reminder handlers, storing in-app notification records (`npm run worker`; exits cleanly without `REDIS_URL`) | HTTP requests, email (Assessment 08) |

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
- **No real-time gap any more:** Socket.IO live updates and BullMQ
  workers are Assessment 07 (Step 4). Notifications are recorded in
  the `notifications` table and stored by job handlers, not sent —
  email delivery is Assessment 08.

## Real-time (Step 4)

One Socket.IO server shares the HTTP server with the REST API
(`backend/src/realtime.ts`, attached in `index.ts`), so there is no
second port. Clients authenticate with the same JWT access token as
the REST API, in the handshake `auth: { token }`. After connecting
they join `org:<orgId>` / `project:<projectId>` rooms via `join-org` /
`join-project`, each guarded by a membership check — non-members get a
`join-error` and never join. REST routes emit best-effort through the
module-level emitter (`getRealtime()`; a no-op when no socket server
is attached, and overridable in tests): `task:created`,
`task:updated`, `task:deleted`, `comment:added`, `project:updated`,
each carrying `{ organizationId, projectId, taskId?, actorId,
version?, at }`. The project page (`socket.io-client`) joins its
project room, re-fetches the task list on task events, and shows a
Live/Connecting/Offline indicator; the socket is best-effort, so the
page keeps working via normal fetching when realtime is unreachable.
Single-process only: the default in-memory adapter means events reach
only sockets on the same process — a multi-process deployment needs
the Redis adapter (`@socket.io/redis-adapter`).

## Background jobs (Step 4)

Two queues, `notifications` and `reminders`
(`backend/src/jobs/queues.ts`), behind one `JobQueue` interface with
two implementations picked by `createJobQueue(store)`: `BullMQQueue`
when `REDIS_URL` is set (real Redis queues, 3 attempts, exponential
backoff, a `dead_letter` queue, workers with concurrency 5 created by
the queue itself) and `InMemoryQueue` otherwise (same dedup/retry
semantics in-process, dev/test only — jobs are lost on restart and
never shared between processes). Handlers (`jobs/handlers.ts`) store
one in-app notification record per job in the `notifications` table;
no email is sent. Every job carries a deterministic idempotency key
(`notif:task:<taskId>:v<version>:<event>:<recipientId>`,
`reminder:task:<taskId>`) used as the BullMQ job id and stored on the
notification row, and both the handler and `storeNotification` check
it before writing, so a retried or re-enqueued event never creates a
duplicate notification. Enqueueing is fire-and-forget from the routes
— a queue failure is logged, never fails the request. The standalone
worker (`backend/src/worker.ts`, `npm run worker`) runs the same queue
and handlers; the API process also runs BullMQ workers when
`REDIS_URL` is set, so jobs are processed even without it. Queue
status and manual retries: `GET /organizations/:orgId/jobs` and
`POST /organizations/:orgId/jobs/:jobId/retry` (`routes/jobs.ts`).
Full detail, including restart behaviour and limits, is in
`docs/evidence/step-04-realtime-jobs.md`.

## Integrations (Step 5, Assessment 08)

Every integration has two modes — a real provider path when credentials
are set, and an honestly-labelled local/dev path when they are not.
Nothing fakes delivery or payment. Secrets live only in environment
variables (see `.env.example` for placeholder names); no secret is ever
committed, logged, or returned to a client except a webhook secret
returned once at creation.

| Integration | Module | Real path | Dev path |
|---|---|---|---|
| Email | `backend/src/integrations/email.ts` | SMTP (nodemailer) when `SMTP_HOST`/`SMTP_USER`/`SMTP_PASS` are set | Log/outbox mode: recorded in `email_outbox` with `mode: 'log'`, `delivered: false` |
| Storage | `backend/src/integrations/storage.ts` | S3 when `S3_BUCKET` + AWS keys are set | Local files under `STORAGE_DIR` (default `./storage`, gitignored) |
| Outbound webhooks | `backend/src/routes/webhooks.ts` | HMAC-SHA256 signed POSTs (`X-WorkSphere-Signature`, `X-WorkSphere-Event-Id`) to subscriber URLs | — (no provider; undeliverable URLs fail and are logged) |
| Inbound webhooks | `backend/src/routes/webhooks.ts` | HMAC verified against `WEBHOOK_INBOUND_SECRET`; replayed ids deduped | 503 `WEBHOOK_NOT_CONFIGURED` without the secret |
| Billing (Stripe) | `backend/src/integrations/billing.ts`, `backend/src/routes/billing.ts` | **Test mode only**: Checkout sessions + signature-verified webhooks; price id from `STRIPE_PRO_PRICE_ID` | 503 `BILLING_NOT_CONFIGURED`; subscription endpoint still answers `free`/`none` |

**Raw bodies.** HMAC verification needs the exact bytes, so
`POST /api/v1/webhooks/incoming` and `POST /api/v1/webhooks/stripe`
are parsed with `express.raw()` BEFORE the global `express.json()` in
`app.ts` (body-parser marks the request parsed, so `express.json()`
skips it and `req.body` stays a Buffer). Mounting order matters — the
raw mounts must not move below `express.json()`. The Stripe handler
(`stripeWebhookHandler` in `routes/billing.ts`) is mounted as a plain
`app.post`, not through the JWT billing router.

**Idempotency.** Stripe events are recorded in `stripe_events`
(migration 003) before being applied; a replayed event id returns
`{ deduped: true }`. Inbound webhook events are deduped the same way
(`inbound_events`). A checkout never upgrades an org by itself — the
plan only becomes `pro` when a verified `checkout.session.completed`
webhook is applied.

**No calendar integration.** Deliberately not built; the outbound
webhook path is the calendar-adjacent integration (subscribe to task
events and create calendar entries in the receiving system).

## Environments and Docker (Step 6, Assessment 09)

Three compose files, one base stack. `docker-compose.yml` is the full
stack (db, redis, api, worker, analytics, web) with production images
(compiled `dist/`, `NODE_ENV=production`), healthchecks on every
service except the worker, named volumes (`pgdata`, `redisdata`,
`storage_data`), and a single `internal` network — only api (4000),
analytics (8000), and web (3000) publish ports; Postgres and Redis
never reach the host. `docker-compose.override.yml` is auto-loaded by
plain `docker compose up` and switches the app services to live-reload
dev mode (api/worker `tsx watch`, web `next dev`, analytics
`uvicorn --reload`, source bind-mounted). `docker-compose.prod.yml`
(explicit `-f` only) adds `restart: unless-stopped` and documented
resource limits. All images are pinned by exact tag
(`node:20-alpine`, `python:3.12-slim`, `postgres:16-alpine`,
`redis:7-alpine`) with manifest digests recorded as comments in the
Dockerfiles/compose file; no `latest` anywhere. Per-service
`.dockerignore` files keep `node_modules`, `.next`, `.venv`, `.env`,
and tests out of the build contexts. Local attachment storage lives
in the named `storage_data` volume (`STORAGE_DIR=/app/storage` on api
+ worker); S3 is the durable path.

The worker has no HTTP endpoint, so it has no healthcheck — none is
invented. Its health is observed via structured logs and queue counts
on `GET /organizations/:orgId/jobs`. What a real production deploy
still needs (Assessment 14, not built here): HTTPS/reverse proxy,
managed secrets, verified backups, monitoring/alerting. Full audit
table, digests, and the honest list of what was never run without
Docker: `docs/evidence/step-06-docker.md`.

## Request IDs, logging, health

Every request gets `X-Request-Id` (client-supplied or generated). Logs are
single-line JSON: timestamp, level, requestId, method, path, status,
durationMs. `GET /health` = process alive; `GET /ready` = process +
database mode reachable. Graceful shutdown on SIGTERM/SIGINT closes the
HTTP server and the pg pool.
