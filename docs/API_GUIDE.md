# WorkSphere API Guide

Step 9, Assessment 13 — API documentation. The authoritative contract
is the OpenAPI spec: Node API in `openapi/openapi.yaml` (served as
Swagger UI at `GET http://localhost:4000/api-docs`, raw YAML at
`GET http://localhost:4000/openapi.yaml`) and the FastAPI analytics
service in `openapi/analytics.yaml` (its own docs at
`http://localhost:8000/docs` when running). This guide explains how to
use the API; the spec is the source of truth for every field.

Every `curl` example below was run against a live local API on
2026-12-05 (in-memory store, no Postgres/Redis, test-only secrets).
Tokens in the printed responses are shortened to `<token>` — real
tokens are long JWT/hex strings and must be treated as secrets.

## Running the API

```powershell
# Terminal 1 — API (port 4000). Empty DATABASE_URL = in-memory store.
cd backend
$env:DATABASE_URL = ""
$env:SERVICE_API_KEY = "test-service-key"
$env:JWT_ACCESS_SECRET = "test-access-secret"
$env:JWT_REFRESH_SECRET = "test-refresh-secret"
npx tsx src/index.ts

# Terminal 2 — analytics service (port 8000), same service key.
cd analytics
$env:SERVICE_API_KEY = "test-service-key"
.venv\Scripts\python -m uvicorn app.main:app --port 8000
```

On Linux/macOS the same commands work with `export VAR=value` and
`.venv/bin/python`. Without the analytics service the API still runs,
but every `/analytics/*` proxy returns 503 `ANALYTICS_UNAVAILABLE`.
Without `SERVICE_API_KEY` the analytics service itself returns 503.

## Authentication

Register or log in to get a token pair. The access token is a JWT
that lives **15 minutes**; the refresh token lives **7 days** and
belongs to one token family per login.

```bash
# 1. Register
curl -s -X POST http://localhost:4000/api/v1/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"alice@example.test","password":"ExamplePass123","fullName":"Alice Example"}'
# {"success":true,"data":{"accessToken":"<token>","refreshToken":"<token>",
#   "user":{"id":"1d3e1f13-...","email":"alice@example.test","fullName":"Alice Example"}}}

# 2. Send the access token on every authenticated call
TOKEN="<accessToken from step 1>"
curl -s http://localhost:4000/api/v1/auth/me -H "Authorization: Bearer $TOKEN"
# {"success":true,"data":{"id":"1d3e1f13-...","email":"alice@example.test","fullName":"Alice Example"}}

# 3. Log in again later (same shape as register, 200 instead of 201)
curl -s -X POST http://localhost:4000/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"alice@example.test","password":"ExamplePass123"}'
```

### Refresh flow

When the access token expires, rotate the pair with the refresh
token. The old refresh token is revoked and a new pair is issued in
the same family:

```bash
curl -s -X POST http://localhost:4000/api/v1/auth/refresh \
  -H 'Content-Type: application/json' \
  -d '{"refreshToken":"<refreshToken>"}'
# {"success":true,"data":{"accessToken":"<new>","refreshToken":"<new>","user":{...}}}
```

Presenting an already-revoked refresh token is treated as **reuse**
and revokes the whole family — the legitimate user must log in again
(this is what a stolen-token replay looks like):

```bash
curl -s -X POST http://localhost:4000/api/v1/auth/refresh \
  -H 'Content-Type: application/json' \
  -d '{"refreshToken":"<old-revoked-token>"}'
# {"success":false,"error":{"code":"UNAUTHORIZED",
#   "message":"Refresh token reuse detected; all tokens for this session were revoked"}}
```

### Logout

Logout needs no JWT — the refresh token in the body is what gets
revoked. Revoking an unknown token still returns 200.

```bash
curl -s -X POST http://localhost:4000/api/v1/auth/logout \
  -H 'Content-Type: application/json' \
  -d '{"refreshToken":"<refreshToken>"}'
# {"success":true,"data":{"loggedOut":true}}
```

## The worked journey: register → org → project → task → analytics

```bash
B=http://localhost:4000/api/v1

# Register (see above) and save the token
TOKEN="<accessToken>"

# Create an organisation — the caller becomes org_owner
ORG=$(curl -s -X POST $B/organizations \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"Acme Corp","slug":"acme-corp"}' \
  | python3 -c "import json,sys;print(json.load(sys.stdin)['data']['id'])")

# Create a project in it
PROJ=$(curl -s -X POST $B/organizations/$ORG/projects \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"Website redesign","description":"Rebuild the marketing site"}' \
  | python3 -c "import json,sys;print(json.load(sys.stdin)['data']['id'])")

# Create a task (version starts at 1), then mark it done with that version
T1=$(curl -s -X POST $B/projects/$PROJ/tasks \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"title":"Design homepage","status":"todo","priority":"high","dueDate":"2026-12-20"}' \
  | python3 -c "import json,sys;print(json.load(sys.stdin)['data']['id'])")

curl -s -X PATCH $B/tasks/$T1 \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"status":"done","version":1}'
# {"success":true,"data":{...,"status":"done","version":2,...}}

# A second, overdue task (due 2026-12-01, run on 2026-12-05)
curl -s -X POST $B/projects/$PROJ/tasks \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"title":"Write copy","status":"todo","priority":"medium","dueDate":"2026-12-01"}'

# Analytics — the Node API proxies to FastAPI and returns its numbers
curl -s $B/organizations/$ORG/analytics/project-health -H "Authorization: Bearer $TOKEN"
# {"success":true,"data":{"total_tasks":2,"done_tasks":1,"overdue_tasks":1,
#   "completion_rate":0.5,"overdue_rate":0.5,"health":"critical"}}
curl -s $B/organizations/$ORG/analytics/workload -H "Authorization: Bearer $TOKEN"
# {"success":true,"data":{"by_assignee":{"unassigned":{"total":2,"done":1,"in_progress":0,"overdue":1}}}}
curl -s $B/organizations/$ORG/analytics/delivery -H "Authorization: Bearer $TOKEN"
# {"success":true,"data":{"total":2,"completed":1,"on_time":1,"late":0,"on_time_rate":1,
#   "throughput":{"last_7_days":1,"last_28_days":1},"average_days":0,"median_days":0}}
```

Notes from the live run: `average_days`/`median_days` are 0 here because
the one completed task was created and completed on the same day.
`health` is `critical` because half the tasks are overdue
(`overdue_rate` 0.5 ≥ 0.3).

## Pagination, filtering, sorting

List endpoints return `{ "success": true, "data": [...],
"pagination": { "page", "limit", "total", "totalPages" } }`.

- `?page=` — default 1, minimum 1.
- `?limit=` — default 20, minimum 1, maximum **100** (larger values
  are clamped to 100, not rejected).
- Filters are query parameters per endpoint, for example tasks:
  `?status=todo&priority=high&assigneeId=<uuid>&dueBefore=2026-12-31
  &search=home&sortBy=due_date&sortOrder=asc`. An invalid enum filter
  (e.g. `?status=shipped`) is 400 `VALIDATION_ERROR`. Projects are
  the exception: an unknown `sortBy`/`sortOrder` silently falls back
  to the default instead of 400.
- `sortOrder` defaults to `desc` for projects, `asc` for tasks.
- Non-paginated lists (comments, milestones, invitations, activity
  — activity is capped at the most recent 50) return just
  `{ "success": true, "data": [...] }`.

Verified live:

```bash
curl -s "$B/projects/$PROJ/tasks?status=todo&page=1&limit=20" -H "Authorization: Bearer $TOKEN"
# {"success":true,"data":[{...,"title":"Write copy",...}],
#   "pagination":{"page":1,"limit":20,"total":1,"totalPages":1}}
```

## Errors

Every error is `{ "success": false, "error": { "code", "message" } }`.
Validation failures (400) add `error.details` with per-field errors.
The API never returns a stack trace.

```bash
# 400 — invalid body
curl -s -X POST $B/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"not-an-email","password":"short","fullName":""}'
# {"success":false,"error":{"code":"VALIDATION_ERROR","message":"Invalid request body",
#   "details":{"email":["Invalid email"],
#     "password":["Password must be at least 8 characters"],
#     "fullName":["String must contain at least 1 character(s)"]}}}

# 401 — no token
curl -s $B/organizations/$ORG/analytics/project-health
# {"success":false,"error":{"code":"UNAUTHORIZED","message":"Authentication required"}}

# 409 — duplicate email
curl -s -X POST $B/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"alice@example.test","password":"ExamplePass123","fullName":"Alice Example"}'
# HTTP 409 {"success":false,"error":{"code":"EMAIL_TAKEN","message":"Email is already registered"}}

# 409 — stale optimistic-locking version (task is at version 2, we sent 1)
curl -s -X PATCH $B/tasks/$T1 -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"status":"todo","version":1}'
# {"success":false,"error":{"code":"STALE_TASK_VERSION",
#   "message":"Task was updated by someone else (expected version 1, current 2). Reload and retry."}}
```

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | Invalid body or query filter; `error.details` has per-field errors |
| 400 | `ATTACHMENT_TOO_LARGE` | Upload over 10 MB |
| 400 | `UNSUPPORTED_FILE_TYPE` | Upload type outside the allowlist |
| 400 | `INVALID_STRIPE_SIGNATURE` | Stripe webhook signature missing or bad |
| 401 | `UNAUTHORIZED` | Missing/invalid/expired token, or bad webhook signature |
| 403 | `FORBIDDEN` | Not a member, or the role does not allow the action |
| 404 | `NOT_FOUND` | Not found — also the answer for another tenant's resource, so existence is never leaked |
| 404 | `ATTACHMENT_BYTES_NOT_FOUND` | Metadata-only attachment has no stored bytes yet |
| 409 | `EMAIL_TAKEN` | Email already registered |
| 409 | `SLUG_TAKEN` | Organisation slug already taken |
| 409 | `STALE_TASK_VERSION` | Optimistic-locking version is stale — reload and retry |
| 429 | `RATE_LIMITED` | Rate limit hit — see below |
| 500 | `INTERNAL_ERROR` | Unexpected failure (no stack trace) |
| 500 | `STORAGE_ERROR` | Attachment bytes could not be stored |
| 503 | `ANALYTICS_UNAVAILABLE` | FastAPI service down, unconfigured or timed out |
| 503 | `BILLING_NOT_CONFIGURED` | Stripe keys not set |
| 503 | `WEBHOOK_NOT_CONFIGURED` | `WEBHOOK_INBOUND_SECRET` not set |
| 503 | `DOCS_UNAVAILABLE` | The spec file is missing from the deployment |

**Tenancy note:** a resource that belongs to another organisation is
answered 404 (tasks, attachments) or 403 (projects, organisations,
milestones) — never with a hint that it exists. A missing project
under an org route is 403 for the same reason; see the spec for the
per-endpoint rule.

**Optimistic locking:** every task carries `version` (starts at 1).
`PATCH /tasks/{id}` requires `version` in the body (or an `If-Match`
header with the version). Send the version you read; on 409 reload
the task and retry with the new version.

## Rate limits

Fixed window, per IP. Auth routes (register/login/refresh/logout):
**20 requests per 15 minutes**. All other `/api/v1` routes: **300
per 15 minutes**. Overridable with `RATE_LIMIT_AUTH_MAX`,
`RATE_LIMIT_API_MAX`, `RATE_LIMIT_WINDOW_MS`. The docs routes
(`/api-docs`, `/openapi.yaml`), `/health` and `/ready` are not rate
limited. Every response carries `X-RateLimit-Limit`,
`X-RateLimit-Remaining` and `X-RateLimit-Reset` (unix seconds); a
429 also carries `Retry-After`.

Verified live — 18 bad logins after the journey's auth calls hit the
auth limit (the 18th attempt returned 429):

```bash
curl -s -X POST $B/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"alice@example.test","password":"wrongpass"}' -D - -o /dev/null
# HTTP/1.1 429 Too Many Requests
# X-RateLimit-Limit: 20
# X-RateLimit-Remaining: 0
# X-RateLimit-Reset: 1796455041
# Retry-After: 897
# {"success":false,"error":{"code":"RATE_LIMITED","message":"Too many requests, try again later"}}
```

On 429: wait `Retry-After` seconds and retry. Do not retry in a tight
loop — the window is per IP, so hammering only extends the wait.

## Versioning

The API is versioned in the URL: everything lives under `/api/v1`.
Breaking changes get a new `/api/v2` prefix; additive changes (new
fields, new endpoints) ship under the same version. The spec version
is `info.version` in `openapi/openapi.yaml` (currently 0.6.0). The
running API does not expose a version endpoint.

## Analytics flow

`GET /organizations/{orgId}/analytics/{project-health,workload,
cycle-time,delivery}` are Node proxies, not computations:

1. The Node API checks the caller is a member of the organisation
   (auditors included — these are GETs) and that the org exists
   (404 otherwise).
2. It collects every task of every project in the org and maps each
   to the FastAPI `TaskInput` shape (snake_case, date parts only).
   The store has no `completed_at` column, so a done task's
   `updatedAt` date is used as its completion-date proxy.
3. It POSTs `{ tasks, reference_date? }` to the FastAPI service
   (`http://localhost:8000` by default, `ANALYTICS_URL`) with the
   `X-Service-Key: <SERVICE_API_KEY>` header and a 5-second timeout.
4. It returns the FastAPI `data` payload inside the usual
   `{ success: true, data }` envelope.

If the service is down, unconfigured (`SERVICE_API_KEY` unset) or
times out, the proxy returns 503 `ANALYTICS_UNAVAILABLE` and never
leaks the underlying failure. The FastAPI endpoints themselves are
documented in `openapi/analytics.yaml` — they take the same
`{ tasks, reference_date }` body directly and require
`X-Service-Key`; their errors are FastAPI's `{ "detail": ... }`
shape, not the Node error envelope.

## Webhooks

### Outbound (subscriptions)

Only `org_owner` may create, list or delete subscriptions. The
secret is generated server-side and returned **once**, on creation:

```bash
curl -s -X POST $B/organizations/$ORG/webhooks \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com/hooks/worksphere","events":["task.created","task.updated"]}'
# {"success":true,"data":{"id":"...","organizationId":"...","url":"https://example.com/hooks/worksphere",
#   "events":["task.created","task.updated"],"createdAt":"...","secret":"<hex — store it now>"}}
```

Every subscribed event POSTs a `WebhookEventPayload` JSON body to
the subscription URL — `task.created`, `task.updated`,
`task.deleted`, `comment.added` — with headers:

- `X-WorkSphere-Signature: sha256=<hex>` — HMAC-SHA256 of the raw
  request body, keyed with the subscription secret.
- `X-WorkSphere-Event-Id: <event id>` — the same value as `id` in
  the body.

Verify a delivery (Python, as run against the live API's inbound
endpoint — the same scheme signs outbound deliveries):

```python
import hashlib, hmac
secret = b"<subscription secret>"          # the secret from creation, once only
raw_body = b"<exact bytes received>"       # verify against the RAW body, not re-serialised JSON
expected = "sha256=" + hmac.new(secret, raw_body, hashlib.sha256).hexdigest()
assert hmac.compare_digest(expected, received_signature_header)
```

Deliveries are enqueued as `webhook-delivery` jobs (3 attempts,
exponential backoff) with the deterministic idempotency key
`webhook:<webhookId>:<eventId>`, so a retried delivery does not
double-deliver. A queue failure never fails the request that
triggered the event.

### Inbound

`POST /api/v1/webhooks/incoming` takes **no JWT**. Authentication
is the `X-WorkSphere-Signature` header (same `sha256=<hex>` scheme,
keyed with `WEBHOOK_INBOUND_SECRET`, read from the environment at
request time). The body must be valid JSON with a string `id` and
`type`. A replayed event id returns `200 { deduped: true }` without
re-processing; when `organizationId` names a real organisation an
activity event is recorded. Without `WEBHOOK_INBOUND_SECRET` the
endpoint returns 503 `WEBHOOK_NOT_CONFIGURED`.

Verified live (secret `test-inbound-secret`, event
`evt_smoke_001`):

```
first delivery  200 {"success":true,"data":{"deduped":false}}
replay          200 {"success":true,"data":{"deduped":true}}
bad signature   401 {"success":false,"error":{"code":"UNAUTHORIZED","message":"Invalid webhook signature"}}
```

### Stripe

`POST /api/v1/webhooks/stripe` takes **no JWT** and is verified
with the `Stripe-Signature` header against
`STRIPE_WEBHOOK_SECRET` and the **raw** body (the route is mounted
with `express.raw()` before `express.json()`). It handles
`checkout.session.completed` (plan `pro`, status `active`),
`customer.subscription.updated` and
`customer.subscription.deleted` (plan `free`, status `cancelled`),
idempotently — a replayed event id returns `200 { deduped: true }`.
Stripe test mode only; no real money is ever taken. Without
`STRIPE_WEBHOOK_SECRET` it returns 503 `BILLING_NOT_CONFIGURED`;
a bad or missing signature is 400 `INVALID_STRIPE_SIGNATURE`.

Billing itself: `POST /organizations/{orgId}/billing/checkout`
(org_owner only) creates a real Stripe Checkout session when
`STRIPE_SECRET_KEY` is set. Without it the endpoint returns 503
and never a fake URL — verified live:

```
{"success":false,"error":{"code":"BILLING_NOT_CONFIGURED",
  "message":"Billing is not configured in this environment: Stripe test mode needs STRIPE_SECRET_KEY (and STRIPE_PRO_PRICE_ID). No checkout was created."}}
```

`GET /organizations/{orgId}/billing/subscription` works even when
Stripe is unconfigured and returns the stored state, defaulting to
`{"plan":"free","status":"none"}`. Checkout alone does not upgrade
the org — the plan becomes `pro` only when the Stripe webhook
confirms `checkout.session.completed`.

## Roles

Strongest first: `platform_admin`, `org_owner`, `project_manager`,
`member`, `auditor`. Auditor is read-only everywhere. Mutations need
at least `member`. Inviting, creating projects/milestones and viewing
job queues need `org_owner` or `project_manager`. Deleting a project,
managing webhooks and billing need `org_owner` (platform_admin is
allowed anywhere it is a member). Deleting a task or an attachment
needs `org_owner` or `project_manager`.

## Realtime (not REST)

The API also runs Socket.IO on the same origin (port 4000).
Connect with the JWT access token in the handshake
(`auth: { token }`), join `join-project { projectId }` or
`join-org { orgId }` (membership is checked), and listen for
`task:created`, `task:updated`, `task:deleted`, `comment:added`
and `project:updated`. Every event carries a `RealtimePayload`.
Single-process only — events reach sockets on the same process.
See `docs/evidence/step-04-realtime-jobs.md` and the spec's
`info.description`.
