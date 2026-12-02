# Protecting `main`

Every change to `main` goes through a pull request, and the required checks live in one place: repository ruleset 28375446 ("main"). This page records what protects `main` today, how to move the required checks into the ruleset, and how to prove the result.

Commands use the GitHub CLI signed in as a repository admin. Set this once:

```sh
REPO=Greenwich-P-C/Student-Services-Directory
```

## Current state

Read on 2 December 2026 with `main` at `efef1e9`.

| Layer | Result |
| --- | --- |
| Rulesets targeting `main` | One: ruleset 28375446, `enforcement: active`, target `~DEFAULT_BRANCH`. |
| Bypass actors | None. The API reports `current_user_can_bypass: never` for the reading account. |
| Rules in the ruleset | `deletion`, `non_fast_forward`, `required_linear_history`, `required_signatures`, and `pull_request` (0 approvals, squash only, dismiss stale reviews, resolve threads). |
| Required status checks in the ruleset | None. |
| Rules the API returns for `main` | The same five rules, all from ruleset 28375446. No organisation or enterprise ruleset applies. |
| `main` branch `protected` flag | `true`. GitHub sets this for classic protection and for rulesets, so it does not show which layer applies. |
| Rule suites on `main` (past month) | Two, both `pass`: the squash merges of #4 and #5 on 30 November 2026. No rejected push is on record. |
| Classic branch protection | **Not read.** See below. |

Checks that ran on PR #5 before it merged: "Lint, typecheck, test, build", "End-to-end (Playwright)", and two CodeQL jobs. That shows the checks exist and passed. It does not show they were required.

### What could not be read

The review had read access to rulesets only. It could not call `GET /repos/{repo}/branches/main/protection`, so these are unknown until an admin reads them:

- Whether classic protection exists on `main`.
- Whether it requires the two checks, and whether strict mode ("require branches to be up to date before merging") is on.
- Whether it has settings the ruleset lacks, such as restricted push access or "do not allow bypassing".

The "Deploy to production" steps in the README say a PR merges "once it is up to date", which suggests strict mode. Treat that as unconfirmed.

## Read both layers (before)

Save the originals. They are the rollback.

```sh
gh api repos/$REPO/rulesets/28375446 > ruleset-before.json
gh api repos/$REPO/branches/main/protection > classic-before.json   # 404 "Branch not protected" means no classic rule
gh api "repos/$REPO/rulesets?includes_parents=true" --jq '.[] | {id, name, enforcement, source_type}'
gh api repos/$REPO/rules/branches/main --jq '[.[].type] | sort'
```

Summarise classic protection, if it exists:

```sh
jq '{strict: .required_status_checks.strict,
     contexts: .required_status_checks.contexts,
     checks: .required_status_checks.checks,
     enforce_admins: .enforce_admins.enabled,
     reviews: .required_pull_request_reviews,
     restrictions: .restrictions,
     force_push: .allow_force_pushes.enabled,
     deletions: .allow_deletions.enabled,
     linear: .required_linear_history.enabled,
     resolve_conversations: .required_conversation_resolution.enabled}' classic-before.json
```

Confirm which app reports each check. Use the result for `integration_id` below (GitHub Actions is expected to be `15368`).

```sh
SHA=$(gh api repos/$REPO/commits/main --jq .sha)
gh api repos/$REPO/commits/$SHA/check-runs --jq '.check_runs[] | {name, conclusion, app: .app.id}'
```

## Phase 1: require the two existing checks

`PUT` replaces the whole rule list and the bypass list, so the body repeats the five existing rules unchanged and adds one rule. `bypass_actors` stays empty.

```sh
gh api -X PUT repos/$REPO/rulesets/28375446 --input - <<'JSON'
{
  "name": "main",
  "target": "branch",
  "enforcement": "active",
  "bypass_actors": [],
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "required_linear_history" },
    { "type": "required_signatures" },
    {
      "type": "pull_request",
      "parameters": {
        "allowed_merge_methods": ["squash"],
        "dismiss_stale_reviews_on_push": true,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_approving_review_count": 0,
        "required_review_thread_resolution": true
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": true,
        "do_not_enforce_on_create": false,
        "required_status_checks": [
          { "context": "Lint, typecheck, test, build", "integration_id": 15368 },
          { "context": "End-to-end (Playwright)", "integration_id": 15368 }
        ]
      }
    }
  ]
}
JSON
```

Notes on the body:

- `strict_required_status_checks_policy: true` keeps strict mode. If classic protection did not use strict mode, the owner may set it to `false`, which means PRs no longer need to be up to date.
- `integration_id: 15368` accepts the check only from GitHub Actions. Without it, any app or token with write access can post a status with the same name and satisfy the gate. If the app id from the check-runs read differs, use that id. A wrong id leaves the check at "Expected, waiting for status" and blocks every PR.
- The check names must match the job `name:` values in `.github/workflows/ci.yml` exactly. Renaming a job breaks the gate until the ruleset changes too.

UI path, if preferred: **Settings, Rules, Rulesets, main**. Under **Branch rules**, tick **Require status checks to pass**, tick **Require branches to be up to date before merging**, leave **Do not require status checks on creation** off, and add the two checks with source **GitHub Actions**. The check picker lists only checks that ran in the repository in the last seven days.

Read back and compare with the expected values:

```sh
gh api repos/$REPO/rulesets/28375446 --jq '{
  enforcement,
  bypass_actors: (.bypass_actors | length),
  rules: [.rules[].type] | sort,
  strict: (.rules[] | select(.type=="required_status_checks") | .parameters.strict_required_status_checks_policy),
  checks: [.rules[] | select(.type=="required_status_checks") | .parameters.required_status_checks[] | .context]
}'
gh api repos/$REPO/rules/branches/main --jq '[.[].type] | sort'
```

Expect `enforcement: active`, `bypass_actors: 0`, `strict: true`, the two check names, and these rule types: `deletion`, `non_fast_forward`, `pull_request`, `required_linear_history`, `required_signatures`, `required_status_checks`.

## Remove classic protection

Do this only after the readback above matches, and compare classic settings first. Every classic setting must have an equal or stricter ruleset rule. If classic protection restricted who can push, or had a setting with no ruleset rule, stop and raise it.

```sh
gh api -X DELETE repos/$REPO/branches/main/protection
gh api repos/$REPO/branches/main/protection     # expect 404 "Branch not protected"
gh api repos/$REPO/rules/branches/main --jq '[.[].type] | sort'   # expect required_status_checks still present
```

Ruleset rules apply while classic protection exists, so the ruleset already enforces the checks before this step and no gap opens.

## Phase 2: add `zizmor`

Wait until the `zizmor` job from the static analysis work (#14) has merged and passed on `main`. A required check that never reports blocks every PR. Confirm it reported on the current `main` commit:

```sh
SHA=$(gh api repos/$REPO/commits/main --jq .sha)
gh api repos/$REPO/commits/$SHA/check-runs --jq '.check_runs[] | select(.name=="zizmor") | {name, conclusion, app: .app.id}'
```

Then append it to the existing rule. Building the body from the live ruleset avoids dropping rules:

```sh
gh api repos/$REPO/rulesets/28375446 \
  | jq '{name, target, enforcement, bypass_actors, conditions,
         rules: (.rules | map(if .type=="required_status_checks"
                 then .parameters.required_status_checks += [{"context":"zizmor","integration_id":15368}]
                 else . end))}' \
  | gh api -X PUT repos/$REPO/rulesets/28375446 --input -
```

Repeat the readback. Expect three check names.

## Verify the acceptance criteria

Run these after Phase 1 and again after Phase 2 where noted. Merging a test PR deploys to production while Vercel Git deploys are on, so close every test PR unmerged.

### 1. An admin direct push to `main` is rejected

```sh
gh api repos/$REPO --jq .permissions.admin      # expect true
git fetch origin main
git switch --detach origin/main
git commit --allow-empty -S -m "test: direct push to main, expect rejection"
git push origin HEAD:refs/heads/main            # expect rejection
```

Sign the commit so the rejection is not only the signature rule. Expect `GH013: Repository rule violations found for refs/heads/main` and `Changes must be made through a pull request`. If the push succeeds, protection is broken and the empty commit is on `main`. Report it and revert it through a PR.

Then confirm the rule suite recorded a failure:

```sh
gh api "repos/$REPO/rulesets/rule-suites?ref=refs/heads/main&time_period=day&rule_suite_result=fail" \
  --jq '.[] | {id, actor_name, after_sha, result}'
```

Expect an entry with `result: fail` and `after_sha` equal to the test commit. Fetch it by id (`gh api repos/$REPO/rulesets/rule-suites/<id>`) to see the failing rule. Drop the local test commit: `git switch -`.

### 2. A red or pending required check blocks merge

Open test PRs as ready for review. A draft PR is blocked for being a draft, which proves nothing.

- Red. Branch from `main`, break one assertion in any unit test, push and open a PR. When "Lint, typecheck, test, build" fails, run:

  ```sh
  gh pr view <n> --json mergeStateStatus,statusCheckRollup --jq '{mergeStateStatus, checks: [.statusCheckRollup[] | {name, conclusion}]}'
  gh pr merge <n> --squash          # expect refusal
  gh pr merge <n> --squash --admin  # expect refusal: there are no bypass actors
  ```

  Expect `mergeStateStatus: BLOCKED`.
- Pending. Open a PR with a harmless change and run `gh pr merge <n> --squash` while the jobs still run. The end-to-end job takes about two minutes. Expect a refusal that names the expected checks.
- After Phase 2, open a PR that adds a workflow step with an unpinned action (`uses: actions/checkout@v4`). Expect the `zizmor` check to fail and the merge to be blocked.

Close each test PR with `gh pr close <n> --delete-branch`.

### 3. Strict mode blocks an out-of-date PR

With two real PRs open, merge the first. The second then shows `mergeStateStatus: BEHIND`, and `gh pr merge <n> --squash` refuses until you click **Update branch** and the checks pass again. Do not merge a junk PR only to test this.

### 4. No gap while classic protection is removed

Record these in the PR or issue comment, in order: `ruleset-before.json` and `classic-before.json` summaries, the Phase 1 readback, the deletion, and the `404` plus the `rules/branches/main` readback after it.

## Rollback

If Phase 1 blocks PRs by mistake, restore the saved body with the read-only fields removed:

```sh
jq '{name, target, enforcement, bypass_actors, conditions, rules}' ruleset-before.json \
  | gh api -X PUT repos/$REPO/rulesets/28375446 --input -
```

Repository admins can always edit the ruleset in **Settings, Rules**. The empty bypass list means no account can skip the rules while they are active.
