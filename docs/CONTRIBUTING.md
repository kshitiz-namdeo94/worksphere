# Contributing to WorkSphere

WorkSphere is a learner project built step by step (one assessment per
step). This guide is how a step goes from an idea to a merged pull
request — and how the repository stays looking like a normal
professional project.

## Branches

Never commit directly to `main`. Every change happens on a branch,
and every branch is merged through a pull request after CI is green.

Branch names:

| Prefix | Use | Example |
|---|---|---|
| `feat/<step>-<topic>` | A new assessment step or feature | `feat/step-7-collaboration` |
| `fix/<topic>` | A bug fix | `fix/refresh-token-expiry` |
| `docs/<topic>` | Documentation only | `docs/contributing-guide` |

## Starting a step

1. Make sure you are on the previous step's branch and it is up to
   date, then branch from it — never from `main`, and never start a
   step on top of uncommitted work:

   ```bash
   git checkout feat/step-6-docker
   git pull
   git checkout -b feat/step-7-collaboration
   ```

2. Work in small, meaningful commits — one concern per commit, so the
   history reads like a story and any single commit can be reverted
   on its own. Commit early and often; do not squash a whole step
   into one giant commit.

## Commit messages

Conventional style: `<type>(<scope>): <short summary>`.

- Types: `feat` (new behaviour), `fix` (bug fix), `test`, `docs`,
  `chore` (tooling / dependencies), `deps`.
- Scope: the area touched — `api`, `web`, `db`, `ci`, `docker`,
  `analytics`, `integrations`, `realtime`, `jobs`, `openapi`.
- Summary: imperative, lowercase, no full stop, under ~72 characters.

Examples:

```text
feat(api): enqueue notification and reminder jobs on task events
fix(db): store refresh-token expiry as an ISO timestamp, not to_timestamp(ms/1000)
docs: Step 6 evidence report, README Docker environments, architecture update
```

Every commit is authored by kshitiz <kshitiz.namdeo1112@gmail.com>.
Check before pushing:

```bash
git log --format='%an <%ae>' | sort -u
```

## Pushing a step

WorkSphere is developed in steps and each step is delivered as a set
of files, so the push flow is:

1. Copy the step's files into your local repo folder (the same folder
   you have used for every step — replace files in place, do not
   create a new folder per step).
2. Review what changed before committing — never `git add .` blind:

   ```bash
   git status
   git diff --stat
   ```

3. Commit in small meaningful pieces (see "Commit messages" above).
4. Push the branch and open a pull request against `main`:

   ```bash
   git push -u origin feat/step-7-collaboration
   ```

   Then open the PR on GitHub (the push output prints a link, or use
   **Pull requests → New pull request**). Fill in the PR template:
   what changed, how tested (exact commands + results), the
   tenant/security check, and docs/evidence updated.
5. Wait for CI to go green on the PR — all eight jobs: `backend`,
   `python`, `frontend-typecheck`, `postgres-integration`,
   `docker-build`, `lint`, `security`, `build`. Fix failures on the
   same branch and push again; do not merge while CI is red. (The
   branch-protection rule requires the first five of those to pass —
   see `docs/BRANCH_PROTECTION.md`. `security` is best-effort, so it
   is not a required check, but a PR should not be merged with it
   failing either.)
6. Merge the PR (squash-merge is off — keep the step's commit
   history), then delete the branch.

## Resolving a merge conflict

Conflicts happen when the same lines changed on two branches. Resolve
them on your branch, never by force-pushing over `main`.

```bash
# 1. Bring main into your branch (or rebase onto it — pick one)
git checkout feat/step-7-collaboration
git fetch origin
git merge origin/main
# git rebase origin/main   # alternative to merge; use one, not both

# 2. Git marks the conflicting files. Open each one, find the
#    <<<<<<< / ======= / >>>>>>> markers, and keep the correct code
#    (usually a mix of both sides, not just one side).
#    Do not leave any marker in the file.

# 3. After editing, mark each file resolved and finish the merge:
git add <file>...
git commit            # for a merge; a rebase continues with `git rebase --continue`

# 4. If you merged the wrong way and want to start over:
git merge --abort     # only before you commit the merge

# 5. Push the resolved branch and let CI run again:
git push
```

If a conflict is in a generated file (a lockfile, for example), the
safe fix is usually to regenerate it rather than hand-editing the
conflict markers: `rm <file> && npm install` (or the equivalent for
that file), then `git add` the regenerated result.

## Secrets

Never commit a real secret or token — no `.env`, no API key, no
password, no private key. `.env` is gitignored; `.env.example` holds
placeholders only. If a secret is ever committed by mistake, rotate
(revoke and reissue) it immediately — deleting the commit does not
un-leak it — and tell the reviewer in the PR.

## Keeping the repo professional

The repository must read like a normal professional project. That
means:

- **No generated-looking planning files** — no step plans, no task
  lists, no "what to do next" notes in the repo.
- **No personal notes** — private notes, drafts, and working notes
  live outside the repo (a local folder, not committed).
- **No secrets** — see above.
- **No non-owner authorship** — no file claims anyone other than the
  project owner as author, and no commit is authored by one.
- **Meaningful history** — small commits with clear messages, in the
  style above. If the history ever needs cleaning up (for example a
  wrong author on a commit), rewrite it locally with
  `git rebase -i` / `git filter-branch` *before* pushing, never by
  force-pushing a shared branch.

What *does* belong in the repo: source code, tests, config, Docker
files, CI workflows, the OpenAPI spec, README, architecture and
database docs, and one evidence report per step under
`docs/evidence/` recording what was run, the exact results, and the
honest gaps (what was not verified).
