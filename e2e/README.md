# WorkSphere — Playwright end-to-end tests (Assessment 12)

Browser tests for the main user journey and the sign-in failure path,
run against the real frontend, API, and analytics service — no mocks,
no stubbed services.

## Run them

```bash
npm ci            # from e2e/ — installs @playwright/test only
npx playwright install chromium --with-deps
pip install -r ../analytics/requirements.txt   # FastAPI analytics service
npx playwright test
```

That is the whole setup: `npx playwright test` starts all three services
itself (see `playwright.config.ts`) and stops them when it finishes. One
command, no Docker, no Postgres, no Redis.

Useful variants:

```bash
npx playwright test --list     # list the tests without running them
npx playwright test --headed   # watch the browser (needs a display)
npx playwright test tests/journey.spec.ts   # one file
```

## What the tests cover

| File | Test | What it proves |
| --- | --- | --- |
| `tests/journey.spec.ts` | full journey | Register a new account → create an organisation → create a project → create a task → find the task via the search filter → the Analytics section loads real numbers (`0 of 1 tasks done (0% complete)` for the one to-do task). |
| `tests/auth.spec.ts` | wrong-password sign-in | Signing in with the wrong password shows the error and leaves the user on the login page (no dashboard, no signed-in header). |
| `tests/auth.spec.ts` | signed-out redirect | Opening `/dashboard` while signed out redirects to `/login`. |

Every test registers its own user with a unique email, so tests never
collide even though they share one API instance. No `sleep` calls —
everything uses Playwright auto-waiting and `expect()` assertions.

## What the config starts

`playwright.config.ts` starts three servers and waits for each health
endpoint before the first test:

| Service | Command | Port | Notes |
| --- | --- | --- | --- |
| Express API | `npm --workspace backend run dev` (from the repo root) | 4000 | In-memory store (`DATABASE_URL` empty) and in-memory job queue (`REDIS_URL` empty). No Postgres or Redis needed. |
| FastAPI analytics | `python3 -m uvicorn app.main:app --host 127.0.0.1 --port 8000` (from `analytics/`) | 8000 | The real service, not a stub — the Analytics assertions need its real numbers. Requires `pip install -r analytics/requirements.txt` first. |
| Next.js frontend | `npm --workspace frontend run dev` (from the repo root) | 3000 | Dev mode, with `NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1`. |

Base URL is `http://localhost:3000`. The tests run serially (1 worker)
because they share the single in-memory API instance. `reuseExistingServer`
is on, so if you already have a dev server on one of these ports it is
reused instead of a fresh one being started — stop stray servers first if
a run behaves oddly.

Test-only environment values (set by the config, not real secrets):

- `JWT_ACCESS_SECRET=test-access-secret`, `JWT_REFRESH_SECRET=test-refresh-secret`
- `SERVICE_API_KEY=test-service-key` (must match between the API and the analytics service)
- `DATABASE_URL=` (empty), `REDIS_URL=` (empty), `ANALYTICS_URL=http://localhost:8000`, `NODE_ENV=test`

These values only sign throwaway JWTs for the duration of the run. Never
copy them into a real environment.

## Known gaps (honest)

- **Task-edit UI added in Step 8.** The project page originally had no way
  to edit a task through the UI, although the API supports `PATCH
  /tasks/:id` with optimistic locking. Step 8 added an edit form (title +
  status) to the selected-task section, and the journey test now edits the
  task through it — a stale edit is rejected 409 and shown as "changed by
  someone else" instead of silently overwriting.
- **Analytics goes stale after a task is created.** The Analytics section
  is fetched once when the project page loads, so right after creating a
  task it still says "No tasks yet" even though the task is listed above
  it. The journey test reloads the page (what a user does to see fresh
  numbers) and then asserts the numbers. This is an app observation, not
  a test bug — the frontend owner may want the section to refetch when
  tasks change.
- **The suite is small on purpose** — 3 tests in 2 files. It covers the
  main success path and one failure path, as Assessment 12 asks for. It
  does not cover tenant isolation, concurrent edits, permissions, or job
  retries through the browser; those are covered by the backend/API and
  integration tests instead.

## Local run status (this VM, 2026-12-05)

**3 passed, 0 failed** — `npx playwright test`, 32 s, headless Chromium.

Two things worth knowing about that run:

1. **The headless-shell browser download failed in this VM**
   (`Failed to download Chrome Headless Shell … Download failure`, a TLS
   request timeout), and the `npx playwright install chromium --with-deps`
   step also asked for an approval (system packages via apt) that timed
   out unanswered, so the system dependencies were never installed. The
   full Chromium build (414 MB) had already downloaded successfully, and
   it runs fine here (no missing libraries), so the config uses it
   (`launchOptions: { channel: 'chromium' }`) instead of the headless
   shell. In CI, `npx playwright install chromium --with-deps` installs
   both builds and the system deps, so this is a VM-only workaround, not
   a CI change.
2. **One teardown flake, then green.** The first full run was 2 passed /
   1 failed: the journey test failed because its analytics assertion
   expected fresh numbers without a reload (the staleness above — the
   test was wrong, the app behaved as built). After fixing the test to
   reload, a second full run was 2 passed / 1 failed with a different,
   infrastructure error: `browserContext.close: ENOENT … .playwright-artifacts-0/traces/…network`
   while writing the trace file for the auth test — the test's own
   assertions had already passed. Re-running the auth file alone passed,
   and the next full run was 3 passed. That ENOENT looks like a
   load-related flake in this VM, not a product failure; if it recurs in
   CI, `trace: 'retain-on-failure'` can be relaxed to `'on-first-retry'`.
3. **Analytics needed a local workaround.** This VM's `python3` ignores
   `--user` site-packages when run as root, so `pip install --user`
   fastapi/uvicorn was invisible to it. The local run used
   `PYTHONPATH=/home/hatch/.local/lib/python3.12/site-packages`. CI does
   not need this: it uses `actions/setup-python` plus
   `pip install -r analytics/requirements.txt`, after which
   `python3 -m uvicorn` works normally.

## CI job (for the coordinator)

The `e2e` job needs these steps, in order (verbatim commands):

```yaml
- uses: actions/checkout@v4
- uses: actions/setup-node@v4
  with:
    node-version: '20'
    cache: 'npm'
    cache-dependency-path: e2e/package-lock.json
- uses: actions/setup-python@v5
  with: { python-version: '3.12' }
- run: npm ci
  working-directory: e2e
- run: npx playwright install chromium --with-deps
  working-directory: e2e
- run: pip install -r analytics/requirements.txt
  working-directory: analytics
- run: npm ci
  # repo root — installs the backend + frontend workspace dependencies
  # that the webServer dev commands need
- run: npx playwright test
  working-directory: e2e
```

Notes for the job: no Docker, Postgres, or Redis service is needed — the
API runs on its in-memory store and in-memory queue. The
`launchOptions: { channel: 'chromium' }` setting in the config is
intentional (see the local-run note above) and works in CI too, where
`playwright install chromium` downloads the full build. If the job ever
needs the trace files, they are under `e2e/test-results/` (gitignored).
