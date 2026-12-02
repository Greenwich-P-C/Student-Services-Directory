# Protecting `main`

Every change to `main` goes through a pull request, and the required checks live in one place: repository ruleset 28375446 ("main"). This page records what protects `main` today, how to move the required checks into the ruleset, and how to prove the result.

## Before you start

- Sign in to the GitHub CLI as a repository admin.
- One person edits ruleset 28375446 at a time. The static analysis work (#14) also edits it to add a `code_scanning` rule. Do that change and this one in sequence, not side by side, because each `PUT` replaces the whole rule list.
- Run the commands in bash or zsh from an empty scratch directory. The JSON files stay there as the record for #12. The Git steps use a fresh clone inside it.

```sh
REPO=Greenwich-P-C/Student-Services-Directory
```

## Current state

Read on 2 December 2026, `main` at `1add4bd`.

| Layer | Result |
| --- | --- |
| Rulesets targeting `main` | One: ruleset 28375446, `enforcement: active`, target `~DEFAULT_BRANCH`. |
| Bypass actors | `[]`. The API reports `current_user_can_bypass: never` for the reading account. |
| Rules in the ruleset | `deletion`, `non_fast_forward`, `required_linear_history`, `required_signatures`, and `pull_request` (0 approvals, squash only, dismiss stale reviews, resolve threads). |
| Required status checks in the ruleset | None. |
| Rules the API returns for `main` | The same five rules, all from ruleset 28375446. No organisation or enterprise ruleset applies. |
| Checks GitHub marks as required on open PRs | "Lint, typecheck, test, build" and "End-to-end (Playwright)". `zizmor`, the CodeQL checks and `.github/dependabot.yml` are not required. |
| Out-of-date PRs | A PR one commit behind `main` reported `mergeable_state: behind`. |
| App that reports the CI checks | GitHub Actions, app id `15368`, read from the check runs on `1add4bd`. |
| Classic branch protection | **Not read.** See below. |

The ruleset requires no status checks, yet GitHub treats two checks as required. So another layer requires them, most likely classic branch protection. The `behind` state suggests strict mode ("require branches to be up to date before merging") is on, but it does not prove which layer sets it.

`GET /repos/{repo}/branches/main/protection` needs an authenticated admin, and this review could read rulesets only. The admin read below settles the classic settings, including strict mode.

## Read both layers

```sh
gh api repos/$REPO/rulesets/28375446 > ruleset-before.json
gh api repos/$REPO/branches/main/protection > classic-before.json   # 404 "Branch not protected" means no classic rule
gh api "repos/$REPO/rulesets?includes_parents=true" --jq '.[] | {id, name, enforcement, source_type}'
gh api repos/$REPO/rules/branches/main > rules-before.json
```

Summarise classic protection:

```sh
jq '{strict: .required_status_checks.strict,
     checks: .required_status_checks.checks,
     enforce_admins: .enforce_admins.enabled,
     reviews: .required_pull_request_reviews,
     restrictions: .restrictions,
     force_push: .allow_force_pushes.enabled,
     deletions: .allow_deletions.enabled,
     block_creations: .block_creations.enabled,
     linear: .required_linear_history.enabled,
     signatures: .required_signatures.enabled,
     resolve_conversations: .required_conversation_resolution.enabled,
     lock_branch: .lock_branch.enabled}' classic-before.json
```

Carry the measured strict setting through every later step. If there is no classic rule, keep strict mode on.

```sh
STRICT=$(jq 'if .required_status_checks then .required_status_checks.strict else true end' classic-before.json)
echo "strict mode: $STRICT"
```

## Phase 1: require the two existing checks

Build the body from a fresh read of the live ruleset. The filter keeps every existing rule and the bypass list as they are, drops any old `required_status_checks` rule, and adds the new one.

```sh
gh api repos/$REPO/rulesets/28375446 > live-phase1.json
jq --argjson strict "$STRICT" '{name, target, enforcement, bypass_actors, conditions,
     rules: ([.rules[] | select(.type != "required_status_checks")] + [{
       type: "required_status_checks",
       parameters: {
         strict_required_status_checks_policy: $strict,
         do_not_enforce_on_create: false,
         required_status_checks: [
           {context: "Lint, typecheck, test, build", integration_id: 15368},
           {context: "End-to-end (Playwright)", integration_id: 15368}
         ]
       }
     }])}' live-phase1.json > ruleset-phase1.json
jq -e '.bypass_actors == []' ruleset-phase1.json     # must print true
jq . ruleset-phase1.json                             # read the body before sending it
```

Send it only if nobody changed the ruleset since the read:

```sh
if [ "$(gh api repos/$REPO/rulesets/28375446 --jq .updated_at)" = "$(jq -r .updated_at live-phase1.json)" ]; then
  gh api -X PUT repos/$REPO/rulesets/28375446 --input ruleset-phase1.json > /dev/null && echo sent
else
  echo "The ruleset changed since it was read. Start Phase 1 again."
fi
```

Notes on the body:

- `integration_id: 15368` accepts the check only from GitHub Actions. Without it, any app or token that can post commit statuses could satisfy the gate with a status of the same name. A wrong id leaves the check at "Expected, waiting for status" and blocks every PR.
- The check names must match the job `name:` values in `.github/workflows/ci.yml` exactly. Renaming a job breaks the gate until the ruleset changes too.

UI path, if preferred: **Settings, Rules, Rulesets, main**. Under **Branch rules**, tick **Require status checks to pass**. Tick **Require branches to be up to date before merging** only if `STRICT` is `true`. Leave **Do not require status checks on creation** off, and add the two checks with source **GitHub Actions**. The check picker lists only checks that ran in the repository in the last seven days.

### Read back Phase 1

Compare the whole ruleset with the body that was sent, not only the rule types:

```sh
gh api repos/$REPO/rulesets/28375446 > ruleset-after-phase1.json
diff <(jq -S '{enforcement, bypass_actors, conditions, rules}' ruleset-phase1.json) \
     <(jq -S '{enforcement, bypass_actors, conditions, rules}' ruleset-after-phase1.json) && echo MATCH
jq -e '.bypass_actors == []' ruleset-after-phase1.json
```

Expect `MATCH` and `true`. Any difference other than a field GitHub fills with a default value means stop and fix the ruleset before going on. Then confirm what applies to `main` now, with each rule's source:

```sh
gh api repos/$REPO/rules/branches/main --jq '.[] | {type, ruleset_id, parameters}'
```

## Remove classic protection

Do this only after the Phase 1 readback shows `MATCH`. Compare `classic-before.json` with `ruleset-after-phase1.json` setting by setting. Each classic setting needs an equal or stricter ruleset rule:

| Classic setting | Ruleset rule that must match or be stricter |
| --- | --- |
| `required_status_checks.checks` and `strict` | `required_status_checks`: the same check names, and `strict_required_status_checks_policy` equal to `STRICT` |
| `required_pull_request_reviews` | `pull_request`: `required_approving_review_count` at least the classic count, `dismiss_stale_reviews_on_push`, `require_code_owner_review` and `require_last_push_approval` true wherever classic had them |
| `required_conversation_resolution` | `pull_request.required_review_thread_resolution` |
| `required_linear_history`, `required_signatures` | `required_linear_history`, `required_signatures` |
| `allow_force_pushes: false`, `allow_deletions: false` | `non_fast_forward`, `deletion` |
| `block_creations: true` | `creation` |
| `lock_branch: true` | `update` |
| `enforce_admins` | `bypass_actors: []`, which is stricter: no one bypasses |
| `restrictions` (who may push) | No ruleset rule here. If it is set, stop and raise it in #12 |

If any row does not match, stop and raise it in #12.

```sh
gh api -X DELETE repos/$REPO/branches/main/protection
gh api repos/$REPO/branches/main/protection                       # expect 404 "Branch not protected"
gh api repos/$REPO/rules/branches/main > rules-after-delete.json
jq '.[] | {type, ruleset_id, parameters}' rules-after-delete.json  # expect required_status_checks from 28375446
```

Ruleset rules and classic protection both apply while both exist, so the ruleset enforces the checks before this step and no gap opens.

## Phase 2: add `zizmor`

Wait until the `zizmor` job from #14 has merged and passed on `main`. A required check that never reports blocks every PR. Confirm it reported on the current `main` commit from GitHub Actions:

```sh
SHA=$(gh api repos/$REPO/commits/main --jq .sha)
gh api repos/$REPO/commits/$SHA/check-runs --jq '.check_runs[] | select(.name=="zizmor") | {name, conclusion, app: .app.id}'
```

Expect `conclusion: success` and `app: 15368`. Then add the check to the existing rule. The filter adds it only once, so a retry does not duplicate it:

```sh
gh api repos/$REPO/rulesets/28375446 > live-phase2.json
jq '{name, target, enforcement, bypass_actors, conditions,
     rules: (.rules | map(if .type == "required_status_checks"
       and (.parameters.required_status_checks | any(.context == "zizmor") | not)
       then .parameters.required_status_checks += [{context: "zizmor", integration_id: 15368}]
       else . end))}' live-phase2.json > ruleset-phase2.json
jq '.rules[] | select(.type == "required_status_checks")' ruleset-phase2.json
```

Send it with the same `updated_at` guard as Phase 1, using `live-phase2.json` and `ruleset-phase2.json`. Then repeat the readback with `ruleset-after-phase2.json`. Expect `MATCH` and three checks.

## Verify the acceptance criteria

While Vercel Git deploys are on, any merge to `main` deploys to production. The negative tests below never merge. They use GitHub's own merge state and required-check status as evidence, not a merge attempt.

### 1. An admin direct push to `main` is rejected

Use a fresh clone, and push with the GitHub CLI's credential so the push identity is the admin account checked here:

```sh
gh api user --jq .login                         # the account that will push
gh api repos/$REPO --jq .permissions.admin      # expect true
gh repo clone $REPO push-probe -- --depth 1
cd push-probe
git status --short                              # expect no output
echo "Direct-push probe, $(date -u +%FT%TZ). Expect rejection." > push-probe.txt
git add push-probe.txt
git commit -S -m "test: direct push to main, expect rejection"
git rev-parse HEAD                              # record the probe SHA
git -c credential.helper= -c credential.helper='!gh auth git-credential' \
  push https://github.com/$REPO.git HEAD:refs/heads/main
cd ..
```

The commit is signed and adds a real file, so the rejection does not rest on the signature rule, and a revert would have something to undo. Expect `GH013: Repository rule violations found for refs/heads/main` and `Changes must be made through a pull request`.

If the push succeeds, stop the cutover. Record the probe SHA, check in Vercel whether it started a production deployment, raise it in #12, and remove `push-probe.txt` through a PR.

Then find the rule suite for the probe and check which rule failed:

```sh
gh api "repos/$REPO/rulesets/rule-suites?ref=refs/heads/main&time_period=day&rule_suite_result=fail" \
  --jq '.[] | {id, actor_name, after_sha, result}'
gh api repos/$REPO/rulesets/rule-suites/<id> \
  --jq '{actor_name, after_sha, result, failed: [.rule_evaluations[] | select(.result == "fail") | {rule: .rule_type, source: .rule_source.type, ruleset: .rule_source.id}]}'
```

Expect `actor_name` to match the pushing account, `after_sha` to match the probe SHA, `result: fail`, and a failed `pull_request` rule from ruleset 28375446.

### 2. A red or pending required check blocks merge

Open each test PR as ready for review, from a branch of a fresh clone. A draft is blocked for being a draft, which proves nothing. Break one check per PR so the evidence names that check:

| Test PR | Change | Check that should block |
| --- | --- | --- |
| A | Break one assertion in a unit test under `tests/` | "Lint, typecheck, test, build" |
| B | Break one assertion in an end-to-end test under `e2e/` | "End-to-end (Playwright)" |
| C, after Phase 2 | Add the workflow below | `zizmor` |

For PR C, add `.github/workflows/zizmor-probe.yml`. It only runs on manual dispatch, so the repository's action and pinning policies cannot fail it first, and zizmor still reports the template injection as high severity:

```yaml
name: zizmor probe
on: workflow_dispatch
permissions: {}
jobs:
  probe:
    runs-on: ubuntu-latest
    steps:
      - run: echo "${{ github.event.pull_request.title }}"
```

For each PR, once its target check has failed and the other required checks have passed:

```sh
gh pr checks <n> --repo "$REPO" --required
gh pr view <n> --repo "$REPO" --json mergeStateStatus --jq .mergeStateStatus   # expect BLOCKED
```

Also save a screenshot of the PR's merge box. It should name the failing required check and offer no merge button. Do not run `gh pr merge` or the merge API, and never `--admin`. If the gate were missing, those would merge the broken PR.

For the pending case, use PR B. The end-to-end job is the slowest, so there is a window where the other required checks have passed and it is still running. Record the same two commands and a merge-box screenshot in that window. Expect the end-to-end check as pending and `BLOCKED`.

Close each test PR with `gh pr close <n> --repo "$REPO" --delete-branch`.

### 3. Strict mode blocks an out-of-date PR

Run this only if `STRICT` is `true`. With two real PRs open, merge the first. The second then shows `mergeStateStatus: BEHIND` and its merge box asks for **Update branch**. Do not merge a junk PR only to test this.

### 4. No gap while classic protection is removed

Post these in #12, in order: the `classic-before.json` summary and `STRICT`, the Phase 1 `MATCH` readback, the deletion, then the `404` and `rules-after-delete.json`.

## Rollback

Change only the rule that went wrong, starting from a fresh read of the live ruleset. Use the `updated_at` guard and readback from Phase 1 for each change. `ruleset-before.json` is a record, not a restore body, because it predates any later change such as a `code_scanning` rule.

- Phase 2 went wrong: remove only `zizmor`.

  ```sh
  gh api repos/$REPO/rulesets/28375446 \
    | jq '{name, target, enforcement, bypass_actors, conditions,
           rules: (.rules | map(if .type == "required_status_checks"
             then .parameters.required_status_checks |= map(select(.context != "zizmor"))
             else . end))}' > ruleset-rollback.json
  ```

- Phase 1 went wrong while classic protection still exists: remove the `required_status_checks` rule. Classic protection still enforces the two checks.

  ```sh
  gh api repos/$REPO/rulesets/28375446 \
    | jq '{name, target, enforcement, bypass_actors, conditions,
           rules: [.rules[] | select(.type != "required_status_checks")]}' > ruleset-rollback.json
  ```

- After classic protection is deleted, never remove the checks from the ruleset. Correct the rule in place, for example a misspelt check name or a wrong `integration_id`. If classic protection has to come back, recreate it first in **Settings, Branches** from the `classic-before.json` summary, read it back, and only then change the ruleset.
