# WorkSphere — Step 5: Third-party integrations (Assessment 08)

Date: 2026-12-05. Environment: Node v24.22.1, npm 10.9.4, Python 3.12.3,
git 2.43.0. Branch: `feat/step-5-integrations` (from `feat/step-4-realtime`,
commit 2bcddc5, CI green).
**No Docker, Postgres, or Redis in this VM** — the Postgres integration
suite is skipped locally and runs in GitHub Actions, as in Steps 2–4,
and no test below touches a live provider: no real email is sent, no
file is uploaded to S3, and no Stripe call leaves this machine (see
"Known limitations").

Step 5 closes the gap from Step 4: notifications were recorded but
never emailed, attachments were metadata-only, and there was no way
for another system to learn about WorkSphere events or for an
organisation to pay for a plan. Assessment 08 (handbook p. 7) asks for
an email provider, object storage, a calendar or webhook integration,
and a sandbox payment/subscription provider, with webhook signatures
verified and duplicate events prevented (handbook p. 2, §5: integrate
external services safely using timeouts, retries, authentication,
webhook verification, and idempotency).

**The honesty rule for this step.** A partial or mocked integration
must be clearly identified and is never presented as a completed
production integration. Nothing fakes delivery or payment. Every
integration below therefore has two modes, and the code says which
one is active:

| Integration | Real provider path (env set) | Local / dev path (env unset) |
|---|---|---|
| Email | SMTP via nodemailer | Log/outbox mode — recorded, `delivered: false`, never claimed as sent |
| Storage | S3 via the AWS SDK | Local files under `STORAGE_DIR` (default `./storage`) |
| Outbound webhooks | HMAC-SHA256 signed POSTs to subscriber URLs | — (no provider; undeliverable URLs fail and are logged) |
| Inbound webhooks | HMAC verified with `WEBHOOK_INBOUND_SECRET` | 503 `WEBHOOK_NOT_CONFIGURED` |
| Billing (Stripe) | **Test mode only** — real Checkout sessions + verified webhooks | 503 `BILLING_NOT_CONFIGURED`; subscription still answers `free`/`none` |

## What was built

### 1. Email — `backend/src/integrations/email.ts` (Part A)

`EmailProvider.send({ to, subject, text, html?, idempotencyKey })` returns
`{ messageId, delivered, mode }`, and the two modes are honest by
construction. **SMTP mode** (`SmtpEmailProvider`, nodemailer, 5s
timeouts) runs only when `SMTP_HOST` + `SMTP_USER` + `SMTP_PASS` are
all set; it returns `delivered: true, mode: 'smtp'` with the real
provider message id. **Log mode** (`LogEmailProvider`, the default)
records the email in a store-backed outbox and returns
`delivered: false, mode: 'log'` — the email is RECORDED, NOT SENT,
and nothing in this mode claims delivery. `createEmailProvider(store)`
picks SMTP only when fully configured; `isSmtpConfigured()` reports
which mode is active.

The Step 4 notification handler (`backend/src/jobs/handlers.ts`) now,
after creating the in-app notification record, also sends an email for
`task_created` / `task_updated` / `comment_added` / `task_due_soon`
when the recipient has an email address, with the email idempotency
key `<notificationKey>:email`. The outbox is checked before sending
(check-then-write), so a retried job never sends twice, and an email
failure is logged and never fails the notification job. Env vars:
`SMTP_HOST`, `SMTP_PORT` (default 587), `SMTP_USER`, `SMTP_PASS`,
`SMTP_FROM` (defaults to `SMTP_USER`).

**Store.** `Store.storeEmailOutbox` / `listEmailOutbox` were added to
`db/types.ts` and implemented in both stores (Memory dedups in code;
Postgres dedups via `UNIQUE(idempotency_key)` + `ON CONFLICT DO
NOTHING`). Migration `003_step5.sql` adds an `email_outbox`
(`idempotency_key` unique, `to_email`, `subject`, `body_text`, `mode`,
`message_id`, `created_at`) table. Test file:
`backend/tests/email-storage.test.ts` — **10 passed, 10 total**.

### 2. Object storage + attachment bytes — `backend/src/integrations/storage.ts`, `backend/src/routes/projects.ts` (Part A)

`StorageProvider` (`put` / `get` / `delete` / `exists`) has two
implementations. **S3 mode** (`S3Storage`, `@aws-sdk/client-s3`, 5s
abort timeout) runs only when `S3_BUCKET` + `AWS_ACCESS_KEY_ID` +
`AWS_SECRET_ACCESS_KEY` are set (`S3_REGION` defaults to `us-east-1`).
**Local mode** (`LocalStorage`, the default) stores files under
`STORAGE_DIR` (default `./storage`, resolved to an absolute path at
construction, gitignored via `storage/` in `.gitignore`) — honestly
the local dev path, never claimed to be S3. `createStorageProvider()`
picks S3 only when fully configured; `isS3Configured()` reports the
active mode.

**Endpoints** (tenant-checked, same role rules as the Step 2 metadata
API — any member may upload, delete stays org_owner /
project_manager):
`POST /api/v1/tasks/:taskId/attachments/:attachmentId/upload`
(multipart, multer, field `file`, 10 MB → 400
`ATTACHMENT_TOO_LARGE`, allowlist png/jpeg/webp/pdf/txt/csv/docx →
400 `UNSUPPORTED_FILE_TYPE`; bytes stored under
`attachments/<taskId>/<attachmentId>-<fileName>` and the attachment
record updated with `storageKey` / `sizeBytes` / `contentType` via a
new `updateAttachment` store method) and `GET .../download` (streams
the bytes with the stored content type and a `Content-Disposition:
attachment` filename; 404 `ATTACHMENT_BYTES_NOT_FOUND` when the
attachment has no bytes stored yet — the Step 2 metadata-only case).
Deleting attachment metadata also deletes the stored bytes
(best-effort: logged, never fails the delete). Test file:
`backend/tests/email-storage.test.ts` — **10 passed, 10 total**
(upload→download exact byte round-trip via a temp-dir `LocalStorage`;
oversize/disallowed 400s; non-member 403/404; metadata-only download
404; delete removes bytes; log-provider dedup; handler sends once via
a fake provider).

### 3. Webhooks — `backend/src/routes/webhooks.ts`, `backend/src/app.ts` (Part B)

**Outbound subscriptions.** `POST/GET/DELETE
/api/v1/organizations/:orgId/webhooks` (org_owner only, tenant-checked).
`POST` body `{ url, events[] }` — the URL must be http/https and
`events` a non-empty subset of `task.created`, `task.updated`,
`task.deleted`, `comment.added` (400 otherwise). The secret is
generated server-side (`crypto.randomBytes(32)`) and returned **once**
on creation, never in list responses. **Delivery** goes through the
Step 4 job queue: task created/updated/deleted and comment added each
enqueue one `webhook-delivery` job per subscribed webhook
(idempotency key `webhook:<webhookId>:<eventId>`, attempts=3 with
backoff, failed deliveries visible via `GET /jobs` and dead-lettered
after final failure). The handler POSTs the JSON event with a 5s
timeout and headers `X-WorkSphere-Signature: sha256=<HMAC-SHA256 of
the raw body>` and `X-WorkSphere-Event-Id`; it re-reads the webhook
from the store first, so a deleted subscription is never delivered
to. Event payload: `{ id, type, organizationId, projectId, taskId?,
actorId, at, data }`.

**Inbound.** `POST /api/v1/webhooks/incoming` — no JWT, HMAC only.
Header `X-WorkSphere-Signature` over the **raw** body against
`WEBHOOK_INBOUND_SECRET` (read at request time): 503
`WEBHOOK_NOT_CONFIGURED` when the secret is unset, 401 on
missing/bad signature, 400 when `id`/`type` are missing. Replayed
event ids return 200 `{ deduped: true }` without reprocessing (dedup
via the `inbound_events` table, migration 003); first sight stores
the event and, when `organizationId` is present and known, records an
activity entry (`entityType: 'webhook_event'`).

**Raw body.** `app.ts` mounts `express.raw({ type: '*/*' })` for
both `/api/v1/webhooks/incoming` and `/api/v1/webhooks/stripe`
**before** the global `express.json()`, so `req.body` stays a Buffer
in both handlers. Test file: `backend/tests/webhooks.test.ts` —
**8 passed, 8 total** (crypto round-trip + tamper rejection; live
delivery to a local ephemeral-port server for all four events with
in-test signature verification; 500 endpoint retried exactly 3 times
then failed/dead-lettered; inbound valid/replay/401/503 cases).

### 4. Sandbox payments (Stripe test mode only) — `backend/src/integrations/billing.ts`, `backend/src/routes/billing.ts` (Part C)

**Never real money.** The Stripe SDK client is only constructed when
`STRIPE_SECRET_KEY` is set; when it is not set,
`createBillingClient()` returns `null` and the routes answer 503
`BILLING_NOT_CONFIGURED`. No fake checkout URL is ever produced. The
plan is `pro` (monthly), and its price id comes from
`STRIPE_PRO_PRICE_ID` — a test-mode price id from a Stripe test-mode
product; no live price id is hardcoded anywhere.

**Checkout.** `POST /api/v1/organizations/:orgId/billing/checkout`
(org_owner only, JWT) creates a real Stripe Checkout session
(`mode: 'subscription'`, `customer_email`, `client_reference_id` =
org id, `metadata: { orgId }`, and `subscription_data.metadata: { orgId }`
so later subscription events can resolve the org). Body
`{ email?, successUrl?, cancelUrl? }` — email defaults to the caller's
email, the URLs default to `<frontend>/dashboard?billing=success` /
`?billing=cancelled`. Returns `{ checkoutUrl, sessionId }`. Checkout
alone does **not** upgrade the org — the plan stays `free` until the
webhook confirms payment. The route accepts an injectable billing
client (`billingClientFactory` on `createApp` options / route options)
so tests never hit the live Stripe API.

**Subscription.** `GET /api/v1/organizations/:orgId/billing/subscription`
(org_owner only) returns the stored
`{ plan, status, stripeCustomerId?, stripeSubscriptionId? }`, defaulting
to `{ plan: 'free', status: 'none' }` when nothing is stored. This
endpoint works even when Stripe is not configured.

**Stripe webhook.** `POST /api/v1/webhooks/stripe` — NO JWT. It is
mounted in `app.ts` as a plain `app.post` with
`stripeWebhookHandler(store)` from `routes/billing.ts`, and the path
is parsed with `express.raw()` BEFORE the global `express.json()` (Part
B's raw-body mounting), so `req.body` is a Buffer and Stripe signature
verification can work. The handler reads `STRIPE_WEBHOOK_SECRET` at
request time: 503 when unset, 400 `INVALID_STRIPE_SIGNATURE` on a
bad/missing signature. Verified events are deduped by Stripe event id
(`stripe_events` table, migration 003; recorded before applying, so a
replay returns 200 `{ deduped: true }` without re-applying):

| Event | Effect |
|---|---|
| `checkout.session.completed` | plan `pro`, status `active`; stores customer + subscription ids from the session |
| `customer.subscription.updated` | status from Stripe (plan stays `pro` while active); stores ids |
| `customer.subscription.deleted` | plan `free`, status `cancelled` |
| anything else | acknowledged and recorded, applies nothing |

**Store.** `Store.getOrgBilling` / `updateOrgBilling` /
`storeStripeEvent` / `hasStripeEvent` were added to the `Store`
interface (`db/types.ts`) and implemented in both `MemoryStore` and
`PostgresStore`. Migration `db/migrations/003_step5.sql` (billing
section, appended to the file Part A/B created) adds `plan`,
`stripe_customer_id`, `stripe_subscription_id`, `subscription_status`
columns to `organizations` and a `stripe_events(event_id, type,
received_at)` table. All statements are idempotent (`IF NOT EXISTS`).

### 5. Frontend — project page attachments, dashboard webhooks + billing

- **Project page** (`frontend/app/(app)/projects/[id]/page.tsx`):
  the Attachments section now has, per attachment, an **Upload file**
  button (file input; calls the upload endpoint; the API's size/type
  errors are shown inline) and a **Download** button (downloads the
  bytes; when the attachment has no bytes yet it shows "No file stored
  for … yet — upload a file first."). The metadata form is unchanged.
- **Dashboard** (`frontend/app/(app)/dashboard/page.tsx`): for the
  first org, when the caller is an org owner, a **Webhooks** section
  (list, add form with URL + event checkboxes, delete; the secret is
  shown once after creation with a copy button and a "shown once"
  warning) and a **Billing** section (current plan/status from the
  subscription endpoint; an **Upgrade to Pro** button that calls
  checkout and navigates to the returned URL when configured, otherwise
  a clear "billing is not configured in this environment (Stripe test
  mode needs STRIPE_SECRET_KEY)" note — never a fake checkout button).
- `frontend/lib/api.ts` gained `listWebhooks` / `createWebhook` /
  `deleteWebhook`, `getSubscription` / `createCheckout`,
  `uploadAttachment` (multipart `FormData`) and `downloadAttachment`
  (returns a `Blob`), plus the `OrgWebhook`, `CreatedWebhook`,
  `BillingSubscription`, `CheckoutResponse` types and
  `WEBHOOK_EVENTS`.

## How to tell which mode is active

- **Email:** if `SMTP_HOST` + `SMTP_USER` + `SMTP_PASS` are set, sends
  go through SMTP (`isSmtpConfigured()` true, result
  `mode: 'smtp', delivered: true`); otherwise the outbox record says
  `mode: 'log'` and `delivered: false`.
- **Storage:** if `S3_BUCKET` + AWS keys are set, bytes live in S3
  (`isS3Configured()` true); otherwise they are files under
  `STORAGE_DIR` (default `./storage`).
- **Billing:** `GET /organizations/:orgId/billing/subscription` always
  answers; `POST .../billing/checkout` answers 503
  `BILLING_NOT_CONFIGURED` when Stripe is unset, and a real Stripe
  Checkout URL (test mode) when it is set. The dashboard shows the
  "not configured" note instead of an Upgrade button that goes nowhere.

## How to configure each provider

All values are placeholders in `.env.example` — never real credentials.

```bash
# Email (SMTP) — omit all four for the honestly-labelled log/outbox mode
SMTP_HOST=smtp.example.test
SMTP_PORT=587
SMTP_USER=you@example.test
SMTP_PASS=change-me
SMTP_FROM=noreply@example.test

# Storage (S3) — omit for local storage under STORAGE_DIR (default ./storage)
S3_BUCKET=your-bucket
S3_REGION=us-east-1
AWS_ACCESS_KEY_ID=change-me
AWS_SECRET_ACCESS_KEY=change-me
STORAGE_DIR=./storage

# Inbound webhooks
WEBHOOK_INBOUND_SECRET=change-me-to-a-long-random-string

# Billing — Stripe TEST MODE ONLY. Create a product + recurring price in the
# Stripe test-mode dashboard and use its test keys / test price id.
STRIPE_SECRET_KEY=sk_test_change-me
STRIPE_PRO_PRICE_ID=price_test_change-me
STRIPE_WEBHOOK_SECRET=whsec_test_change-me   # from the test-mode webhook endpoint in Stripe
```

## Test results

| Suite | Command | Result |
|---|---|---|
| Backend (full) | `cd backend && npm test` | **9 suites passed, 64 passed / 4 skipped, 68 total** |
| Backend billing | `cd backend && npx jest tests/billing.test.ts --runInBand` | **7 passed, 7 total** |
| Backend typecheck | `cd backend && npx tsc --noEmit` | Clean |
| Frontend typecheck | `cd frontend && npx tsc --noEmit` | Clean |
| Frontend build | `cd frontend && npm run build` | Compiled, **7 routes** (`/dashboard` 4.33 kB / 100 kB, `/projects/[id]` 18.6 kB / 106 kB first load) |
| OpenAPI | `python3 -c "yaml.safe_load(open('openapi/openapi.yaml'))"` | Parses, v0.5.0, 28 paths |
| Backend email/storage | `backend/tests/email-storage.test.ts` | **10 passed, 10 total** |
| Backend webhooks | `backend/tests/webhooks.test.ts` | **8 passed, 8 total** |

New backend tests, `billing.test.ts` (7) — checkout returns 503
`BILLING_NOT_CONFIGURED` and subscription defaults to free/none when
Stripe is unconfigured; checkout with a fake billing client returns
the fake URL and stores nothing yet (plan stays free until the
webhook); Stripe webhook with a REAL test signature (built with the
Stripe SDK test helper `stripe.webhooks.generateTestHeaderString`)
for `checkout.session.completed` upgrades the org to pro/active, and
a replay of the same event returns `{ deduped: true }` with no
duplicate application; bad signature returns 400
`INVALID_STRIPE_SIGNATURE` and changes nothing; missing webhook secret
returns 503; `customer.subscription.deleted` downgrades the org to
free/cancelled; non-owners get 403 on checkout/subscription and
unauthenticated callers get 401. No test hits the live Stripe API —
the webhook tests run against the real `createApp` mounting, so the
raw-body path (`express.raw` before `express.json`) is exercised, not
assumed.

The 4 skipped backend tests are the Postgres integration suite
(`backend/tests/postgres.test.ts`): they run only when `DATABASE_URL`
is set. In CI the `postgres-integration` job starts a postgres:16
service container and sets it, so the suite applies migrations 001 +
002 + 003 and the seed and exercises the PostgresStore against a real
database — including, for the first time, the billing store methods
and the 003 billing columns (not yet run against real Postgres
anywhere; see "Known limitations").

## Known limitations

- **No real email / S3 / Stripe credentials exist in this repo.**
  Email in log mode is not delivered, local storage is dev-only, and
  Stripe is test mode only — none of these paths has been run against
  a real provider account. The honest-mode labelling is the point:
  nothing in Step 5 claims a delivery, upload, or payment that did
  not happen.
- **No calendar integration — explicitly not built.** The outbound
  webhook path is the calendar-adjacent integration: subscribe to
  `task.created` / `task.updated` and create calendar events in the
  receiving system. There is no Google Calendar / Outlook code, token,
  or endpoint.
- **Stripe is test mode only, never real money.** There is no live
  secret key, no live price id, and no checkout flow that could take
  a real payment. A production rollout would need live keys via the
  host's secret manager, a live price id, and a review of the webhook
  handler's org-resolution fallback (events without an org id in
  metadata are acknowledged but apply nothing).
- **Postgres billing path is code-reviewed only, not live-tested
  here.** There is no Postgres in this VM, so `getOrgBilling` /
  `updateOrgBilling` / `storeStripeEvent` / `hasStripeEvent` in
  `PostgresStore` and the 003 billing DDL have not run against a real
  database. The first run is the CI `postgres-integration` job.
- **Single-process Stripe dedup window.** `storeStripeEvent` records
  the event before applying it, and the `stripe_events` primary key
  makes concurrent duplicate inserts a no-op — but applying the event
  and recording it are not in one transaction, so a crash between the
  two could leave an event recorded-but-unapplied. The same
  record-then-apply shape is used for inbound webhooks.
- **Frontend integrations verified by build/typecheck, not a live
  browser check.** The dashboard Webhooks/Billing sections and the
  attachment upload/download buttons compile and typecheck, and the
  server side of each flow is covered by tests, but nobody has clicked
  Upgrade to Pro or uploaded a file in a browser in this VM. The UI
  is defensive (API errors are shown inline; a 503 shows the
  "not configured" note instead of a dead button).
- **Outbound webhook delivery retries via the Step 4 job queue**
  (attempts=3, backoff, dead-lettered after final failure), but in
  the in-memory queue a process restart loses waiting jobs — the same
  dev-only limitation as Step 4; production uses Redis/BullMQ.
