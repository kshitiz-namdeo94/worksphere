# WorkSphere — Step 3: Analytics (Assessments 05, 06)

Date: 2026-12-05. Environment: Node v24.22.1, npm 10.9.4, Python 3.12.3,
git 2.43.0. Branch: `feat/step-3-analytics` (from `feat/step-2-api`,
commit ac597c2, CI green).
**No Docker, Postgres, or Redis in this VM** — the Postgres integration
suite is skipped locally and runs in GitHub Actions, as in Step 2.

Step 3 closes the main gap from Steps 1–2: the FastAPI analytics service
existed but was isolated — nothing called it, it had no tenant check,
and the frontend never showed its numbers. It now has a delivery
endpoint, a real CLI and benchmark, and is wired into the Node API
behind the same auth + tenant checks as everything else.

## What was built

### 1. Python processing (Assessment 05) — `analytics/app/processing.py`

`compute_metrics` keeps every existing key and the existing sample
expectations (sample.csv: total 5, done 2, overdue 1, completion 0.4)
and adds:

- `by_assignee_detail`: per assignee `{total, done, completion_rate}`
  (the old `by_assignee` counts key is unchanged).
- `overdue_tasks_list`: `[{id, title, assignee, due_date}]` for every
  overdue row, so overdue work is identified, not just counted.
- Status validation: only `todo/in_progress/in_review/done/blocked`
  are valid. A row with an unknown status counts as `invalid_rows`
  and is not counted as a task or in `by_status`.

**CLI** — a human can now run it directly:

```bash
cd analytics
python -m app.processing tests/fixtures/sample.csv report.json --reference-date 2026-12-03
# Wrote report.json (json): 5 tasks, 2 done, 1 overdue, 0 invalid rows, completion rate 0.4
```

Format follows the output extension (`.json` or `.csv`).
A sample report generated this way is committed at
`analytics/tests/fixtures/sample-report.json`.

**Benchmark** — `analytics/app/benchmark.py`, runnable as
`python -m app.benchmark` (or `python analytics/benchmark.py` from
the repo root). It generates 100,000 synthetic rows in a temp file,
streams them through `read_csv_rows` + `compute_metrics`, and reports
throughput and peak memory. Measured in this VM (two runs):

| Run | Rows | Elapsed | Throughput | Peak memory |
|---|---|---|---|---|
| 1 | 100,000 | 0.70 s | 142,784 rows/sec | 35.4 MB |
| 2 | 100,000 | 0.64 s | 155,908 rows/sec | 35.6 MB |

Peak memory is flat at the ~35 MB interpreter baseline: rows are
streamed one at a time and the file is never loaded into memory.
A pytest benchmark test runs the same path on 10,000 generated rows
and asserts it completes quickly and the generator yields
incrementally.

### 2. FastAPI analytics (Assessment 06) — `analytics/app/main.py`

New endpoint `POST /api/v1/analytics/delivery` (same `X-Service-Key`
auth and `AnalyticsRequest` payload as the other endpoints). From the
same task list it returns:

| Field | Meaning |
|---|---|
| `total`, `completed` | Task counts |
| `on_time`, `late`, `on_time_rate` | Completed tasks with `completed_at <= due_date` vs after it |
| `throughput.last_7_days`, `throughput.last_28_days` | Completed tasks whose `completed_at` is within 7 / 28 days before `reference_date` |
| `average_days`, `median_days` | Cycle time for completed tasks (null when none) |

An empty task list returns zeros/nulls, not an error. A done task
without `completed_at` counts as completed but not on-time/late, and
is excluded from cycle time and throughput.

### 3. Node wiring — the main gap

**Client** — `backend/src/services/analytics.ts`. `createAnalyticsClient()`
POSTs `{tasks, reference_date}` to the FastAPI service with
`X-Service-Key` from `config.serviceApiKey`, base URL from the new
`config.analyticsUrl` (`ANALYTICS_URL`, default
`http://localhost:8000`), 5 s timeout via `AbortController`. Any
failure — key unset, unreachable, timeout, non-2xx — becomes
`ApiError(503, 'ANALYTICS_UNAVAILABLE')`. The client contract is
`AnalyticsClient.fetchAnalytics(kind, tasks, referenceDate)` and
returns the FastAPI `data` payload (envelope unwrapped).

**Routes** — `backend/src/routes/analytics.ts`, mounted in
`createApp` under `/api/v1/organizations` with the API rate limiter:

| Endpoint | |
|---|---|
| `GET /api/v1/organizations/:orgId/analytics/project-health` | |
| `GET /api/v1/organizations/:orgId/analytics/workload` | |
| `GET /api/v1/organizations/:orgId/analytics/cycle-time` | |
| `GET /api/v1/organizations/:orgId/analytics/delivery` | |

Each route: JWT auth, then a tenant check — the caller must be a
member of the org (non-member 403 `FORBIDDEN`, nonexistent org 404
`NOT_FOUND`; auditor is allowed, these are reads). Tasks are gathered
with `store.listProjects(orgId)` + `store.listTasks(project.id)` per
project, so only that org's tasks are ever sent, and mapped to the
FastAPI shape `{id, title, status, assignee, due_date, created_at,
completed_at}`. When the analytics service cannot serve a request the
route returns `503 {success:false, error:{code:'ANALYTICS_UNAVAILABLE',
message:'Analytics service is unavailable'}}` — never a stack trace.

**Testability** — `createApp(store, options)` accepts
`options.analyticsClient`, so tests pass a fake client (recording
what it received, or throwing) with no live FastAPI service.

### 4. Frontend

The project detail page (`frontend/app/(app)/projects/[id]/page.tsx`)
has an Analytics section (same card style as the task-detail section).
Once the project loads it fetches all four endpoints in parallel and
shows: health label + completion % + overdue count; workload per
assignee (total/done/overdue); cycle time (average/median days, count,
"No completed tasks yet" when empty); delivery (on-time %, completed,
late, throughput last 7/28 days). Loading, empty, and error states
are handled; on 503 it says analytics is unavailable and the rest of
the page keeps working. Null cycle-time values render as "—".

### 5. Docs

- `openapi/openapi.yaml` v0.3.0: the four Node analytics endpoints
  (auth, tenant, 401/403/404/429/503 notes), the FastAPI delivery
  endpoint, and `ProjectHealth` / `Workload` / `CycleTime` /
  `Delivery` / `TaskInput` schemas.
- README status + tests sections updated for Step 3.

## How to run (no Docker)

```bash
# Terminal 1 — API (port 4000)
cd backend && npm install && npm run dev
# Terminal 2 — Analytics (port 8000)
cd analytics && python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
SERVICE_API_KEY=<redacted>
# Terminal 3 — Frontend (port 3000)
cd frontend && npm install && npm run dev
# Python CLI / benchmark (from analytics/)
python -m app.processing tests/fixtures/sample.csv report.json --reference-date 2026-12-03
python -m app.benchmark
```

The API needs `SERVICE_API_KEY` set to the same value as the
analytics service, otherwise its analytics endpoints return 503
`ANALYTICS_UNAVAILABLE`. `ANALYTICS_URL` overrides the default
`http://localhost:8000`.

## Test results

| Suite | Command | Result |
|---|---|---|
| Backend | `cd backend && npm test` | **4 suites passed, 28 passed / 4 skipped, 32 total** (was 23/4 in Step 2; +5 new `analytics.test.ts` tests: happy path via fake client, 401, 403 non-member, 503 on client failure, tenant isolation + `completed_at` mapping) |
| Backend typecheck | `cd backend && npx tsc --noEmit` | Clean |
| Python | `cd analytics && python3 -m pytest -q` | **20 passed** (was 10; +4 processing tests, +6 delivery tests) |
| Frontend typecheck | `cd frontend && npx tsc --noEmit` | Clean |
| Frontend build | `cd frontend && npm run build` | Compiled, **7 routes** (only pre-existing ESLint warning on `dashboard/page.tsx`, untouched) |

## Live smoke test (verified by hand, not just unit tests)

With the FastAPI service on :8000 and the Node API on :4001, both
with the same service key: register → org → project → 2 tasks (one
marked done, one open and overdue). Then:

- `GET /organizations/:orgId/analytics/project-health` →
  `{total_tasks: 2, done_tasks: 1, overdue_tasks: 1, completion_rate: 0.5, health: "critical"}`
- `workload` → unassigned `{total: 2, done: 1, overdue: 1}`
- `cycle-time` → `{count: 1, average_days: 0, median_days: 0}` (created
  and completed the same day — see limitations)
- `delivery` → `{total: 2, completed: 1, on_time: 0, late: 1,
  on_time_rate: 0, throughput: {last_7_days: 1, last_28_days: 1}}`
  (the done task was due 2026-12-01 and completed 2026-12-04, so it
  is correctly late)
- No token → 401; a user from another org → 403.
- With the analytics service stopped, `delivery` → **503**
  `{success:false, error:{code:'ANALYTICS_UNAVAILABLE',
  message:'Analytics service is unavailable'}}`.

## Known limitations

- **No `completed_at` in the DB yet.** The store `Task` has no
  completed timestamp, so done tasks use `updatedAt` (date part) as a
  proxy for `completed_at`. A task completed days ago but edited
  since will report a wrong cycle time. A real `completed_at` column
  is a later step.
- **The analytics service must be running** for the Node endpoints;
  otherwise they return 503 (by design — the API never crashes, it
  reports unavailable).
- **No real-time yet** — analytics are computed on demand per request
  (Assessment 07), and there is no caching; every request re-posts
  the org's tasks to FastAPI.
- Benchmark numbers are from this VM; they will differ on other
  hardware, but the flat ~35 MB memory is the point, not the exact
  rows/sec.
