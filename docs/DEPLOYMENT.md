# Deployment (Step 7, Assessment 11)

Short version: **there is no live deployment yet.** This page records
how a release is cut, how it is rolled back, and what to check first —
and is honest about what does not exist. A real production deploy
(host, TLS, managed secrets, verified backups, monitoring) is
Assessment 14.

## Pipeline

CI (`.github/workflows/ci.yml`, runs on every push and pull request):

| Job | What it checks | When it runs |
|---|---|---|
| `backend` | Backend typecheck (`tsc --noEmit`) + Jest/Supertest suite | Every push / PR |
| `python` | Analytics pytest suite | Every push / PR |
| `frontend-typecheck` | Frontend typecheck (`tsc --noEmit`) | Every push / PR |
| `postgres-integration` | Backend suite against a real postgres:16 service container | Every push / PR |
| `docker-build` | Compose config validation (base + prod) + `docker compose build` | Every push / PR, after `backend` + `python` |
| `lint` | Frontend `next lint`; backend `lint` (= `tsc --noEmit` — the backend has no ESLint config, so no lint tool is invented for it) | Every push / PR, in parallel |
| `security` | `npm audit --audit-level=high` (root, covering workspaces) + Python `pip-audit`; best-effort, `continue-on-error` — a failed scan never turns the pipeline red (the audit endpoint is not reachable from every network) | Every push / PR, in parallel |
| `build` | Backend + frontend production builds (`npm run build` in each workspace). No artifacts are uploaded — the frontend `.next` output is large and nothing downstream consumes it (no registry publish, no live deploy) | Every push / PR, in parallel |

The `lint`, `security`, and `build` jobs do **not** gate `docker-build`
(it needs `backend` + `python` only, as before).

Deployment (`.github/workflows/deploy.yml`) is a **gated skeleton**,
manual-only (`workflow_dispatch`):

- `deploy-staging` — prints the deployment checklist and validates the
  production compose config with placeholder secrets. Deploys nothing.
- `deploy-production` — runs after staging, under the GitHub
  `production` environment, so GitHub asks a designated reviewer to
  approve before it runs. It performs the same config validation and
  prints the rollback note. Deploys nothing.

No registry publishing is set up: there is no registry account, image
name, or credential in the repo, and none is invented. Publishing is
part of the Assessment 14 live deployment.

## Cutting a release

Releases are cut from `main`, after a step's feature branch has merged
and CI is green on `main`:

```bash
git checkout main
git pull
git tag -a vX.Y.Z -m "Step N: <what this release adds>"
git push origin vX.Y.Z
```

Use the next version number for the step being released (replace
`vX.Y.Z` — do not reuse a tag). The tag marks the exact commit that
was deployed; the deploy workflow is dispatched by hand against it.

## Rolling back

Migrations `001`, `002`, and `003` are additive only (new tables,
new columns, new indexes — no `DROP`, no renames, no column-type
changes), so rolling back code never needs a down-migration: the old
code simply ignores the new tables/columns.

Two ways back, pick one:

**1. Revert the merge commit** (preferred when the bad release is the
latest thing on `main`):

```bash
git checkout main
git pull
git log --oneline -5            # find the merge commit, e.g. abc1234
git revert -m 1 abc1234         # -m 1: revert to the first parent (pre-merge main)
git push origin main
```

**2. Redeploy the previous tag** (when the bad release is already
tagged/deployed and reverting is messier):

```bash
git fetch --tags
git checkout vX.Y.Z             # the previous good release tag
# rebuild / restart the stack from that checkout (Assessment 14 host),
# then return main to the good state with option 1
```

After either rollback, confirm CI is green on the resulting commit
and re-run the deploy workflow's staging validation before
re-dispatching production.

## What to check first (before any release)

1. **CI is green** on the exact commit being released — all jobs in
   the table above, including `docker-build`.
2. **Migrations are backwards-compatible.** New migrations must stay
   additive (add tables/columns/indexes; never drop or rename in the
   same release as the code that stops using them). If a future
   migration ever breaks that rule, the release notes must say so and
   the rollback plan must include the down-migration.
3. **Secrets are set where the host expects them** (secret manager,
   never in git, never in a `.env` file that is committed). The
   compose files require `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`,
   and `SERVICE_API_KEY`; placeholders exist only in CI.
4. **The deploy is still manual.** Until Assessment 14, nothing
   deploys itself — a human dispatches the workflow and a reviewer
   approves production.
