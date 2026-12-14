# WorkSphere — Step 9: API documentation (Assessment 13)

Date: 2026-12-05. Environment: Node v24.22.1, npm 10.9.4, Python 3.12.3,
git 2.43.0. Branch: `feat/step-9-docs` (from `feat/step-8-testing`).
**No Docker, Postgres, or Redis in this VM** — the Postgres integration
suite is skipped locally and runs in GitHub Actions; all live checks
below ran against the in-memory store/queue (see section 5).

## What was built

### 1. OpenAPI spec completed — `openapi/openapi.yaml`, v0.5.0 → v0.6.0

The Node spec was audited against every route in
`backend/src/routes/*.ts` (verified programmatically: the Express
router stack was walked and every route compared with the spec —
see section 3). The spec now has **36 paths** (was 28) and
**30 schemas** (was 21), and documents every Node route, method,
request body, response, query parameter, pagination rule and error
code. Nothing was invented: each endpoint was checked against its
route file, validation schema, and error site.

Changes from v0.5.0:

- **Added the reusable `ErrorResponse` schema** — the standard
  `{ success: false, error: { code, message } }` shape, with the
  full error-code inventory (VALIDATION_ERROR, UNAUTHORIZED,
  FORBIDDEN, NOT_FOUND, EMAIL_TAKEN, SLUG_TAKEN, STALE_TASK_VERSION,
  ATTACHMENT_TOO_LARGE, UNSUPPORTED_FILE_TYPE,
  ATTACHMENT_BYTES_NOT_FOUND, INVALID_STRIPE_SIGNATURE, RATE_LIMITED,
  INTERNAL_ERROR, STORAGE_ERROR, ANALYTICS_UNAVAILABLE,
  BILLING_NOT_CONFIGURED, WEBHOOK_NOT_CONFIGURED, DOCS_UNAVAILABLE)
  and optional `details` for 400s. The old `ApiError` schema was
  renamed to `ErrorResponse`; the old `RateLimited` schema was
  replaced by reusable `components.responses` (BadRequest,
  Unauthorized, Forbidden, NotFound, Conflict, RateLimited,
  InternalError, ServiceUnavailable) used across the file. The
  existing `Pagination` schema is now referenced by every paginated
  list, plus reusable `PageParam`/`LimitParam` parameters.
- **Added request/response examples** for the main flows (register,
  create project, create task, analytics project-health, plus
  webhook creation, job retry, checkout and the error responses),
  all with synthetic values only (`example.test` emails, placeholder
  tokens, `11111111-…` UUIDs). No real user data.
- **Webhooks section completed**: `WebhookEventPayload` /
  `WebhookEventData` schemas for `task.created`, `task.updated`,
  `task.deleted`, `comment.added`; outbound delivery headers
  (`X-WorkSphere-Signature: sha256=<hex>`, `X-WorkSphere-Event-Id`);
  inbound and Stripe endpoints with their signature headers and
  dedup behaviour (`200 { deduped: true }` on replay, with examples).
- **Corrected pre-existing spec errors** found by the audit:
  - `GET /organizations/{orgId}/jobs` and
    `GET /organizations/{orgId}/webhooks` listed a 404 the code
    never returns (a missing organisation answers 403 through the
    membership guard). Fixed to 403; the retry endpoint keeps its
    real 404 (job not found / not failed).
  - The outbound signature was described as "HMAC-SHA256 of the raw
    body"; the code sends `sha256=<hex>` (and accepts bare hex on
    inbound). The spec now says so.
  - The stray `POST /analytics/delivery` FastAPI path was removed
    from the Node spec (see section 2).
  - `PATCH /tasks/{taskId}` now documents the `If-Match` header
    alternative to `body.version`, and project PATCH/DELETE now
    document the 403-not-404 rule for a missing or foreign project.
  - `GET /organizations/{orgId}/projects` now documents that an
    unknown `sortBy`/`sortOrder` silently falls back to the default
    instead of 400 (the code does not validate them).
  - The task `limit` is documented as clamped to 100
    (`middleware/validate.ts`: `parsePagination`).

### 2. FastAPI spec — `openapi/analytics.yaml` (new)

The FastAPI service is documented as a **second file**, not
duplicated into the Node spec. The Node spec's `info.description`
cross-references it, and the stray `/analytics/delivery` path was
removed from `openapi.yaml`. `openapi/analytics.yaml` (v0.1.0,
matching the FastAPI app version) covers all 6 FastAPI routes —
`GET /health`, `GET /ready`, `POST /api/v1/analytics/project-health`,
`/workload`, `/cycle-time`, `/delivery` — the `X-Service-Key`
(apiKey) scheme, the `TaskInput`/`AnalyticsRequest` schemas, the
four result schemas, and the 401/422/503 responses. It also
documents, honestly, that FastAPI errors use `{ "detail": ... }`,
not the Node `{ success: false, error: {...} }` envelope, and the
definitions of overdue / on-time / throughput / health.

### 3. Audit table — route → in spec before / after

"Before" is the v0.5.0 spec (28 paths). "After" is v0.6.0 (36
paths). Verified by walking the live Express router stack
(`createApp(new MemoryStore())`, 47 route layers) and the FastAPI
app, and comparing with the specs after normalising `:param` to
`{param}`. Result: **no route in the app is missing from the
spec, and no route in the spec is missing from the app** — except
`GET /api-docs`, which is served by swagger-ui middleware (not an
Express route layer) and is covered by the Jest test in section 4.

| Route | Before | After |
| --- | --- | --- |
| POST /auth/register, /auth/login, /auth/refresh, /auth/logout; GET /auth/me | Present | Enriched: examples, EMAIL_TAKEN 409, refresh-reuse 401, logout 200 semantics |
| GET /organizations, POST /organizations | Present | Enriched: OrgMembership schema, SLUG_TAKEN 409 |
| GET /organizations/{orgId} | **Missing** | Added (member, 403/404) |
| POST /organizations/{orgId}/invitations, GET /organizations/{orgId}/invitations | **Missing** | Added (token returned once on create; list never returns it) |
| GET /organizations/{orgId}/projects, POST /organizations/{orgId}/projects | Present | Enriched: pagination params, sort-fallback note |
| PATCH, DELETE /organizations/{orgId}/projects/{projectId} | Present | Enriched: 403-not-404 rule, 400 no-fields |
| POST, GET /organizations/{orgId}/projects/{projectId}/milestones | **Missing** | Added |
| GET /projects/{projectId} | **Missing** | Added |
| GET /organizations/{orgId}/activity | Present | Enriched: 50-item cap, filters |
| GET, POST /projects/{projectId}/tasks | Present | Enriched: full filter list, 400 rule, examples |
| GET, PATCH, DELETE /tasks/{taskId} | Present | Enriched: TaskWithSubtasks, If-Match, 409 example |
| POST, GET /tasks/{taskId}/comments | **Missing** | Added |
| GET, POST /tasks/{taskId}/attachments; GET, DELETE /tasks/{taskId}/attachments/{attachmentId} | Present | Enriched: metadata-only note, 400 rules |
| POST …/attachments/{attachmentId}/upload; GET …/download | Present | Enriched: 400 codes, 500 STORAGE_ERROR, octet-stream response |
| GET, POST /organizations/{orgId}/webhooks; DELETE /organizations/{orgId}/webhooks/{webhookId} | Present | Enriched: secret-once, `sha256=` prefix, event payload schemas; list 404 fixed to 403 |
| POST /webhooks/incoming | Present | Enriched: dedup examples, bare-hex accepted |
| POST /webhooks/stripe | Present | Enriched: dedup examples, event handling |
| POST /organizations/{orgId}/billing/checkout; GET …/billing/subscription | Present | Enriched: 503 example, free/none default |
| GET /organizations/{orgId}/analytics/{project-health, workload, cycle-time, delivery} | Present | Enriched: example responses, 503, completed_at proxy note |
| GET /organizations/{orgId}/jobs; POST …/jobs/{jobId}/retry | Present | Enriched: examples; jobs-list 404 fixed to 403 |
| POST /analytics/delivery (FastAPI path, stray) | Present (wrong file) | **Removed** — now in `openapi/analytics.yaml` |
| GET /health, GET /ready | **Missing** | Added (top-level, operation servers) |
| GET /api-docs, GET /openapi.yaml | **Missing** | Added (top-level, operation servers) |
| FastAPI: GET /health, /ready; POST /api/v1/analytics/{project-health, workload, cycle-time, delivery} | Not in any spec | Added in `openapi/analytics.yaml` (6 paths) |

### 4. Served docs — `backend/src/routes/docs.ts` (new)

- `GET /api-docs` serves Swagger UI for `openapi/openapi.yaml`
  (swagger-ui-express 5.0.1, `@types/swagger-ui-express` 4.1.8 —
  new dependencies in `backend/package.json`; the root
  `package-lock.json` was updated by `npm install`, and
  `backend/package-lock.json` was regenerated in isolation so the
  Docker build's `npm ci` stays in sync). The UI fetches the spec
  from `GET /openapi.yaml`, so the page always shows the spec as
  committed and the API needs no YAML parser. `GET /api-docs` (no
  trailing slash) redirects 301 to `/api-docs/`, as `express.static`
  does.
- `GET /openapi.yaml` serves the raw spec (`text/yaml`).
- Both are public (no JWT, no rate limit), mounted in `app.ts`
  next to `/health` — the only `app.ts` change is the mount plus
  its import. If the spec file is missing the endpoints answer
  503 `DOCS_UNAVAILABLE` instead of crashing the API; the file is
  read per request, so a regenerated spec is served without a
  restart. The path resolves from `src/routes` (tsx) and from
  `dist/routes` (compiled) — verified both ways (section 5).
- New test `backend/tests/docs.test.ts` (4 tests): `/api-docs`
  returns 200 Swagger UI HTML (following the 301), `/api-docs/`
  returns 200, `/openapi.yaml` returns the spec, and both need no
  authentication.

### 5. Validation, tests, live smoke test

**Validator:** `openapi-spec-validator` **0.9.0**, installed with
`pip install openapi-spec-validator pyyaml` into the analytics venv
only — it is **not** in `analytics/requirements.txt` (a docs check,
not a runtime or test dependency of the service). Command run
locally, twice (Python API and CLI):

```
python -m openapi_spec_validator openapi/openapi.yaml openapi/analytics.yaml
openapi/openapi.yaml: OK
openapi/analytics.yaml: OK
```

Two errors were found and fixed during validation (not hidden):
a YAML parse error from an unquoted `Authorization: Bearer <token>`
colon in a description, and invalid `tags` entries where
comma-separated flow-style descriptions were parsed as extra keys.
Both specs validate cleanly now: `openapi.yaml` 36 paths / 30
schemas, `analytics.yaml` 6 paths / 7 schemas.

**Tests** (local, 2026-12-05; the Postgres integration suite is
skipped without `DATABASE_URL`, as before):

```
backend:  npm test        — 10 suites, 68 passed / 5 skipped (was 64 passed / 5 skipped; +4 docs tests)
backend:  npx tsc --noEmit — clean
backend:  npm run build   — clean (dist/routes/docs.js present)
python:   pytest -q       — 20 passed
```

**Live smoke test** (2026-12-05; API on :4000 via `npx tsx
src/index.ts`, FastAPI on :8000, in-memory store, test-only
secrets `test-service-key` / `test-access-secret` /
`test-refresh-secret` / `test-inbound-secret` — placeholder values,
never real credentials). Every curl in `docs/API_GUIDE.md` was run
in this session; results:

- Register → org → project → task → mark done (version 1 → 2) →
  second overdue task → analytics:
  `project-health {total_tasks:2, done_tasks:1, overdue_tasks:1,
  completion_rate:0.5, overdue_rate:0.5, health:"critical"}`,
  `workload {by_assignee:{unassigned:{total:2, done:1,
  in_progress:0, overdue:1}}}`, `delivery {total:2, completed:1,
  on_time:1, late:0, on_time_rate:1, throughput:{last_7_days:1,
  last_28_days:1}, average_days:0, median_days:0}` (0 because the
  one completed task was created and completed the same day).
- List tasks `?status=todo&page=1&limit=20` returned the 1 todo
  task with `pagination {page:1, limit:20, total:1, totalPages:1}`.
- 400 bad register returned `VALIDATION_ERROR` with per-field
  `details`; 401 without a token returned
  `{code:UNAUTHORIZED, message:"Authentication required"}` (verified
  in a second run); 409 duplicate email `EMAIL_TAKEN`; 409 stale
  version `STALE_TASK_VERSION (expected version 1, current 2)`.
- Rate limit: after the journey's 3 register calls, 17 bad logins
  returned 401 and the 18th returned **429** with
  `X-RateLimit-Limit: 20`, `X-RateLimit-Remaining: 0`,
  `Retry-After: 897`, body `RATE_LIMITED`.
- Refresh rotated the pair; reusing the old refresh token returned
  401 reuse-detected; logout returned `{loggedOut:true}`.
- Inbound webhook (HMAC, secret `test-inbound-secret`): first
  delivery `200 {deduped:false}`, replay `200 {deduped:true}`,
  bad signature `401 Invalid webhook signature`.
- Billing checkout with Stripe unconfigured returned 503
  `BILLING_NOT_CONFIGURED`; subscription returned
  `{plan:"free", status:"none"}`.
- Docs: `GET /api-docs/` 200 (contains `swagger-ui`),
  `GET /openapi.yaml` 200, FastAPI `GET /docs` 200 — verified
  against both the tsx run and the compiled `node dist/index.js`
  run.

### 6. CI + README

- `.github/workflows/ci.yml`: new `docs` job (after `python`) —
  installs `pyyaml` + `openapi-spec-validator` on the fly and runs
  `python -m openapi_spec_validator openapi/openapi.yaml
  openapi/analytics.yaml`. The exact commands were run locally
  first (section 5); the CI YAML itself parses as valid YAML.
  The docs routes are covered by `backend/tests/docs.test.ts` in
  the existing `backend` job.
- `README.md`: only the "API docs" section was touched — now
  points at `docs/API_GUIDE.md`, the v0.6.0 specs, the served
  Swagger UI, and this evidence report.

### 7. Known limitations (honest)

- **No Docker/Postgres/Redis in this VM.** The Postgres
  integration suite is skipped locally (5 skipped in the backend
  run); the `postgres-integration` CI job is the proof, and the new
  `docs` CI job has not run in GitHub Actions yet (nothing is
  pushed). The lockfile regeneration was verified by a clean
  `npm ci` in an isolated copy of `backend/`, not by a Docker
  build.
- **Real SMTP/S3/Stripe were never exercised** (no credentials in
  the VM). Only the honest 503 paths were verified live (billing
  checkout, subscription default). A real Stripe Checkout URL and
  real webhook delivery were not observed.
- **Swagger UI was verified by HTTP, not in a browser**: Jest
  asserts the HTML contains `swagger-ui`, and curl fetched the
  page and the spec it loads — but nobody clicked through the UI
  in a real browser in this step.
- **FastAPI `/docs` (200) was verified by curl only**, not rendered
  in a browser.
- **Project list `status` filter is not validated by the API** —
  an unknown status returns an empty list, not a 400. The spec
  documents the enum of meaningful values; this is existing API
  behaviour, not a spec invention.
- **Invitation creation returns `tokenHash` alongside the
  one-time `token`** (the stored hash, not the token). The spec
  documents this as-is; changing the response shape is existing
  API behaviour and out of scope for a docs step.
- The `backend/package-lock.json` regeneration also pulled in the
  Step 5 dependencies (`@aws-sdk/*`, `multer`, `nodemailer`,
  `stripe`) that were missing from it — the diff is purely
  additive (535 added lines, 0 removed) and a clean `npm ci`
  passes, but it fixes a pre-existing sync gap, not just this
  step's new dependency.
- Analytics `average_days`/`median_days` were 0 in the smoke run
  because the completed task was created and completed on the
  same day — expected, not a bug.
- No file in this step mentions the assistant as author, and all
  example values are synthetic (`example.test` emails, placeholder
  tokens, `test-*-secret` test-only values).

## Files changed

- `openapi/openapi.yaml` — v0.6.0, 36 paths (was 28), 30 schemas
- `openapi/analytics.yaml` — new, FastAPI spec, 6 paths
- `backend/src/routes/docs.ts` — new, serves /api-docs + /openapi.yaml
- `backend/src/app.ts` — mount for the docs route only
- `backend/tests/docs.test.ts` — new, 4 tests
- `backend/package.json`, `backend/package-lock.json`,
  `package-lock.json` — swagger-ui-express 5.0.1 +
  @types/swagger-ui-express 4.1.8 (backend lockfile also gains
  the missing Step 5 deps, see section 7)
- `docs/API_GUIDE.md` — new, every curl example run live
- `.github/workflows/ci.yml` — new `docs` validation job
- `README.md` — "API docs" section only
- `docs/evidence/step-09-api-docs.md` — this report
