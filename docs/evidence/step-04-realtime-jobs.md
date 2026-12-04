# WorkSphere — Step 4: Real-time + Job Queues (Assessment 07)

Date: 2026-12-05. Environment: Node v24.22.1, npm 10.9.4, Python 3.12.3,
git 2.43.0. Branch: `feat/step-4-realtime` (from `feat/step-3-analytics`,
commit 723662e, CI green).
**No Docker, Postgres, or Redis in this VM** — the Postgres integration
suite is skipped locally and runs in GitHub Actions, as in Steps 2–3,
and the BullMQ + Redis path below is code-reviewed and unit-tested
through the shared `JobQueue` interface, not run against a live Redis
here (see "Known limitations").

Step 4 closes the gap from Step 3: nothing pushed changes to the
browser, and notifications were recorded but never produced by a real
queue. The API now broadcasts task/comment/project changes over
Socket.IO the moment the REST call succeeds, and every notification is
produced by a job queue with a stable idempotency key, retries, and a
dead-letter path. Email is explicitly **not** built — that is
Assessment 08.

## What was built

### 1. Socket.IO realtime — `backend/src/realtime.ts`, `backend/src/index.ts`

One Socket.IO server shares the HTTP server with the REST API
(`index.ts`: `createServer(app)` + `attachRealtime(server, store)`),
so there is no second port to run or proxy.

**Auth.** The handshake carries the same 15-minute JWT access token
the REST API uses, in `auth: { token }`, verified with the same secret
(`middleware/auth.ts`). A missing or invalid token fails the handshake
with a `connect_error` on the client — no room is ever joined
anonymously.

**Rooms.** Clients join with `join-project { projectId }` or
`join-org { orgId }`. Both check membership first (the project's
organisation, or the org itself); non-members get a `join-error`
event (`{ success: false, error: { code, message } }`, same shape as
REST errors) and never join the room. A successful join answers the
optional acknowledgement with `{ success: true, data: { room } }`.
Rooms are left automatically on disconnect. Room names are
`project:<projectId>` and `org:<orgId>`.

**Events.** The REST routes emit best-effort (a realtime failure never
fails the request) via `getRealtime()`:

| Event | Emitted when | Room |
|---|---|---|
| `task:created` | `POST /projects/:id/tasks` | `project:<projectId>` |
| `task:updated` | `PATCH /tasks/:id` | `project:<projectId>` |
| `task:deleted` | `DELETE /tasks/:id` | `project:<projectId>` |
| `comment:added` | `POST /tasks/:id/comments` | `project:<projectId>` |
| `project:updated` | `PATCH /organizations/:orgId/projects/:projectId` | `project:<projectId>` |

Every event carries a `RealtimePayload`:
`{ organizationId, projectId, taskId?, actorId, version?, at }` —
`taskId` only for task/comment events, `version` (the task version
after the change) only for task events, `at` an ISO timestamp.
`createApp` accepts an `options.realtime` emitter, so tests pass a
recording fake and no socket server is needed to test the routes; with
no server attached the emitter is a no-op.

### 2. Job queues — `backend/src/jobs/queues.ts`, `handlers.ts`, `routes/jobs.ts`

Two queues, `notifications` (task created/updated, comments) and
`reminders` (task due soon). One `JobQueue` interface is implemented
twice, and `createJobQueue(store)` picks the implementation:

| | BullMQQueue | InMemoryQueue |
|---|---|---|
| Used when | `REDIS_URL` is set | `REDIS_URL` is unset (dev/test) |
| Storage | Real Redis-backed BullMQ queues | In-process `Map`, timers |
| Durable / shared | Yes — survives process restarts, shared between API and worker | No — jobs are lost on process restart, not shared between processes |
| Workers | BullMQ `Worker` per queue, concurrency 5, created by the queue itself | `setTimeout`-driven, same handler map |
| Retries | `attempts: 3`, exponential backoff (base delay 1 s) | `attempts: 3`, exponential backoff (base delay 50 ms, so tests run fast) |
| Dead-letter | Real `dead_letter` queue: after the last attempt the job is copied there with queue, job id, name, data, reason, attempts | The job stays in the failed list (visible via `GET /jobs`) and a `Job dead-lettered` JSON line is logged; no separate durable store |

**Which jobs exist.** `backend/src/routes/projects.ts` enqueues,
fire-and-forget (an enqueue failure is logged, never fails the
request that triggered the event):

- Task created with an assignee → `notification` job, event
  `task_created`, recipient the assignee.
- Task created due within 24 h → `reminder` job on the `reminders`
  queue, delayed until the end of the due day.
- Task updated → `notification`, event `task_updated`, recipient the
  assignee (or the previous assignee when the assignee changed — the
  two recipients are two different jobs).
- Comment added → `notification`, event `comment_added`, recipient
  the assignee.

**Handlers** (`jobs/handlers.ts`). Both job names funnel into the
same idempotent store: a `notification` or `reminder` job creates one
in-app notification record (`notifications` table, migration 001;
`Notification` / `NewNotification` in `db/types.ts`). The type is
derived from the event: `task_created` → `task_assigned`,
`task_updated` → `task_updated`, `comment_added` → `comment`,
`task_due_soon` → `reminder`. No email is sent — the handler only
stores the record. There is no REST endpoint or UI to list
notifications yet; they are read through the store / the database.

**Idempotency keys (capstone rule).** Every job carries a stable,
deterministic key, used as the BullMQ `jobId` and stored on the
notification row:

- notifications: `notif:task:<taskId>:v<version>:<event>:<recipientId>`
- reminders: `reminder:task:<taskId>`

The version is part of the key, so two successive updates to the same
task are two different jobs, while the same event enqueued twice (or
a job processed twice) is one. Dedup happens at three layers:
(1) `enqueue` returns `{ deduped: true }` when the id already exists;
(2) the handler checks `listNotificationsForUser` for the same
`idempotencyKey` before writing and skips duplicates;
(3) `storeNotification` itself checks again before inserting. The
Postgres check is `WHERE user_id=$1 AND payload->>'idempotencyKey'=$2`
(the key lives in the JSONB `payload`; there is no unique constraint
on it — see "Known limitations").

**Retry / backoff / dead-letter.** A failing handler is retried up to
3 attempts with exponential backoff, then marked failed. Failed jobs
stay visible and can be re-queued by hand (below). With BullMQ the
exhausted job is also copied to the `dead_letter` queue.

**Worker restart behaviour.** With BullMQ, a worker that crashes
mid-job leaves the job `active` with its lock unrenewed; BullMQ's
built-in stalled-job detection (default 30 s lock) requeues it, so it
is retried instead of lost. Restarting the standalone worker or the
API process therefore resumes processing from Redis — nothing needs
manual recovery beyond the failed list. With the in-memory queue,
restarting the process loses every waiting/delayed job (including
delayed reminders): that queue is dev-only and this is by design, not
a bug to fix in place.

**Jobs admin routes** (`routes/jobs.ts`, mounted under
`/api/v1/organizations` with the API rate limiter; errors use the
standard `{ success: false, error: { code, message } }` shape):

| Endpoint | Roles | Returns |
|---|---|---|
| `GET /api/v1/organizations/:orgId/jobs` | platform_admin, org_owner, project_manager | `{ queues: { notifications, reminders }, failed: { notifications, reminders } }` — counts are `{ waiting, active, completed, failed, delayed }`, failed jobs are `{ id, name, attemptsMade, failedReason, state }` |
| `POST /api/v1/organizations/:orgId/jobs/:jobId/retry` | platform_admin, org_owner | `{ retried: true, jobId, queue }`. Body may name the queue (`{ queue: "notifications" \| "reminders" }`, default `notifications`). A job that is not failed, or not in that queue, returns 404 `NOT_FOUND`. Unknown queue name returns 400. |

Unauthenticated requests get 401; non-members and wrong roles get
403. A queue failure (for example Redis unreachable while BullMQ is
in use) surfaces as 500 `INTERNAL_ERROR` through the shared error
handler, not 503.

### 3. Worker — `backend/src/worker.ts`

`npm run worker` (`node dist/worker.js`, also the `worker` service in
`docker-compose.yml`) builds the queue with `createJobQueue(store)` —
the same handlers as the API — logs the queue counts, and runs until
SIGTERM/SIGINT, closing the queue and the store on shutdown. Without
`REDIS_URL` it logs once and exits cleanly; it never fakes delivery.
Note the API process itself also runs BullMQ workers when `REDIS_URL`
is set (the `BullMQQueue` constructor creates them), so jobs are
processed even without the standalone worker — the worker process
exists so delivery can scale independently of the API.

### 4. Frontend live updates — `frontend/app/(app)/projects/[id]/page.tsx`

`socket.io-client` ^4.8.4 (matching the API's `socket.io` ^4.8.4).
The project page connects to the API origin (`API_ORIGIN`, exported
from `lib/api.ts` — `NEXT_PUBLIC_API_URL` without the `/api/v1`
suffix) with the access token from localStorage (the same token
`apiFetch` uses), in `auth: { token }`. On connect it emits
`join-project { projectId }`. On `task:created` / `task:updated` /
`task:deleted` it re-fetches the task list (simplest correct
behaviour — the server stays the source of truth) and shows a short
notice ("Task updated — refreshing…", cleared after 4 s). A deleted
task that was open in the detail panel closes that panel. A
`comment:added` for the open task reloads its detail; a
`project:updated` re-fetches the project. A status pill next to the
title shows **Live** (green) when connected, **Connecting…** (amber)
while connecting, and **Offline** (grey) when disconnected or the
server is unreachable. Reconnects use the socket.io-client defaults;
only the indicator reflects the state. The socket is best-effort: if
the realtime server is unreachable the page works exactly as before
via normal fetching — it never crashes and never blocks loading. The
Analytics section from Step 3 is untouched.

## How to run (no Docker)

```bash
# Terminal 1 — API (port 4000)
cd backend && npm install && npm run dev
# Terminal 2 — Worker (only does work when REDIS_URL is set)
cd backend && REDIS_URL=redis://localhost:6379 npm run worker
# Without Redis the worker logs "no REDIS_URL, nothing to process" and exits;
# the API then uses the in-memory queue and processes jobs in-process.
# Terminal 3 — Frontend (port 3000)
cd frontend && npm install && npm run dev
```

**See a live update:** open the same project page in two browser
windows (logged in as members of the org). In one window add a task
(or edit one via the API); the other window shows "Task created —
refreshing…" and the task list updates without a reload. The Live
pill reads "Live" in both windows.

**See a job:** create a task with an assignee, then as an org owner
or project manager call
`GET /api/v1/organizations/:orgId/jobs` — `queues.notifications`
shows the completed count going up. A failed job appears under
`failed.notifications` and can be re-queued with
`POST /api/v1/organizations/:orgId/jobs/:jobId/retry`.

## Test results

| Suite | Command | Result |
|---|---|---|
| Backend | `cd backend && npm test` | **6 suites passed, 39 passed / 4 skipped, 43 total** (was 28/4 in Step 3; +7 new `jobs.test.ts` tests and +4 new `realtime.test.ts` tests) |
| Backend typecheck | `cd backend && npx tsc --noEmit` | Clean |
| Frontend typecheck | `cd frontend && npx tsc --noEmit` | Clean |
| Frontend build | `cd frontend && npm run build` | Compiled, **7 routes** (same as Step 3; `/projects/[id]` is 17.8 kB / 105 kB first load) |
| OpenAPI | `python3 -c "yaml.safe_load(open('openapi/openapi.yaml'))"` | Parses, v0.4.0, 20 paths |
| Frontend `npm ci` (isolated) | Copy `frontend/package.json` + `frontend/package-lock.json` to a temp dir, `npm ci --ignore-scripts` | Passes, `socket.io-client` 4.8.4 installed |

New backend tests: `jobs.test.ts` (7) — enqueueing the same jobId
twice processes the job exactly once; a handler failing twice then
succeeding is retried, an always-failing handler ends up failed after
3 attempts; the same notification job processed twice creates exactly
one notification record; POST retry re-queues a failed job and it
then succeeds; 401/403 on the jobs endpoints (including a plain
member); a task due today enqueues a delayed reminder job; the
capstone test — two successive updates enqueue at most one
notification per version/event, no duplicates on retry/redelivery.
`realtime.test.ts` (4) — a member in a project room receives
`task:updated` on REST PATCH, and `task:created` on task creation; a
socket without a token is rejected; a non-member cannot join the
project room and receives nothing. These run against a real HTTP
server with a real socket.io client (in-process, no Redis) — that is
the live check for the realtime path in this VM.

The 4 skipped backend tests are the Postgres integration suite
(`backend/tests/postgres.test.ts`): they run only when `DATABASE_URL`
is set. In CI the `postgres-integration` job starts a postgres:16
service container and sets it, so the suite applies migrations 001 +
002 and the seed and exercises the PostgresStore against a real
database.

## Known limitations

- **No email yet (Assessment 08).** Jobs store in-app notification
  records only. The handler return and the old worker log line saying
  "email provider not yet integrated" are gone from the new worker,
  but nothing in Step 4 sends an email, and there is no REST endpoint
  or UI to list the stored notifications yet — they are visible
  through the store / the `notifications` table.
- **In-memory queue loses jobs on restart.** Without `REDIS_URL` all
  waiting and delayed jobs (including due-soon reminders) vanish when
  the API process restarts. Dev-only by design; production must set
  `REDIS_URL`.
- **BullMQ + Redis path is code-reviewed only, not live-tested here.**
  There is no Redis in this VM, so no test or smoke test in this
  report ran against a real Redis. The BullMQ implementation is
  exercised only through the shared `JobQueue` interface (the
  in-memory tests) and by reading the code. Run it against a real
  Redis before relying on it.
- **Postgres notification dedup has a race window.** `storeNotification`
  checks for an existing `idempotencyKey` and then inserts, but there
  is no unique constraint on `payload->>'idempotencyKey'`, so two
  concurrent inserts of the same key could both succeed. The
  in-memory store dedups synchronously, so it does not have this
  window. A unique index (or a dedicated column) is a later step.
- **Single-process realtime.** Socket.IO runs with the default
  in-memory adapter, so events only reach sockets connected to the
  same API process. A multi-process deployment needs the Redis
  adapter (`@socket.io/redis-adapter`) before events fan out across
  processes.
- **Frontend live section verified by build/typecheck, not a live
  browser check.** The page compiles and typechecks, and the server
  side of the same flow is covered by `realtime.test.ts` with a real
  socket client, but nobody has watched the Live pill flip to green
  in a browser in this VM. The socket code is defensive (best-effort,
  defaults kept), so a failure there degrades to normal fetching.
- **Jobs endpoints return 500, not 503, on queue failure.** The
  agreed contract said 503, but the code has no 503 path for jobs —
  an unexpected queue error goes through the shared error handler as
  500 `INTERNAL_ERROR`. The OpenAPI spec documents the real codes.
- **Reminder coverage is narrow.** A reminder is only enqueued when
  a task is *created* due within 24 h. There is no sweeper that finds
  tasks becoming due later, and updating a task does not enqueue a
  reminder; a task created due in a week gets no reminder unless it is
  deleted and re-created inside the 24 h window.
