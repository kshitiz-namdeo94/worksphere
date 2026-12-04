# WorkSphere — Step 6: Docker and environments (Assessment 09)

Date: 2026-12-05. Environment: Node v24.22.1, npm 10.9.4, Python 3.12.3,
git 2.43.0. Branch: `feat/step-6-docker` (from `feat/step-5-integrations`,
commit 2752294, CI green).
**No Docker in this VM** — the Docker binary is not installed here and
was not installed for this step. Nothing below claims a `docker compose
up` or `docker build` ran in this VM. What runs here: YAML parsing of
all compose files, scripted Dockerfile COPY checks, clean-copy `npm ci`,
and the full test suites. The CI `docker-build` job (with the new
`docker compose config -q` steps) is the first place the images are
actually built, on push.

Step 6 is a hardening step, not a rewrite. Most of Assessment 09
already existed from Step 1: multi-stage Dockerfiles, Compose with
health checks / volumes / an internal network, and a green CI
docker-build job (after the Step 3 lockfile and `public/` fixes).
This step audits that against the handbook checklist (handbook p. 7,
Assessment 09; p. 2, §5), fixes the real gaps, and adds environments.

## 1. Audit table

| Handbook checklist item | Status | Evidence |
|---|---|---|
| Multi-stage builds | Pass | backend + frontend: `build` + `runtime` stages. analytics: single-stage, runtime only — plain Python source with no build step, so a build stage would be pointless (noted in its Dockerfile). |
| Non-root users | Pass | Every runtime stage ends with `USER app` (dedicated `app` user created in the image). Build stages run as root — normal for installing/compiling — and this is now stated in comments in each Dockerfile. |
| Health checks | Pass, one documented exception | Compose healthchecks exist and are correct against the real services: db `pg_isready`, redis `redis-cli ping`, api `GET /health`, analytics `GET /health`, web `GET /`. **Worker: no healthcheck, deliberately.** It has no HTTP endpoint and the slim image has no `ps` to check the process with. Inventing one would be fake. Its health is observed via structured logs and queue counts on `GET /api/v1/organizations/:orgId/jobs` (comment in docker-compose.yml). Healthchecks were not fired live here — no Docker in this VM. |
| Persistent volumes | Pass | `pgdata` (Postgres), `redisdata` (Redis append-only). New in Step 6: `storage_data` named volume mounted at `/app/storage` on api + worker with `STORAGE_DIR=/app/storage`, so local attachment uploads survive `docker compose down` (without `-v`; `down -v` still removes it). S3 remains the durable path for real deploys. |
| Internal networks | Pass | All services on the `internal` network. Published to the host: api 4000, analytics 8000, web 3000 only. **No database or Redis port is published anywhere** (verified by parsing the compose file — only those three `ports:` entries exist). |
| Environment templates | Pass | `.env.example` holds placeholders only. Verified: every variable the Compose file requires (`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `SERVICE_API_KEY`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `NEXT_PUBLIC_API_URL`) is present in `.env.example`. No real secret is anywhere in the repo. |
| No `latest` tags | Pass | Images: `node:20-alpine`, `python:3.12-slim`, `postgres:16-alpine`, `redis:7-alpine`. No `latest` in any Dockerfile or Compose file (`runs-on: ubuntu-latest` in CI is the runner image, not an app image). |
| Image pins / digests | Pass (recorded, not pinned) | Digests resolved 2026-12-05 from the Docker Hub API and recorded as comments (tag remains the pin — a typo'd digest would break CI; the digest is the audit record). Spot-checked here: `node:20-alpine` linux/amd64 `sha256:afdf9821…865fb` matches the Hub API response exactly, last pushed 2026-04-15. Full list: node:20-alpine manifest `sha256:fb4cd12c…372293`; python:3.12-slim manifest `sha256:5b5fe805…ec15016` (2026-11-28); postgres:16-alpine manifest `sha256:f2f98726…08afb6d` (2026-11-22); redis:7-alpine manifest `sha256:7f7d30b7…287fbe` (2026-11-12). |
| Image hygiene / build context | Pass | New per-service `.dockerignore` files: backend (node_modules, dist, .env, tests, coverage, .git, *.md), frontend (node_modules, .next, .env, .git, *.tsbuildinfo), analytics (.venv, __pycache__, *.pyc, .pytest_cache, tests, .env, .git). Scripted check: every path each Dockerfile COPYs exists in the repo and is NOT excluded by its service's .dockerignore (backend `src/` 32 files; frontend `app/`/`components/`/`lib/`/`public/` + configs all kept; analytics `__pycache__/*.pyc` correctly excluded). The frontend `COPY . .` is safe only because of its .dockerignore — the Dockerfile comment says so. |
| Reproducible builds | Pass | `npm ci` (lockfiles) in the Dockerfiles and in CI; `pip install -r requirements.txt` for analytics. Verified locally: `npm ci` in clean copies of backend and frontend passes; `pip install -r requirements.txt` in a venv passes. |

## 2. Environments

| File | When it applies | What it changes |
|---|---|---|
| `docker-compose.yml` (base) | Always | The full stack: db, redis, api, worker, analytics, web. Production image, compiled `dist/`, `NODE_ENV=production`. |
| `docker-compose.override.yml` | Automatically with plain `docker compose up` | Local dev only. api/worker run from TypeScript source via `tsx watch`; web runs `next dev`; analytics runs `uvicorn --reload`. Source dirs are bind-mounted so edits reload live; anonymous volumes keep the container's `node_modules`/`.next` from being shadowed by the host checkout. |
| `docker-compose.prod.yml` | Only with `-f docker-compose.yml -f docker-compose.prod.yml` | Production-like: `restart: unless-stopped` on all six services, documented resource limits (api/web/analytics 0.50 CPU / 512M; worker 0.25 CPU / 256M). Local storage already lives in the base file's `storage_data` volume, so it is not repeated here. |

Dev-override honesty note: the production image prunes devDependencies,
so `tsx` and the frontend's `tailwindcss`/`postcss`/`typescript` are
NOT in the image. The override's dev commands therefore install that
tooling once into the anonymous `/app/node_modules` volume on first
start (`--no-save --no-package-lock`, never touches the host checkout)
and then run the intended dev command. The literal commands from the
plan would fail on first `docker compose up` without this step; the
override file documents why. This first-start install was NOT run here
(no Docker in this VM) — first run is on the user's laptop.

```bash
# Local dev (override auto-loaded, live reload)
cp .env.example .env   # set JWT_ACCESS_SECRET, JWT_REFRESH_SECRET, SERVICE_API_KEY
docker compose up --build
# web http://localhost:3000  api http://localhost:4000/health
# analytics http://localhost:8000/health

# Production-like (no dev override; explicit files)
docker compose -f docker-compose.yml -f docker-compose.prod.yml up --build

# Stop (keeps volumes, so data + uploads survive)
docker compose down
docker compose down -v   # also removes volumes
```

**What a real production deploy STILL needs** (Assessment 14, not
built here): HTTPS / reverse proxy (TLS termination), managed secrets
(not a `.env` file on disk), backups of Postgres + storage with restore
verified by a drill, and monitoring/alerting/log aggregation. The prod
file's header comment says this. Do not point this stack at real users
or real data as-is.

Resource-limits note: Compose `deploy.resources` limits are documented
intent here — under plain `docker compose up` some deploy fields only
take effect under Swarm. They are kept so the intended ceiling for
each service is recorded in one place.

## 3. CI changes

The existing `docker-build` job already built all images. Step 6 adds
two validation steps before the build (same placeholder env vars):

```yaml
- run: docker compose config -q
- run: docker compose -f docker-compose.yml -f docker-compose.prod.yml config -q
```

No second full build with the prod override: it rebuilds the same
images (only runtime config — command/volumes/restart/limits —
differs), so config validation of both files is the right check. No
registry, deployment, or secrets were added to CI.

## 4. Security scan (light)

No image scanner is available in this VM (`docker scout` needs Docker;
`trivy` is not installed; nothing heavy was installed for this step).
Instead, the dependency audit was attempted:

- `npm audit`: **blocked by this VM's registry policy** — the audit
  endpoint returns `403 policy_denied`. No counts obtainable here, and
  nothing was fixed on the basis of it. The CI environment and the
  user's laptop can run `npm audit` normally.
- `pip audit` (`pip_audit`): **not installed** in the analytics venv;
  not installed for this step.

No lockfile was churned for informational findings.

## 5. Test results (all run here, not just by the subagent)

| Suite | Result |
|---|---|
| Backend `npm test` (Jest + Supertest) | **9 suites passed, 64 passed / 5 skipped, 69 total** |
| Backend `npx tsc --noEmit` | Clean |
| Analytics `python3 -m pytest -q` (analytics venv) | **20 passed** |
| Frontend `npx tsc --noEmit` | Clean |
| Frontend `npm run build` | Succeeds, 7 routes |
| Compose YAML parse (PyYAML) | All three compose files + `ci.yml` parse; override/prod services are subsets of base; only api/analytics/web publish ports; `storage_data` wired to api + worker |
| Dockerfile COPY check | Every COPY source exists and is not excluded by its service's `.dockerignore` |

Note on the skip count: Step 5's evidence report said 4 skipped; it is
now 5. This predates Step 6 (no diff in `backend/src/` or
`backend/tests/` against `feat/step-5-integrations`) — the postgres
suite contains the 5 skipped tests when `DATABASE_URL` is unset.

## Known limitations (Step 6 — not faked, just not yet run)

- **No live `docker compose up` / `docker build` in this VM** — Docker
  is not installed here. The first full-stack run is on the user's
  laptop with Docker Desktop (commands in §2), or the CI docker-build
  job on push (which now also validates both compose files).
- Healthchecks were reviewed against the real service endpoints but
  never fired live; the dev override's first-start dev-tooling install
  and live reload were never executed; the storage volume surviving
  `down` was never observed; prod-override runtime behaviour (restart
  policies, limits) was never observed.
- `deploy.resources` limits are documented intent (see §2 note).
- Image sizes are not claimed: no image was built here, so no measured
  size is reported. The Dockerfiles are multi-stage with pruned
  production dependencies, which is the size control in place.
- Dependency audit counts are unavailable here (see §4).
- Production HTTPS, managed secrets, backups, and monitoring are
  Assessment 14.
