# WorkSphere — Step 8: Testing strategy (Assessment 12)

Date: 2026-12-05. Environment: Node v24.22.1, npm 10.9.4, Python 3.12.3,
git 2.43.0. Branch: `feat/step-8-testing` (from `feat/step-7-git-cicd`).
**No Docker, Postgres, or Redis in this VM** — the Postgres integration
suite is skipped locally and runs in GitHub Actions; Playwright ran
headless against the in-memory stack (see section 3).

## What was built

### 1. Frontend component tests (Jest + React Testing Library)

Runner: **Jest via `next/jest`** — Next.js 14 ships first-class Jest
support (SWC transform, no extra Babel/ts-jest config), and the backend
already uses Jest, so one runner and one set of conventions cover the
repo. Vitest was not needed and would have added a second toolchain for
no benefit. Config in `frontend/jest.config.js` (jsdom environment,
`setupFilesAfterEnv`, `@/` alias, tests under `__tests__/`), setup in
`frontend/jest.setup.js`, scripts `test` / `test:coverage` in
`frontend/package.json`.

Tests (`frontend/__tests__/`, 16 tests, all passing):

| File | Tests | What they cover |
|---|---|---|
| `login.test.tsx` | 6 | Renders email/password/submit; invalid email blocks submit (browser-native validation, enforced by jsdom); password input carries `minLength="8"` (jsdom does not enforce `minLength` — verified directly, so this is asserted as a constraint, not a blocked submit); submits with the entered email/password; failed login shows the error and does not navigate |
| `TaskCard.test.tsx` | 3 | Renders title/status/priority; shows the task version |
| `project-page.test.tsx` | 7 | Analytics section: loading state, then the numbers; friendly 503 error state with the rest of the page still working; Live indicator: Connecting → Live on connect → Offline on disconnect, Offline with no token; task delete (confirm → DELETE → removed from list); **task edit (new in Step 8)**: saves title + status with the task version, shows "Task updated."; stale 409 shows "This task was changed by someone else" and does not apply the edit |

All tests mock `lib/api`, `useAuth`, and `socket.io-client` — no test
hits a real server. No production behaviour was changed by the tests
except the task-edit form (section 4).

### 2. Playwright end-to-end tests

Standalone project in `e2e/` (own `package.json` + lockfile, isolated
from the root workspaces so its dependencies do not disturb the
workspace lockfiles). `e2e/playwright.config.ts` starts all three
services itself via `webServer` and waits for their health endpoints:
API on :4000 (in-memory store/queue — `DATABASE_URL=` and `REDIS_URL=`
empty, test-only JWT/service-key secrets), analytics on :8000 (the real
FastAPI service), frontend on :3000. One worker, serial execution,
Playwright auto-waiting, no flaky sleeps.

Tests (`e2e/tests/`, 3 tests, all passing locally):

| Test | What it does |
|---|---|
| `journey.spec.ts` — full journey | Register a new account → create an organisation → create a project → create a task → **edit the task** (title + status, saved with optimistic locking) → find the edited task via the search filter → reload → Analytics loads real numbers ("0 of 1 tasks done (0% complete)") |
| `auth.spec.ts` — wrong password | Sign in with a wrong password shows the error and stays on `/login` |
| `auth.spec.ts` — signed-out redirect | Opening `/dashboard` while signed out redirects to `/login` |

### 3. What the E2E work found (and fixed)

- **No task-edit UI existed.** The project page could create and delete
  tasks, and `PATCH /tasks/:id` with optimistic locking existed in the
  API, but there was no edit form in the UI. Step 8 added one to the
  selected-task section of the project page (title + status, sends the
  task's current version; a 409 shows the stale-version message instead
  of overwriting). Separate commit `ff9e0f8`; covered by the two new
  component tests above and by the journey's edit step.
- **Analytics goes stale after a task is created.** The Analytics
  section is fetched once when the project page loads, so right after
  creating a task it still shows the zero-task snapshot. The journey
  test reloads the page (what a user does to see fresh numbers) and then
  asserts. This is an app observation, not a test bug — a future step
  could refetch analytics when tasks change; it was deliberately not
  changed here.
- **Analytics webServer command.** The config first used plain `python3`
  for the analytics service, which has no uvicorn on a fresh checkout
  (only the project venv does). The command now prefers
  `analytics/.venv/bin/python` when it exists and falls back to
  `python3` (CI, where setup-python puts uvicorn on PATH).
- **Local Playwright install is partial.** `npx playwright install
  chromium --with-deps` could not finish in this VM: the headless-shell
  download failed twice with a TLS request timeout, and the apt
  system-deps step asked for an approval that timed out unanswered. The
  full Chromium build (414 MB) had already downloaded and runs fine, so
  the config uses `channel: 'chromium'` instead of the headless shell.
  In CI, `playwright install chromium --with-deps` installs both builds
  and the deps, so this is a VM-only workaround. One earlier full run
  also showed a trace-file teardown flake (`browserContext.close:
  ENOENT` writing a trace) that did not reproduce on re-run; the final
  run was 3 passed, 0 failed.

### 4. Coverage

Measured 2026-12-05 (see `TESTING.md` for the full table):

| Suite | Statements | Branches | Functions | Lines |
|---|---|---|---|---|
| Backend (`npm run test:coverage`) | 68.40% | 49.29% | 63.85% | 68.40% |
| Python (`pytest --cov=app`) | 82% total | — | — | — |
| Frontend (`npm run test:coverage`) | 57.94% | 45.34% | 44.04% | 64.70% |

Backend thresholds in `backend/jest.config.js` (statements 65,
branches 45, functions 60, lines 65) sit just below the measured
numbers and pass with the suite. Python coverage: `app/main.py` 97%,
`app/processing.py` 74%, `app/benchmark.py` 72% — `pytest-cov==7.1.0`
added to `analytics/requirements.txt` as a test dependency, and the
CI `python` job now runs `pytest -q --cov=app --cov-report=term`.
Frontend coverage is lower because `lib/api.ts` is mocked in every
test (its real code never runs) and the project page is only partly
covered; the login page and TaskCard are at 100% statements.

Uncovered code is mostly the production-only paths (BullMQ/Redis queue,
S3/SMTP/Stripe providers, Postgres store error branches) that cannot
run without external services here. Coverage is reported as a floor
against regression, not chased as a target.

### 5. CI

Two new jobs in `.github/workflows/ci.yml` (10 jobs total):

| Job | Command |
|---|---|
| `frontend-tests` | `npm ci` (root) then `npm --workspace frontend run test` |
| `e2e` | `npm ci` in `e2e/`, `npx playwright install chromium --with-deps`, `pip install -r analytics/requirements.txt`, `npm ci` (root), `npx playwright test` — no Postgres/Redis service needed |

Both were run locally with the exact commands CI uses (frontend tests
16 passed; E2E 3 passed). The `python` job now reports coverage. No
existing job changed behaviour.

## How to run (no Docker)

```bash
cd backend && npm test                 # 64 passed, 5 skipped
cd backend && npm run test:coverage    # same suite + coverage thresholds
cd analytics && python -m pytest -q --cov=app --cov-report=term   # 20 passed, 82%
cd frontend && npm test                # 16 passed
cd frontend && npm run test:coverage   # coverage report
cd e2e && npx playwright test          # 3 passed, starts all three services itself
# E2E first time only: cd e2e && npx playwright install chromium --with-deps
# (needs the analytics venv for local runs: cd analytics && python -m venv .venv && .venv/bin/pip install -r requirements.txt)
```

## Test results (all passing, run 2026-12-05)

| Suite | Result |
|---|---|
| Backend `npx tsc --noEmit` | clean (0 errors) |
| Backend `npm test` (Jest + Supertest) | **64 passed, 5 skipped, 69 total** — unchanged from Step 7 |
| Backend `npm run test:coverage` | Same 64/5, thresholds pass (68.40/49.29/63.85/68.40 vs 65/45/60/65) |
| Analytics `python -m pytest -q --cov=app` | **20 passed, 82% coverage** |
| Frontend `npm test` | **16 passed, 3 suites** (was 0 tests before Step 8) |
| Frontend `npm run test:coverage` | 16 passed; 57.94/45.34/44.04/64.70 |
| Frontend `npx tsc --noEmit` | clean (0 errors) |
| Frontend `npm run build` | succeeds, 7 routes |
| Playwright `npx playwright test` | **3 passed, 0 failed** (42.8s, headless Chromium, real browser) |
| CI YAML | Parses cleanly; 10 jobs (`backend`, `python`, `frontend-tests`, `e2e`, `frontend-typecheck`, `postgres-integration`, `docker-build`, `lint`, `security`, `build`) |

## Known limitations (Step 8 — not faked, just not yet built)

- **The new CI jobs have not run in GitHub Actions yet** — they run on
  the next push. Both were run locally with the exact CI commands, but
  the first real CI run is the proof (especially `e2e`, whose browser
  install could not finish in this VM).
- **No visual/regression testing** — no screenshot comparisons.
- **No load testing** beyond the Step 3 CSV benchmark.
- **Coverage is not collected for Playwright tests** (browser tests).
- **Postgres integration tests still skipped locally** (no Postgres in
  this VM); first real run is the CI `postgres-integration` job, as
  before.
- The task-edit form is minimal (title + status only — no assignee,
  due-date or priority editing in the UI yet; those are API-only).
