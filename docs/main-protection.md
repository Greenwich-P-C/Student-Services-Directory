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
CLASSIC_QUERY='query { repository(owner: "Greenwich-P-C", name: "Student-Services-Directory") {
  branchProtectionRules(first: 20) { nodes { pattern requiresDeployments requiredDeploymentEnvironments } } } }'
gh api graphql -f query="$CLASSIC_QUERY" > classic-rules.json
```

`classic-rules.json` lists every classic rule pattern, and whether it requires deployments, which the REST response does not show.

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

Carry the measured strict setting through every later step. If classic protection has no required checks, or does not exist, keep strict mode on.

```sh
STRICT=$(jq 'if .required_status_checks then .required_status_checks.strict else true end' classic-before.json)
echo "strict mode: $STRICT"
```

## How to change the ruleset

Every change below uses the same five steps. Each change names a `STEP` and gives the filter for step 2.

1. Read the live ruleset and keep the exact response. Stop if the read fails or has no timestamp.

   ```sh
   gh api repos/$REPO/rulesets/28375446 > live-$STEP.json && jq -e '.updated_at | length > 0' live-$STEP.json
   ```

2. Build `body-$STEP.json` from `live-$STEP.json` with the change's filter. Never build it from another file.
3. Check the body, then read it in full.

   ```sh
   jq -e '.enforcement == "active" and .bypass_actors == []' body-$STEP.json && jq . body-$STEP.json
   ```

4. Send it only if nobody changed the ruleset since step 1. If this prints `changed`, start again at step 1.

   ```sh
   NOW=$(gh api repos/$REPO/rulesets/28375446 --jq .updated_at) && [ -n "$NOW" ] \
     && if [ "$NOW" = "$(jq -r .updated_at live-$STEP.json)" ]; then
          gh api -X PUT repos/$REPO/rulesets/28375446 --input body-$STEP.json > /dev/null && echo sent
        else echo changed; fi
   ```

5. Read back and compare the whole ruleset with the body that was sent.

   ```sh
   gh api repos/$REPO/rulesets/28375446 > after-$STEP.json \
     && diff <(jq -S '{name, target, enforcement, bypass_actors, conditions, rules}' body-$STEP.json) \
             <(jq -S '{name, target, enforcement, bypass_actors, conditions, rules}' after-$STEP.json) \
     && jq -e '.enforcement == "active" and .bypass_actors == []' after-$STEP.json && echo MATCH
   ```

   Expect `MATCH`. A difference only in a field GitHub fills with a default value is fine. Anything else means stop and correct the ruleset before going on.

The timestamp check catches most clashes, but a write can still land between it and the `PUT`. The single-writer rule is the real control.

## Phase 1: require the two existing checks

`STEP=phase1`. Make this change through the API only, so the readback compares against a known body. After step 1, confirm the ruleset has no status-check rule yet. If it has one, stop: Phase 1 has already run, or someone else changed the ruleset, and replaying it would drop checks such as `zizmor`.

```sh
STEP=phase1
jq -e 'all(.rules[]; .type != "required_status_checks")' live-$STEP.json   # must print true
```

The filter keeps every existing rule and the bypass list, and adds the new rule:

```sh
jq --argjson strict "$STRICT" '{name, target, enforcement, bypass_actors, conditions,
     rules: (.rules + [{
       type: "required_status_checks",
       parameters: {
         strict_required_status_checks_policy: $strict,
         do_not_enforce_on_create: false,
         required_status_checks: [
           {context: "Lint, typecheck, test, build", integration_id: 15368},
           {context: "End-to-end (Playwright)", integration_id: 15368}
         ]
       }
     }])}' live-$STEP.json > body-$STEP.json
```

- `integration_id: 15368` accepts the check only from GitHub Actions. Without it, any app or token that can post commit statuses could satisfy the gate with a status of the same name. A wrong id leaves the check at "Expected, waiting for status" and blocks every PR.
- The check names must match the job `name:` values in `.github/workflows/ci.yml` exactly. Renaming a job breaks the gate until the ruleset changes too.

## Remove classic protection

Classic protection stays until all of these hold. Record each result in #12.

1. The Phase 1 readback printed `MATCH`.
2. The ruleset's checks apply to `main` right now. The branch endpoint returns only rules from active rulesets. Keep the gate in a variable, because the deletion below runs it again:

   ```sh
   GATE='(["End-to-end (Playwright)|15368", "Lint, typecheck, test, build|15368"]
          - [.[] | select(.type == "required_status_checks" and .ruleset_id == 28375446)
             | .parameters.required_status_checks[] | "\(.context)|\(.integration_id)"]) == []
         and any(.[]; .type == "pull_request" and .ruleset_id == 28375446)'
   gh api repos/$REPO/rules/branches/main > rules-gate.json && jq -e "$GATE" rules-gate.json   # must print true
   ```

3. Every classic setting in `classic-before.json` and `classic-rules.json` has an equal or stricter ruleset rule in `after-phase1.json`:

   | Classic setting | Ruleset rule that must match or be stricter |
   | --- | --- |
   | `required_status_checks.checks` | Same check names. Each classic `app_id` is `15368` or `null` (any app). A different app id means stop. |
   | `required_status_checks.strict` | `strict_required_status_checks_policy` equal to `STRICT` |
   | `required_pull_request_reviews` counts and flags | `pull_request`: `required_approving_review_count` at least the classic count, and `dismiss_stale_reviews_on_push`, `require_code_owner_review`, `require_last_push_approval` true wherever classic had them |
   | `required_pull_request_reviews.dismissal_restrictions` | No ruleset equivalent. If set, stop. |
   | `required_pull_request_reviews.bypass_pull_request_allowances` | `bypass_actors: []` is stricter |
   | `required_conversation_resolution` | `pull_request.required_review_thread_resolution` |
   | `required_linear_history`, `required_signatures` | `required_linear_history`, `required_signatures` |
   | `allow_force_pushes: false`, `allow_deletions: false` | `non_fast_forward`, `deletion` |
   | `block_creations: true` | `creation` |
   | `lock_branch: true` | `update` |
   | `enforce_admins` | `bypass_actors: []` is stricter: no one bypasses |
   | `restrictions` (who may push) | No ruleset equivalent here. If set, stop. |
   | `requiresDeployments` in `classic-rules.json` | `required_deployments` with the same environments. If classic requires deployments and the ruleset does not, stop. |
   | Any pattern in `classic-rules.json` other than exactly `main` | This page covers a single `main` rule. If another pattern exists, stop and raise it in #12. |

4. The owner approves the removal in #12, after reading the results above.

Settings can change while the approval waits. So the deletion first checks that both layers still look as they did when approved: both classic reads are unchanged, the ruleset has not been edited since the Phase 1 readback, and the gate still passes. Each read must succeed and the timestamps must be present. If any check fails, the chain stops before `DELETE`. Read both layers again and repeat the comparison.

```sh
gh api repos/$REPO/branches/main/protection > classic-now.json \
  && diff <(jq -S . classic-before.json) <(jq -S . classic-now.json) \
  && gh api graphql -f query="$CLASSIC_QUERY" > classic-rules-now.json \
  && diff <(jq -S . classic-rules.json) <(jq -S . classic-rules-now.json) \
  && RULESET_NOW=$(gh api repos/$REPO/rulesets/28375446 --jq .updated_at) \
  && RULESET_APPROVED=$(jq -er .updated_at after-phase1.json) \
  && [ -n "$RULESET_NOW" ] && [ "$RULESET_NOW" = "$RULESET_APPROVED" ] \
  && gh api repos/$REPO/rules/branches/main > rules-gate-now.json && jq -e "$GATE" rules-gate-now.json \
  && gh api -X DELETE repos/$REPO/branches/main/protection && echo deleted
```

Then read back:

```sh
gh api repos/$REPO/branches/main/protection                       # expect 404 "Branch not protected"
gh api repos/$REPO/rules/branches/main > rules-after-delete.json
jq '.[] | {type, ruleset_id, parameters}' rules-after-delete.json  # expect the gate's checks, still from 28375446
```

Ruleset rules and classic protection both apply while both exist, so the ruleset enforces the checks before this step and no gap opens.

## Phase 2: add `zizmor`

Wait until the `zizmor` job from #14 has merged and passed on `main`. A required check that never reports blocks every PR. Confirm it reported on the current `main` commit from GitHub Actions:

```sh
SHA=$(gh api repos/$REPO/commits/main --jq .sha)
gh api repos/$REPO/commits/$SHA/check-runs --jq '.check_runs[] | select(.name == "zizmor") | {name, conclusion, app: .app.id}'
```

Expect `conclusion: success` and `app: 15368`. Then make the change with `STEP=phase2`. The filter adds the check only once, so a retry does not duplicate it:

```sh
STEP=phase2
jq '{name, target, enforcement, bypass_actors, conditions,
     rules: (.rules | map(if .type == "required_status_checks"
       and (.parameters.required_status_checks | any(.context == "zizmor") | not)
       then .parameters.required_status_checks += [{context: "zizmor", integration_id: 15368}]
       else . end))}' live-$STEP.json > body-$STEP.json
```

Expect `MATCH`, with three checks in the rule.

## Correct a mistake

Use the change procedure above. Start from a fresh read every time. `ruleset-before.json` is a record, not a restore body, because it predates later changes such as a `code_scanning` rule.

Never remove the `required_status_checks` rule or the two CI checks. If a check blocks every PR because its name or app id is wrong, correct that entry in place. For example, with `STEP=fix`:

```sh
STEP=fix
jq '{name, target, enforcement, bypass_actors, conditions,
     rules: (.rules | map(if .type == "required_status_checks"
       then .parameters.required_status_checks |= map(
         if .context == "Lint, typecheck, test, buld" then .context = "Lint, typecheck, test, build" else . end)
       else . end))}' live-$STEP.json > body-$STEP.json
```

The one removal allowed is `zizmor`, if it was added before its job ran on `main`. Use `STEP=unzizmor`:

```sh
STEP=unzizmor
jq '{name, target, enforcement, bypass_actors, conditions,
     rules: (.rules | map(if .type == "required_status_checks"
       then .parameters.required_status_checks |= map(select(.context != "zizmor"))
       else . end))}' live-$STEP.json > body-$STEP.json
```

If classic protection has to come back, recreate it in **Settings, Branches** from the `classic-before.json` summary and read it back before changing the ruleset.

## Verify the acceptance criteria

While Vercel Git deploys are on, any merge to `main` deploys to production. The negative tests below never merge. They use GitHub's own merge state and required-check status as evidence, not a merge attempt.

### 1. An admin direct push to `main` is rejected

Use a fresh clone, and push with the GitHub CLI's credential so the push identity is the admin account checked here. The whole probe is one chain inside a subshell. Each step runs only if the one before succeeded, the working directory never leaks out, and the push runs only from the new clone with a new signed commit:

```sh
gh api user --jq .login                         # the account that will push
[ "$(gh api repos/$REPO --jq .permissions.admin)" = true ] \
  && [ ! -e push-probe ] \
  && gh repo clone $REPO push-probe -- --depth 1 \
  && ( cd push-probe \
       && [ "$(git rev-parse --show-toplevel)" = "$(pwd -P)" ] \
       && BASE=$(git rev-parse HEAD) \
       && echo "Direct-push probe, $(date -u +%FT%TZ). Expect rejection." > push-probe.txt \
       && git add push-probe.txt \
       && git commit -S -m "test: direct push to main, expect rejection" \
       && [ "$(git rev-parse HEAD)" != "$BASE" ] \
       && git cat-file commit HEAD | grep -q '^gpgsig' \
       && git rev-parse HEAD \
       && git -c credential.helper= -c credential.helper='!gh auth git-credential' \
            push https://github.com/$REPO.git HEAD:refs/heads/main )
```

Record the printed probe SHA. The commit is signed and adds a real file, so the rejection does not rest on the signature rule, and a revert would have something to undo. Expect `GH013: Repository rule violations found for refs/heads/main` and `Changes must be made through a pull request`. If the chain stops before `push`, fix the cause and run it again in a new clone.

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

Open each test PR as ready for review, from a branch of a fresh clone. A draft is blocked for being a draft, which proves nothing. Each PR changes one thing, so the evidence names one check.

| Test PR | Change | Check that should block |
| --- | --- | --- |
| A, red | Break one assertion in a unit test under `tests/` | "Lint, typecheck, test, build" fails |
| B, red | Break one assertion in an end-to-end test under `e2e/` | "End-to-end (Playwright)" fails |
| C, red, after Phase 2 | Add the probe workflow below | `zizmor` fails |
| D, pending | Add `- run: sleep 480` as the first step of one job in `.github/workflows/ci.yml` | That job stays pending for about 8 minutes, inside its 10-minute timeout |

A PR's workflows run from the PR's own `ci.yml`, so the sleep in PR D delays only the chosen job. Record within the 8 minutes. If the job times out, it turns red, which is case A, B or C instead. Run PR D once for each required check: put the sleep in that job, push, record, then move it to the next job and push again. Each push restarts the run.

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

Record each case once the target check has failed or is still pending, and every other required check has passed:

```sh
gh pr checks <n> --repo "$REPO" --required
gh pr view <n> --repo "$REPO" --json mergeStateStatus,reviewDecision,isDraft \
  --jq '{mergeStateStatus, reviewDecision, isDraft}'                          # expect BLOCKED and isDraft false
```

Also save a screenshot of the PR's merge box. It should name only the target check as the blocker, with no unresolved conversations and no "branch is out of date" notice, and offer no merge button. Do not run `gh pr merge` or the merge API, and never `--admin`. If the gate were missing, those would merge the broken PR.

Close each test PR with `gh pr close <n> --repo "$REPO" --delete-branch`.

### 3. Strict mode blocks an out-of-date PR

Run this only if `STRICT` is `true`. With two real PRs open, merge the first. The second then shows `mergeStateStatus: BEHIND` and its merge box asks for **Update branch**. Do not merge a junk PR only to test this.

### 4. No gap while classic protection is removed

Post these in #12, in order: the `classic-before.json` summary and `STRICT`, the Phase 1 `MATCH`, the gate results and the owner's approval, the deletion, then the `404` and `rules-after-delete.json`.
