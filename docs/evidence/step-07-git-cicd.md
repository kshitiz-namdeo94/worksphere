# WorkSphere — Step 7: Git Collaboration + CI/CD (Assessments 10, 11)

Date: 2026-12-05. Environment: Node v24.22.1, npm 10.9.4, Python 3.12.3,
git 2.43.0. Branch: `feat/step-7-git-cicd` (from `feat/step-6-docker`).
**No Docker, no GitHub access in this VM** — nothing here was applied
to GitHub, pushed, or deployed; the branch-protection rule and the
deploy approval gate both need the user in the GitHub UI (see below).

## What Step 7 is

Most of Assessments 10 and 11 already existed in practice: feature
branches (`feat/step-N-*`), meaningful conventional commits, and CI
with backend / python / frontend-typecheck / postgres-integration /
docker-build jobs. Step 7 formalises that and fills the gaps — it
makes the collaboration and pipeline rules explicit, documented, and
enforced where possible, and adds the missing pipeline pieces. It is
not a rewrite of the history or the pipeline.

## 1. Git and engineering collaboration (Assessment 10)

| File | What it does |
|---|---|
| `.github/CODEOWNERS` | `* @kshitiz-namdeo94` — the project owner is the required reviewer for everything. |
| `.github/pull_request_template.md` | Review checklist: what changed, how tested (exact commands + results), tenant/security check, docs/evidence updated, no secrets, no generated-looking files. |
| `docs/CONTRIBUTING.md` | Branch naming (`feat/<step>-<topic>`, `fix/<topic>`, `docs/<topic>`), conventional small commits (one concern per commit), start-a-step flow (branch from the previous step branch, never commit to `main`), push-a-step flow (copy the step files in, review `git status`/`git diff --stat`, commit, push the branch, open a PR, wait for CI green, merge), merge-conflict resolution with exact git commands, and the professional-repo rule (no generated planning files, no personal notes, no secrets — private notes live outside the repo). |
| `.github/ISSUE_TEMPLATE/bug_report.md`, `feature_request.md` | Short templates: environment, steps to reproduce, expected/actual (bug); problem, proposal, acceptance criteria (feature). |
| `docs/BRANCH_PROTECTION.md` | Exact settings to turn on in GitHub for `main`, step-by-step. See §2 — **documented, NOT applied**. |

### History check (verified here)

- `git log --format='%an <%ae>' | sort | uniq -c` → **40 commits, all
  `kshitiz <kshitiz.namdeo1112@gmail.com>`**. No commit is authored by
  anyone else, and no file claims any other author.
- `git log --oneline` shows meaningful conventional commits across
  Steps 1–6; no history was rewritten for this step.

### Secret scan (verified here, against tracked files)

Commands run from the repo root:

```bash
git grep -nE 'AKIA[0-9A-Z]{16}|BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY|password\s*=\s*["'][^"']+["']|api_key\s*[:=]\s*["'][A-Za-z0-9]{16,}' -- ':!*.md'
git grep -nE '(JWT_ACCESS_SECRET|JWT_REFRESH_SECRET|SERVICE_API_KEY|STRIPE_SECRET_KEY|AWS_SECRET_ACCESS_KEY|SMTP_PASS)\s*=\s*[^ <][^ ]*' -- ':!*.md'
git grep -nE 'eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|ghp_[A-Za-z0-9]{20,}|sk-(live|test)-[A-Za-z0-9]{10,}|AKIA[0-9A-Z]{16}'
git ls-files | grep -E '^\.env'
```

Result: **no real secrets found.** The key-pattern scan returned no
matches. The secret-name scan returned only placeholders and test
fixtures: `.env.example` uses `<redacted>` placeholders, and the
backend tests use `test-access-secret` / `test-refresh-secret` /
`test-service-key` / `test-stripe-secret`. Only `.env.example` is
tracked; no real `.env` is in git (`.env` is gitignored).

## 2. Branch protection — documented, NOT applied

Branch protection cannot be enforced from inside the repository —
there is no file or setting in git that turns it on. It lives on
GitHub's servers and has to be enabled in the GitHub UI (or via the
GitHub API with a personal access token). Nobody has applied it yet.
**Do not treat `main` as protected until the steps in
`docs/BRANCH_PROTECTION.md` have been done and the rule shows up in
the repository settings.**

The rule to create (Settings > Branches > Add rule, pattern `main`):
require a pull request before merging (1 approval, dismiss stale
approvals, require review from code owners), require status checks
`backend`, `python`, `frontend-typecheck`, `postgres-integration`,
`docker-build` to pass with branches up to date, include
administrators, block force pushes and deletions. The required list
is those five jobs, not all eight CI jobs: `lint` and `build` also
run on every PR and should be green before merging, but they are
advisory here; `security` is best-effort (`continue-on-error`) and
can never be a blocking check. Until the rule is applied, the
protection is a habit, not a guarantee: never commit directly to
`main`, and always merge through a pull request with green CI.

## 3. CI/CD pipeline (Assessment 11)

Existing jobs in `.github/workflows/ci.yml` (runs on every push and
pull request) were **not changed in behaviour**. Three jobs were
added; they run in parallel and do not gate `docker-build` (which
still needs `backend` + `python` only).

| Job | What it checks | When it runs |
|---|---|---|
| `backend` | Backend typecheck + Jest/Supertest suite | Every push / PR |
| `python` | Analytics pytest suite | Every push / PR |
| `frontend-typecheck` | Frontend `tsc --noEmit` | Every push / PR |
| `postgres-integration` | Backend suite against a real postgres:16 service container | Every push / PR |
| `docker-build` | Compose config validation (base + prod) + `docker compose build` | Every push / PR, after `backend` + `python` |
| `lint` (new) | Frontend `next lint`; backend `lint` (= `tsc --noEmit` — the backend has no ESLint config, so no lint tool is invented for it; `backend/package.json` gained a `lint` script that runs `tsc --noEmit`) | Every push / PR, in parallel |
| `security` (new) | `npm audit --audit-level=high` (root, covering workspaces) + Python `pip-audit` (installed on the fly); every step `continue-on-error: true`, so a failed scan never turns the pipeline red | Every push / PR, in parallel |
| `build` (new) | Backend + frontend production builds (`npm run build` in each workspace). No artifacts are uploaded — the frontend `.next` output is large and nothing downstream consumes it (no registry publish, no live deploy) | Every push / PR, in parallel |

Both workflow files parse as YAML (PyYAML `yaml.safe_load`):
`ci.yml` has jobs `backend, python, frontend-typecheck,
postgres-integration, docker-build, lint, security, build`
(`docker-build` still `needs: [backend, python]`; new jobs have no
`needs`); `deploy.yml` has `deploy-staging` (manual dispatch only)
and `deploy-production` (`needs: [deploy-staging]`,
`environment: production`).

### Deploy skeleton — gated, deploys nothing

`.github/workflows/deploy.yml` is manual-only (`workflow_dispatch`):
`deploy-staging` prints the deployment checklist and validates the
production compose config with placeholder secrets; `deploy-production`
runs after it under the GitHub `production` environment, so GitHub asks
a designated reviewer to approve before it runs, then performs the
same validation and prints the rollback note. **Neither job deploys
anything.** There is no hosting provider, domain, registry, or
credential in the repo, and none is invented. A live deployment is
Assessment 14.

`docs/DEPLOYMENT.md` records the release procedure (tag `vX.Y.Z`
from `main` after a step merges), the rollback procedure (revert the
merge commit with `git revert -m 1 <merge-sha>`, or redeploy the
previous tag), and the pre-release checks (CI green, migrations
backwards-compatible, secrets in the host's secret manager).
Migrations 001–003 are additive only — `grep` for `DROP`/`RENAME`
across all three files found nothing, only `CREATE TABLE/INDEX`,
`ADD COLUMN IF NOT EXISTS`, and one backfill `UPDATE` — so rolling
back code never needs a down-migration.

## 4. Test results (all run here, by the coordinator)

| Suite | Result |
|---|---|
| Backend `npm test` (Jest + Supertest) | **9 suites passed, 64 passed / 5 skipped, 69 total** (unchanged from Step 6) |
| Backend `npx tsc --noEmit` | Clean |
| Backend `npm --workspace backend run build` | Exit 0 |
| Analytics `python3 -m pytest -q` (analytics venv) | **20 passed** (1 warning) |
| Frontend `npx tsc --noEmit` | Clean |
| Frontend `npm run build` | Succeeds, 7 routes |
| Frontend `npm --workspace frontend run lint` (new lint job command) | Exit 0 — 2 `react-hooks/exhaustive-deps` warnings (pre-existing, in `dashboard/page.tsx:50` and `projects/[id]/page.tsx:233`; warnings, not errors, so the job stays green) |
| Backend `npm --workspace backend run lint` (new lint job command) | Exit 0, clean |
| Workflow YAML parse (PyYAML) | Both files parse; job lists as in §3 |
| Secret scan + history check | §1 — clean |

## Known limitations (Step 7 — not faked, just not yet done)

- **Branch protection is not applied** — it needs the user in the
  GitHub UI (docs/BRANCH_PROTECTION.md). Until then `main` is
  protected by habit only.
- **No registry publishing** — no registry account, image name, or
  credential exists. The handbook lists registry publishing under
  Assessment 11; it is deferred to the Assessment 14 live deployment
  rather than invented here.
- **No live deployment** — the deploy workflow is a gated skeleton.
  The `production` environment also needs its required reviewers
  configured in GitHub before the approval gate does anything; with
  no reviewers configured the gate does nothing.
- **Security scans are best-effort** — `npm audit` returns 403 under
  this VM's registry policy (same as Step 6), which is exactly why
  the job uses `continue-on-error`; `pip-audit` is not installed in
  the analytics venv here and is installed on the fly in CI. No scan
  counts are claimed from this VM.
- **The new CI jobs have not run in GitHub Actions yet** — they run
  on the next push. They were run locally with the exact commands CI
  uses (§4), but the first real CI run is the proof.
- **Lint warnings** — the two `react-hooks/exhaustive-deps` warnings
  are pre-existing (Step 2 evidence) and were left as warnings
  rather than fixed in this step, since fixing them would change
  component behaviour and belongs to a frontend step.
