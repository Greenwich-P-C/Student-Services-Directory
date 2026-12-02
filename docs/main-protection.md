# Protecting `main`

Every change to `main` goes through a pull request, and the required checks live in one place: repository ruleset 28375446 ("main"). This page records what protects `main` today, how to move the required checks into the ruleset, and how to prove the result.

Commands use the GitHub CLI signed in as a repository admin. Run them from a scratch directory outside the repository, because they write JSON files. Set this once:

```sh
REPO=Greenwich-P-C/Student-Services-Directory
```

## Current state

Read on 2 December 2026, `main` at `1add4bd`.

| Layer | Result |
| --- | --- |
| Rulesets targeting `main` | One: ruleset 28375446, `enforcement: active`, target `~DEFAULT_BRANCH`. |
| Bypass actors | None. The API reports `current_user_can_bypass: never` for the reading account. |
| Rules in the ruleset | `deletion`, `non_fast_forward`, `required_linear_history`, `required_signatures`, and `pull_request` (0 approvals, squash only, dismiss stale reviews, resolve threads). |
| Required status checks in the ruleset | None. |
| Rules the API returns for `main` | The same five rules, all from ruleset 28375446. No organisation or enterprise ruleset applies. |
| Checks GitHub marks as required on open PRs | "Lint, typecheck, test, build" and "End-to-end (Playwright)". `zizmor`, the CodeQL checks and `.github/dependabot.yml` are not required. |
| Up-to-date requirement | A PR one commit behind `main` reported `mergeable_state: behind`. GitHub reports that state only when branches must be up to date before merging. |
| Rule suites on `main` (past month) | Two, both `pass`: the squash merges of #4 and #5 on 30 November 2026. No rejected push is on record. |
| App that reports the CI checks | GitHub Actions, app id `15368`, read from the check runs on `1add4bd`. |
| Classic branch protection | **Not read directly.** See below. |

The ruleset requires no status checks, yet GitHub treats two checks as required and enforces the up-to-date rule. So another layer requires them, and classic branch protection is the likely source, with strict mode ("require branches to be up to date before merging") on. That matches an earlier, unconfirmed recollection.

### What could not be read

`GET /repos/{repo}/branches/main/protection` needs an authenticated admin, and the review had read access to rulesets only. These stay unknown until an admin reads them:

- The exact classic settings, including `enforce_admins`.
- Whether classic protection has settings the ruleset lacks, such as restricted push access.

## Read both layers (before)

Save the originals. They are the rollback and the record for the issue.

```sh
gh api repos/$REPO/rulesets/28375446 > ruleset-before.json
gh api repos/$REPO/branches/main/protection > classic-before.json   # 404 "Branch not protected" means no classic rule
gh api "repos/$REPO/rulesets?includes_parents=true" --jq '.[] | {id, name, enforcement, source_type}'
gh api repos/$REPO/rules/branches/main --jq '[.[].type] | sort'
```

Summarise classic protection:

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
     signatures: .required_signatures.enabled,
     resolve_conversations: .required_conversation_resolution.enabled,
     lock_branch: .lock_branch.enabled}' classic-before.json
```

If `strict` is `false`, set `strict_required_status_checks_policy` to `false` in Phase 1. Otherwise keep it `true`.

## Phase 1: require the two existing checks

`PUT` replaces the whole rule list. This command builds the body from the live ruleset, so it keeps every existing rule, including a `code_scanning` rule if the static analysis work (#14) added one first. It drops any old `required_status_checks` rule and adds the new one. `bypass_actors` passes through unchanged, which is empty.

```sh
gh api repos/$REPO/rulesets/28375446 \
  | jq '{name, target, enforcement, bypass_actors, conditions,
         rules: ([.rules[] | select(.type != "required_status_checks")] + [{
           type: "required_status_checks",
           parameters: {
             strict_required_status_checks_policy: true,
             do_not_enforce_on_create: false,
             required_status_checks: [
               {context: "Lint, typecheck, test, build", integration_id: 15368},
               {context: "End-to-end (Playwright)", integration_id: 15368}
             ]
           }
         }])}' > ruleset-phase1.json
jq . ruleset-phase1.json        # check the body before sending it
gh api -X PUT repos/$REPO/rulesets/28375446 --input ruleset-phase1.json
```

Notes on the body:

- `strict_required_status_checks_policy: true` keeps strict mode.
- `integration_id: 15368` accepts the check only from GitHub Actions. Without it, any app or token that can post commit statuses could satisfy the gate with a status of the same name. A wrong id leaves the check at "Expected, waiting for status" and blocks every PR.
- The check names must match the job `name:` values in `.github/workflows/ci.yml` exactly. Renaming a job breaks the gate until the ruleset changes too.

UI path, if preferred: **Settings, Rules, Rulesets, main**. Under **Branch rules**, tick **Require status checks to pass**, tick **Require branches to be up to date before merging**, leave **Do not require status checks on creation** off, and add the two checks with source **GitHub Actions**. The check picker lists only checks that ran in the repository in the last seven days.

Read back and compare with the expected values:

```sh
gh api repos/$REPO/rulesets/28375446 > ruleset-after.json
jq '{enforcement,
     bypass_actors: (.bypass_actors | length),
     rules: ([.rules[].type] | sort),
     strict: (.rules[] | select(.type=="required_status_checks") | .parameters.strict_required_status_checks_policy),
     checks: [.rules[] | select(.type=="required_status_checks") | .parameters.required_status_checks[] | "\(.context) (\(.integration_id))"]}' ruleset-after.json
gh api repos/$REPO/rules/branches/main --jq '[.[].type] | sort'
```

Expect `enforcement: active`, `bypass_actors: 0`, `strict: true`, both checks with `(15368)`, and these rule types: `deletion`, `non_fast_forward`, `pull_request`, `required_linear_history`, `required_signatures`, `required_status_checks`, plus `code_scanning` if #14's rule is in place.

## Remove classic protection

Do this only after the Phase 1 readback matches. Compare `classic-before.json` with `ruleset-after.json` first. Every classic setting needs an equal or stricter ruleset rule:

| Classic setting | Ruleset equivalent |
| --- | --- |
| Required checks and `strict` | `required_status_checks` with the same names and `strict_required_status_checks_policy` |
| Required reviews and conversation resolution | `pull_request` |
| Linear history, signed commits | `required_linear_history`, `required_signatures` |
| Force pushes and deletion blocked | `non_fast_forward`, `deletion` |
| `enforce_admins` | Empty `bypass_actors`, which is stricter: no one bypasses |

If classic protection restricts who can push, locks the branch, or has any other setting without a match, stop and raise it in #12.

```sh
gh api -X DELETE repos/$REPO/branches/main/protection
gh api repos/$REPO/branches/main/protection     # expect 404 "Branch not protected"
gh api repos/$REPO/rules/branches/main --jq '[.[].type] | sort'   # expect required_status_checks still present
```

Ruleset rules and classic protection both apply while both exist, so the ruleset enforces the checks before this step and no gap opens.

## Phase 2: add `zizmor`

Wait until the `zizmor` job from #14 has merged and passed on `main`. A required check that never reports blocks every PR. Confirm it reported on the current `main` commit from GitHub Actions:

```sh
SHA=$(gh api repos/$REPO/commits/main --jq .sha)
gh api repos/$REPO/commits/$SHA/check-runs --jq '.check_runs[] | select(.name=="zizmor") | {name, conclusion, app: .app.id}'
```

Expect `conclusion: success` and `app: 15368`. Then append the check to the existing rule:

```sh
gh api repos/$REPO/rulesets/28375446 \
  | jq '{name, target, enforcement, bypass_actors, conditions,
         rules: (.rules | map(if .type=="required_status_checks"
                 then .parameters.required_status_checks += [{context: "zizmor", integration_id: 15368}]
                 else . end))}' > ruleset-phase2.json
jq '.rules[] | select(.type=="required_status_checks")' ruleset-phase2.json
gh api -X PUT repos/$REPO/rulesets/28375446 --input ruleset-phase2.json
```

Repeat the readback. Expect three checks.

## Verify the acceptance criteria

Run these after Phase 1 and again after Phase 2 where noted. While Vercel Git deploys are on, merging deploys to production, so close every test PR unmerged.

### 1. An admin direct push to `main` is rejected

```sh
gh api repos/$REPO --jq .permissions.admin      # expect true
git fetch origin main
git switch --detach origin/main
git commit --allow-empty -S -m "test: direct push to main, expect rejection"
git push origin HEAD:refs/heads/main            # expect rejection
git switch -                                    # leave the test commit behind
```

Sign the commit so the rejection does not rest only on the signature rule. Expect `GH013: Repository rule violations found for refs/heads/main` and `Changes must be made through a pull request`. If the push succeeds, protection is broken and the empty commit is on `main`. Report it in #12 and revert it through a PR.

Then confirm the rule suite recorded a failure:

```sh
gh api "repos/$REPO/rulesets/rule-suites?ref=refs/heads/main&time_period=day&rule_suite_result=fail" \
  --jq '.[] | {id, actor_name, after_sha, result}'
```

Expect an entry with `result: fail` and `after_sha` equal to the test commit. `gh api repos/$REPO/rulesets/rule-suites/<id>` shows which rule failed.

### 2. A red or pending required check blocks merge

Open test PRs as ready for review. A draft PR is blocked for being a draft, which proves nothing.

- Red. Branch from `main`, break one assertion in any unit test, push and open a PR. When "Lint, typecheck, test, build" fails, run:

  ```sh
  gh pr view <n> --json mergeStateStatus,statusCheckRollup --jq '{mergeStateStatus, checks: [.statusCheckRollup[] | {name, conclusion}]}'
  gh pr merge <n> --squash          # expect refusal
  gh pr merge <n> --squash --admin  # expect refusal once classic protection is gone: no bypass actors
  ```

  Expect `mergeStateStatus: BLOCKED`.
- Pending. Open a PR with a harmless change and run `gh pr merge <n> --squash` while the jobs still run. The end-to-end job takes about two minutes. Expect a refusal that names the expected checks.
- After Phase 2, add a new workflow file that only runs on `workflow_dispatch` and puts PR-controlled text into a shell step:

  ```yaml
  name: zizmor test
  on: workflow_dispatch
  permissions: {}
  jobs:
    t:
      runs-on: ubuntu-latest
      steps:
        - run: echo "${{ github.event.pull_request.title }}"
  ```

  zizmor reports this as high-severity template injection. Expect the `zizmor` check to fail and the merge to be blocked. The workflow never runs, so the repository's action and pinning policies cannot fail it first.

Close each test PR with `gh pr close <n> --delete-branch`.

### 3. Strict mode blocks an out-of-date PR

With two real PRs open, merge the first. The second then shows `mergeStateStatus: BEHIND`, and `gh pr merge <n> --squash` refuses until you click **Update branch** and the checks pass again. Do not merge a junk PR only to test this.

### 4. No gap while classic protection is removed

Post these in #12, in order: the `classic-before.json` summary, the Phase 1 readback, the deletion, then the `404` and the `rules/branches/main` readback after it.

## Rollback

If Phase 1 or 2 blocks PRs by mistake, restore the saved ruleset with its read-only fields removed:

```sh
jq '{name, target, enforcement, bypass_actors, conditions, rules}' ruleset-before.json \
  | gh api -X PUT repos/$REPO/rulesets/28375446 --input -
```

If classic protection was already deleted, recreate it from `classic-before.json` with `PUT /repos/{repo}/branches/main/protection`, or in **Settings, Branches**. Repository admins can always edit the ruleset in **Settings, Rules**. The empty bypass list means no account can skip its rules while they are active.
