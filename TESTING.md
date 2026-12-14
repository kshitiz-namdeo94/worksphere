# WorkSphere — Testing strategy (Assessment 12)

The testing pyramid for this project: a wide base of fast unit/API tests,
a smaller layer of component tests, a thin layer of database integration
tests, and a handful of end-to-end tests in a real browser. Every layer
runs in CI on every push; the full job map is in `README.md` ("CI").

## The layers

| Layer | Where | What it covers | How to run |
|---|---|---|---|
| Backend unit + API tests | `backend/tests/` (Jest + Supertest, in-memory store) | Auth, tenant isolation, optimistic locking, search/filter/sort, attachments, rate limiting, refresh-token reuse, role checks, analytics proxy, jobs (dedup/retries/dead-letter), realtime (socket auth/rooms/events), email/storage, webhooks (HMAC + dedup), billing (503 when unconfigured, Stripe webhook verify + dedup) | `cd backend && npm test` |
| Backend coverage | Same suite with `--coverage` | Thresholds in `backend/jest.config.js` (statements 65, branches 45, functions 60, lines 65) — set just below the measured numbers, so the suite must not regress | `cd backend && npm run test:coverage` |
| Python tests | `analytics/tests/` (pytest) | Streaming CSV processor (generator, metrics, bad rows), FastAPI analytics endpoints (health/workload/cycle-time/delivery), auth (401/503), validation (422) | `cd analytics && python -m pytest -q --cov=app --cov-report=term` |
| Frontend component tests | `frontend/__tests__/` (Jest + React Testing Library, via `next/jest`) | Login form (validation + submit + failed login), TaskCard, project page Analytics section (loading/numbers/friendly 503 error), Live indicator (Connecting/Live/Offline), task edit (save with version + stale-409 message), task delete | `cd frontend && npm test` |
| Postgres integration tests | `backend/tests/postgres.test.ts` | Against a real postgres:16: migrations 001 + 002 + 003, seed data, full store flow, optimistic locking, refresh-token family revocation, HTTP smoke test, Step 5 store methods | Skipped locally without `DATABASE_URL`; run in CI (`postgres-integration` job) |
| End-to-end tests | `e2e/` (Playwright, Chromium) | Full journey in a real browser: register → organisation → project → task → edit task → analytics loads; plus wrong-password sign-in and signed-out redirect. Starts the API (in-memory), analytics service and frontend itself | `cd e2e && npx playwright test` (see `e2e/README.md`) |

## Results measured 2026-12-05 (Step 8, local runs)

| Suite | Result | Coverage |
|---|---|---|
| Backend `npm test` | 64 passed, 5 skipped, 69 total | statements 68.40%, branches 49.29%, functions 63.85%, lines 68.40% |
| Python `pytest` | 20 passed | 82% (app/main.py 97%, app/processing.py 74%, app/benchmark.py 72%) |
| Frontend `npm test` | 16 passed | statements 57.94%, branches 45.34%, functions 44.04%, lines 64.70% |
| Playwright `npx playwright test` | 3 passed | — (browser tests; coverage is not collected for them) |

The 5 skipped backend tests are the Postgres integration suite — they
need a real database and run in CI. Coverage is reported, not chased:
the thresholds are floors against regression, not targets to game.
Uncovered code is mostly the production-only paths (BullMQ/Redis queue,
S3/SMTP/Stripe providers, the Postgres store's error branches) that
cannot run without external services in this environment.

## Capstone regression tests

The domain challenge (page 11 of the handbook) — two users update the
same task at nearly the same time — is covered by three existing tests,
not by a single new one:

1. **No silent overwrites** — `backend/tests/api.test.ts`: creating a
   task, updating with the correct version (200, version bumps), then
   updating with a stale version returns **409 `STALE_TASK_VERSION`**.
   The same rule is exercised through the UI by the project-page edit
   form (`frontend/__tests__/project-page.test.tsx`): a 409 save shows
   "This task was changed by someone else" and does not apply the edit.
2. **Activity history is preserved** — the same API test posts a comment
   and asserts the organisation activity list is non-empty; the
   Postgres integration test runs the full store flow against a real
   database.
3. **No duplicate notifications when jobs retry** — `backend/tests/jobs.test.ts`:
   the same notification job processed twice creates exactly one
   notification record (idempotency-key dedup), and the same jobId
   enqueued twice is deduped by the queue.

## What is NOT covered here

- Visual/regression testing of the UI (no screenshot comparisons).
- Load/performance testing beyond the Step 3 CSV benchmark
  (`python -m app.benchmark`: 100k rows, ~150k rows/sec, ~35 MB peak).
- The BullMQ/Redis path, real SMTP/S3/Stripe, and the Postgres store
  methods are exercised only by unit tests with fakes — their first
  real run is in CI (Postgres) or on a machine with those services
  (Redis/SMTP/S3/Stripe). See each step's evidence report for the
  honest gaps.
