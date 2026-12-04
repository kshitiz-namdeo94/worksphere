## What changed

<!-- One short paragraph per change. Say which assessment / step this
belongs to and which files it touches. Link the issue it closes, if any:
"Closes #<number>". -->

## How tested

<!-- Paste the exact commands you ran and their results. Do not write
"tests pass" without the numbers. Example: -->

- [ ] `cd backend && npm test` — result: <!-- e.g. 9 suites passed, 64 passed / 5 skipped -->
- [ ] `cd analytics && python3 -m pytest -q` — result: <!-- e.g. 20 passed -->
- [ ] `cd frontend && npx tsc --noEmit` — result: <!-- e.g. clean -->
- [ ] `npm run build` (frontend) — result: <!-- e.g. succeeds, 7 routes -->
- [ ] CI is green on this branch (all eight jobs: backend, python,
      frontend-typecheck, postgres-integration, docker-build, lint,
      security, build)

<!-- If a check does not apply (for example a docs-only change), say so
and why — do not just leave the box unticked. -->

## Tenant / security check

- [ ] Every new or changed endpoint checks the caller is a member of
      the organisation it touches (non-member gets 403/404 and learns
      nothing about whether the resource exists).
- [ ] No endpoint returns another tenant's data, and no new route is
      missing its auth/role check.
- [ ] No stack traces, credentials, or sensitive data are exposed in
      error responses or logs.
- [ ] No real secret, token, or password is committed (`.env` stays
      local; `.env.example` holds placeholders only).

## Docs / evidence updated

- [ ] `docs/evidence/step-NN-<topic>.md` written or updated with the
      commands run, the exact results, and the honest gaps (what was
      NOT verified).
- [ ] README.md / `docs/ARCHITECTURE.md` updated if behaviour or
      setup changed.
- [ ] OpenAPI spec (`openapi/openapi.yaml`) updated if any endpoint
      changed.

## Repo hygiene

- [ ] No generated-looking files added (no planning notes, no personal
      notes, no chat transcripts — private notes live outside the repo).
- [ ] No new file claims anyone other than the project owner as
      author; every commit is authored by kshitiz
      <kshitiz.namdeo1112@gmail.com>.
- [ ] Small, meaningful commits — one concern per commit, conventional
      message style (see `docs/CONTRIBUTING.md`).
