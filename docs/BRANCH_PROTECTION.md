# Branch protection for `main`

> **Status: documented, NOT applied.** Branch protection cannot be
> enforced from inside the repository — there is no file or setting
> in git that turns it on. It lives on GitHub's servers and has to be
> enabled in the GitHub UI (or via the GitHub API with a personal
> access token). Nobody has applied it yet. **Do not treat `main` as
> protected until the steps below have been done and the rule shows
> up in the repository settings.** Until then, the protection is a
> habit, not a guarantee: never commit directly to `main`, and always
> merge through a pull request with green CI (see
> `docs/CONTRIBUTING.md`).

## What to turn on

Repository: the WorkSphere repo on GitHub (owner `kshitiz-namdeo94`).
Rule name / branch pattern: `main`.

1. **Require a pull request before merging**
   - On. Direct pushes to `main` are blocked; every change arrives
     via a pull request.
   - Required approvals: **1** (the code owner, `kshitiz-namdeo94`
     — see `.github/CODEOWNERS`). A PR cannot be merged without that
     review.
   - Dismiss stale pull request approvals when new commits are
     pushed: on.
   - Require review from Code Owners: on.
2. **Require status checks to pass before merging**
   - On. All five CI jobs must be green — these are the job names in
     `.github/workflows/ci.yml`:
     - `backend`
     - `python`
     - `frontend-typecheck`
     - `postgres-integration`
     - `docker-build`
   - Require branches to be up to date before merging: on. A PR
     that is behind `main` must be updated (merge or rebase) and
     re-checked before it can merge.
   - The required list is the five jobs above, not all eight CI
     jobs: `lint` and `build` also run on every PR and should be
     green before merging, but they are advisory here; `security`
     is best-effort (`continue-on-error`) and can never be a
     blocking check — a failed scan is read in the job log and
     fixed by hand, it never blocks the merge by itself.
3. **Include administrators**
   - On. The rules apply to the repository owner too — nobody,
     including the admin, can push straight to `main` or skip the
     checks.
4. **Block force pushes** — on. History on `main` cannot be rewritten.
5. **Block deletions** — on. The `main` branch cannot be deleted.

Do **not** turn on "Require signed commits" or "Restrict who can push
to matching branches" for this project — the first adds signing setup
the learner workflow does not use yet, and the second is unnecessary
while there is a single contributor.

## Step-by-step: turning it on in the GitHub UI

1. Open the WorkSphere repository on github.com and sign in as
   `kshitiz-namdeo94`.
2. Click **Settings** (top menu of the repository page).
3. In the left sidebar, under **Code and automation**, click
   **Branches**.
4. Under **Branch protection rules**, click **Add branch protection
   rule** (or **Add rule**).
5. In **Branch name pattern**, type `main`.
6. Tick **Require a pull request before merging**. Set **Required
   approvals** to `1`. Tick **Dismiss stale pull request approvals
   when new commits are pushed** and **Require review from Code
   Owners**.
7. Tick **Require status checks to pass before merging**. Tick
   **Require branches to be up to date before merging**. In the
   search box, add each of the five checks: `backend`, `python`,
   `frontend-typecheck`, `postgres-integration`, `docker-build`.
   (The checks only appear in the list after CI has run at least once
   on the default branch — if a name is missing, run CI on `main`
   first, then come back.)
8. Tick **Include administrators**.
9. Under **Rules applied to everyone including administrators**, tick
   **Block force pushes** and **Block deletions**.
   (On newer GitHub UI this appears as "Do not allow bypassing the
   above settings" plus the force-push / deletion blocks — tick all
   of them.)
10. Click **Create** (or **Save changes**). The rule now appears in
    the **Branch protection rules** list for `main`.
11. Verify: try pushing a commit directly to `main` — GitHub must
    reject it. Then open a pull request and confirm the merge button
    stays blocked until the review is done and all five checks are
    green.

## Alternative: via the GitHub API

The same rule can be created with a personal access token that has
the `repo` scope (never commit the token anywhere):

```bash
curl -X PUT \
  -H "Accept: application/vnd.github+json" \
  -H "Authorization: Bearer <YOUR_TOKEN>" \
  https://api.github.com/repos/kshitiz-namdeo94/<repo-name>/branches/main/protection \
  -d '{
    "required_status_checks": {
      "strict": true,
      "contexts": ["backend", "python", "frontend-typecheck", "postgres-integration", "docker-build"]
    },
    "enforce_admins": true,
    "required_pull_request_reviews": {
      "required_approving_review_count": 1,
      "dismiss_stale_reviews": true,
      "require_code_owner_reviews": true
    },
    "restrictions": null,
    "allow_force_pushes": false,
    "allow_deletions": false
  }'
```

Replace `<repo-name>` with the actual repository name. The API
returns the rule as JSON on success; a `404` usually means the token
lacks access or the repo name is wrong.

## After it is applied

Once the rule is live, update this file: change the status line at the
top to "Applied on <date> by <who>" and note the rule's settings. If
the rule is ever changed, record the change here so the documentation
and the live settings do not drift apart.
