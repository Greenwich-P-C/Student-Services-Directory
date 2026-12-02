# Greenwich P&C student services directory

School families can browse local activities and services. A P&C admin reviews
listings and edits. Parents on the P&C's list sign in with WhatsApp and can like
listings. P&C admins sign in with WhatsApp too, with an emailed link as a
backup. Businesses sign in with a link sent by email. The P&C does not endorse
or verify providers.

The source is available to read on GitHub. See [LICENSE](LICENSE) for the
copyright terms and [SECURITY.md](SECURITY.md) for private vulnerability reports.
The owner's product decisions are in [docs/brief.md](docs/brief.md), and the
rules for working on the code are in [AGENTS.md](AGENTS.md).

## Run locally

Use Node 24 and Postgres 18. The database helper starts a throwaway cluster on
loopback. The seed uses synthetic accounts and family data, publicly advertised
provider details and neutral sample artwork. Seeded parent phone numbers are
mobiles that ACMA reserves for fiction. In development, email sign-in links
are printed to the server log, and the WhatsApp sign-in page has a form that
acts as if a number sent the code.

```sh
npm ci
npm run db:local
export DATABASE_URL=postgres://postgres@127.0.0.1:54329/ssd_dev
npm run db:migrate
npm run db:seed
npm run dev
```

To run the checks locally, keep Postgres running and install Chromium for
Playwright.

```sh
npm run lint
npm run typecheck
npm test
npx playwright install chromium
npm run build
npm run e2e
```

The test suite uses `TEST_DATABASE_URL` when supplied and creates temporary
test databases. Use an isolated local database server. GitHub Actions uses
temporary Postgres services and standard hosted runners.

## Dependency updates

Dependabot checks npm and GitHub Actions every Monday at 06:00 Sydney time. See
[.github/dependabot.yml](.github/dependabot.yml). Each ecosystem keeps at most 5
update PRs open at once. A grouped PR counts as one, and Dependabot opens more as
the owners merge or close these.

- `next` and `eslint-config-next` move together in one `nextjs` PR, major
  versions included.
- Every other minor and patch update lands in one `minor-and-patch` PR.
- Every other major update gets its own PR.
- The Vercel CLI that the Deploy workflow runs, pinned in
  `scripts/deploy/vercel-cli`, gets one `vercel-cli` PR for any update. After
  merging it, run a rehearsal dispatch before the next production deploy.

Dependabot proposes a release only once it is 7 days old, which gives the
ecosystem time to catch and pull a broken or compromised release. The cooldown
covers version updates only and never delays a Dependabot security update.

Dependabot never merges. Its PRs run the same required checks as any other PR,
so read the results before merging.

Dependabot never changes the Node version in `.nvmrc`. Change it by hand,
together with `engines` in `package.json`. Check a major `@types/node` PR
against that Node version, because a passing typecheck does not prove the
runtime has those APIs. Playwright's browser installs from the
`@playwright/test` version in `package-lock.json`, so a version bump needs no
separate image or digest change. The `postgres` image tags in
`.github/workflows/ci.yml` are outside Dependabot's scope. Update them by hand.

## Automated pull request review

Pull requests from branches in this repository get an advisory review from
[OpenCodeReview](https://github.com/alibaba/open-code-review) 1.14.6 on
OpenRouter free models (`.github/workflows/ai-review.yml`). It never blocks a
merge and is not a required check.

- Each head commit gets one review attempt. Re-running the job, reopening the PR
  or re-running an older commit makes no model call. Push a new commit to get a
  new review. The comment on the PR shows the latest result, the model used and
  whether coverage was partial. The attempt list lives in that comment, so
  deleting it lets the same head be reviewed again, and it keeps the last 200
  heads.
- If a head has no review comment, re-run the latest workflow run for it. GitHub
  holds one queued run per PR, so re-running an old run can replace the queued
  run for the current head.
- Draft PRs, Dependabot PRs and fork PRs are skipped. Fork PRs get no secrets.
  The PR that first adds the workflow is not reviewed, because the helper script
  is read from the base commit.
- OpenRouter's free tier allows 50 requests a day, and one review uses several.
  OpenCodeReview has no hard request cap, so the file limit (6), token budget,
  low effort and one fallback model reduce use but do not bound it exactly. A PR
  that would review more than 6 files, or one that arrives after the day's quota
  is spent, gets a "review unavailable" note instead. Nothing buys credits. The
  job summary lists the requests observed for the run, counting retries. A count
  marked "or more" is a lower bound: OCR did not finish its request log.
- The workflow checks out the base commit and fetches the PR head as git
  objects. It never installs or runs PR code.

Repository owners set this up once. Add the secret `OPENROUTER_API_KEY` (a
free-tier key) and optionally the variable `OCR_MODELS`, a comma-separated list
of free model ids. The first is tried first and the second is the single
fallback. Without the secret the workflow does nothing. The limits and the
ledger logic live in `.github/scripts/ai-review.ts`, with tests in
`tests/ai-review.test.ts`.

||||||| parent of 3a5004a (Add blocking zizmor check for workflows)

## Static analysis

Two checks look for security problems in pull requests. Neither replaces
review, and neither is a Semgrep-equivalent rule set.

- **zizmor** audits the files in `.github/workflows`. The `zizmor` job in
  `ci.yml` fails the check on any high-severity finding that zizmor's default
  persona reports, such as an action that is not pinned to a commit SHA. It
  reports nothing below high severity. The stricter `auditor` persona also
  flags the unpinned Postgres service images, and the job does not run it. The
  repository's Actions policy allows only actions created by GitHub or owned by
  Greenwich-P-C, so the job installs zizmor from PyPI instead of using its
  action. `.github/zizmor-requirements.txt` pins the version and file hashes.
- **CodeQL** default setup is meant to scan `javascript-typescript` and
  `actions`. It is a repository setting, not a file in this repository. CodeQL
  blocks a merge on its high and critical alerts only when the repository
  ruleset for `main` has a `code_scanning` rule. Check the ruleset to see
  whether that rule is on. The rule has two limits:
  - It does not apply to Dependabot PRs.
  - It blocks only alerts whose lines all fall inside the PR's changes. An
    alert the PR causes in code it did not change does not block the merge.

ESLint and `tsc` stay as the code-quality checks.

## Deploy with Vercel

After cutover, production deploys only through the **Deploy** workflow
([`.github/workflows/deploy.yml`](.github/workflows/deploy.yml)), which a
repository writer dispatches by hand, and merging to `main` deploys nothing. The
workflow builds on Vercel without moving the production domain, migrates the
database, then promotes the build.

> [!WARNING]
> **Cutover pending: merging to `main` still deploys to production.** Vercel's
> Git integration deploys every merge to `main`, `vercel.json` still enables
> Git deployments for `main`, and the live build command still runs
> `db:migrate`. Until the cutover, the runbook below describes the target
> state, not the current one. Cutover changes three things, in the order set
> out in issue #11: the owner disconnects Git from the Vercel project and
> changes its build command, then a PR sets `git.deploymentEnabled` in
> `vercel.json` to `false` for every branch and removes this warning.

### One-time setup

Use an isolated Vercel project and a synthetic database for the `rehearsal`
environment. Never point it at production data. Set that project's build
command (below) before the first rehearsal dispatch.

A build that migrates would change the database before the workflow knows the
build succeeded, so the workflow accepts exactly one build configuration and
refuses everything else:

- The Vercel project's framework preset is Next.js, its build command is
  exactly `npm run db:apply-artwork && npm run build`, and it sets no install
  command, ignored build step command, root directory or output directory. Leave
  the Output Directory override off: an empty override counts as one.
  Until cutover step 6 changes the live build command, this keeps production
  dispatch closed.
- The ref's `build`, `db:apply-artwork` and `db:migrate` scripts equal the
  values in `SUPPORTED_SCRIPTS` in `scripts/deploy/deploy.ts`, and
  `package.json` defines no install, `prepare` or pre/post hook for those
  scripts, even an unused one.
- The ref's `vercel.json` sets only `$schema` and routing and scheduling keys
  (`regions`, `git`, `crons`, `headers`, `redirects`, `rewrites`, `cleanUrls`,
  `trailingSlash`), never a build, install or ignore command or a builder. No
  other Vercel configuration file (`vercel.ts`, `vercel.toml`, `now.json` and
  the like) may exist in the repository root, and the ref may not track a
  `.vercel/` directory: the Vercel CLI reads a `.vercel/vercel.json` in place of
  the root one.

To change one of those scripts, update `SUPPORTED_SCRIPTS` in the same PR. Once
it merges, the workflow on `main` accepts the new value, and older refs with the
old value are refused like any revision that predates the current build.

| Where | Setting |
| --- | --- |
| GitHub environments `production` and `rehearsal` | Secrets `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `DATABASE_URL_UNPOOLED` and `EMAIL_HASH_KEY`. Use each environment's own values. |
| GitHub environment `production` | Deployment branches limited to `main`, so only the workflow file on `main` can read the secrets. |
| GitHub environment variable `PRODUCTION_DOMAIN` | The hostname that serves the site. Optional for `production` (defaults to `greenwichpnc.org.au`). **Required** on `rehearsal`. The workflow refuses a domain that is not a verified production domain of the `VERCEL_PROJECT_ID` project: unverified, redirecting, assigned to a Git branch, or served by another project. Use a custom domain for the rehearsal project too, because Standard Protection also covers `*.vercel.app` hostnames and would refuse the smoke test. |
| Vercel project, Settings, Git | At cutover: repository disconnected. `vercel.json` then turns Git deployments off for every branch. |
| Vercel project, Build and Development Settings | At cutover: Framework Preset Next.js; Build Command exactly `npm run db:apply-artwork && npm run build`; Install Command, Output Directory, Ignored Build Step and Root Directory left at their defaults, with their override switches off. The workflow runs the migrations, so the build never does. |
| Vercel project, Deployment Protection | Standard Protection (Vercel's `all_except_custom_domains`). It keeps the staged deployment's generated URL private until migration finishes and leaves the custom domain public. The workflow refuses to build under any other mode, including "All Deployments", which would also block the public site, and refuses to migrate if an anonymous request to the staged URL succeeds. |

The `EMAIL_HASH_KEY` secret must equal the key the deployed app reads. Keep the
same key wherever an environment reads the same database.

### App environment variables

Set these in the Vercel project's environment settings.

| Variable | Purpose |
| --- | --- |
| `APP_BASE_URL` | Canonical site origin for the environment. |
| `DATABASE_URL` | Postgres connection string for the app. Use the pooled URL for Neon. |
| `EMAIL_HASH_KEY` | Secret of at least 32 characters. It keys the hashes stored in place of parent phone numbers and sign-in emails. Keep the same key wherever an environment reads the same database. Use an independent key for a separate database. Anyone with the key and a copy of the database can recover phone numbers by trying every Australian mobile, so keep it only in Vercel and a password manager. |
| `RESEND_API_KEY`, `MAGIC_LINK_FROM` | Configure and verify email delivery before enabling sign-in. The `MAGIC_LINK_FROM` domain must show as verified in Resend, with Resend's DKIM and bounce DNS records published. Otherwise Resend refuses every send and sign-in answers 503. The console sender is for local use. |
| `WHATSAPP_BUSINESS_NUMBER` | The P&C's WhatsApp business number that parents send their code to. Without it, a deployment tells parents that WhatsApp sign-in isn't set up yet. |
| `WHATSAPP_APP_SECRET` | The Meta app's App Secret. The webhook checks every post's `X-Hub-Signature-256` against it and answers 501 without it. |
| `WHATSAPP_VERIFY_TOKEN` | A long random string. Enter the same value as the webhook's verify token in the Meta app. |
| `WHATSAPP_PHONE_NUMBER_ID` | The business number's Phone number ID from WhatsApp Manager. The webhook ignores messages to any other number, and the optional reply comes from this one. |
| `WHATSAPP_ACCESS_TOKEN` | Optional. A system user access token with `whatsapp_business_messaging`. When set, a parent whose code matched gets a "You're signed in" reply, capped to stay within Meta's free service-message allowance (see WhatsApp sign-in below). Leave it unset to send nothing. |
| `CRON_SECRET` | Secret for the scheduled school-year sync. |
| `ROBOTS_ALLOW_INDEX` | Set to `false` for a rehearsal. |

### Restore and verify email sign-in

Check the latest `[email] Resend failed` entry in the production Vercel logs.
It includes the provider status and redacts addresses. In Resend, check the
sending domain in `MAGIC_LINK_FROM`. Publish the exact DKIM and return-path
records shown for that domain in GoDaddy, then verify it in Resend. Keep the
existing Google Workspace MX records. If the sender or its key needs changing,
update the production Vercel settings and redeploy the currently serving
revision with the new mail settings.

Request a link from `/sign-in/email` to a P&C-controlled test mailbox. Open
the link and confirm sign-in works. Use that mailbox for a lightweight
delivery check and alert on either a failed request or a missing message.
An hourly check uses up to 24 of the 60 magic links available each UTC day.

The change to `__Host-` cookies requires existing users to sign in again.
Verify production email sign-in before deploying the cookie change.

### Deploy to production

1. Merge the PR into protected `main` once it is up to date, its review
   conversations are resolved, and the required checks pass. After cutover the
   merge deploys nothing.
2. Open **Actions**, **Deploy**, **Run workflow** on `main`. Leave `ref` empty to
   deploy the `main` commit the run was dispatched at, or give a branch, tag or
   SHA. Leave `allow_unmerged` off and `environment` on `production`.
3. The workflow resolves the ref to one full SHA, then checks these guards
   before it builds anything. A failed guard stops the run.

   | Guard | Refuses when |
   | --- | --- |
   | 1. On `main` | The SHA is not reachable from `origin/main`. |
   | 2. CI green | The newest `ci.yml` push run on `main` for that exact SHA, at its latest attempt, is not completed and successful. A pending run fails with "CI still running", and no run fails with "no CI result". A green PR run never counts. |
   | 3. Rebuildable | The ref's `package.json` lacks `db:apply-artwork` or `db:migrate` (use Instant Rollback for that revision), or its build configuration is not exactly the supported one described under "One-time setup". |
   | 4. Schema and project | The ref is older than the production schema. Or a pending `-- contract` migration has another pending file beside it, or the serving deployment's migrations differ from the applied set. Or `db` or `db/migrations` is not a real directory, or a migration-named entry is not a regular file (a symlink, say). Or the domain is not a verified production domain of the configured Vercel project (including one assigned to a branch or custom environment), Deployment Protection is not Standard Protection, or the project's build settings are not exactly the cutover ones. |

   `allow_unmerged` skips guards 1 and 2, and the summary opens with a warning.
   Guards 3 and 4 always apply, and the override still runs the ref's
   migrations, so production can drift from `main`. Use it only for a commit you
   have read. Only the two owners have write access, which is what limits this.
   Guards 1 to 3 make no Vercel or database call. Guard 4 only reads.
4. The workflow runs `vercel deploy --prod --skip-domain`, which builds on
   Vercel and leaves `greenwichpnc.org.au` on the old deployment. A failed
   build stops the run before any migration writes. (Guard 4 and the build's
   artwork step only read the database.) It then checks that the deployment
   belongs to the configured project and targets production.
5. It checks that an anonymous request to both `/` and
   `/api/listings?countOnly=1` on the staged URL is refused. Before the build,
   guard 4 has already checked that the domain belongs to the configured
   project and that the project's Deployment Protection mode covers generated
   URLs. The probe confirms the effect, but an app that answers 401 or 403
   itself would also pass it, so the project setting is the real control.
6. It runs `npm ci` at the resolved SHA, checks that the migration files on
   disk are exactly the names and contents guard 4 approved from the Git tree,
   then runs `npm run --ignore-scripts db:migrate` (no npm hook can run between
   the check and the runner) and records the applied migrations before and
   after. A migration failure stops the run and the domain stays on the old
   deployment. The workflow refuses to promote unless the applied set equals
   the approved set exactly: a missing row (a migration that did not apply, or
   deleted an earlier row) or an extra one (a file guard 4 never saw) stops the
   run before promote.
7. It promotes the build and verifies, in this order: the production alias
   resolves to the promoted deployment ID, the deployment's `gitSha` equals the
   resolved SHA, and `/api/listings?countOnly=1` answers 200 with a numeric
   `count`. The smoke request runs only after the first two pass and does not
   follow redirects.
8. The job summary shows the SHA, the deployment ID, the alias result, the
   `gitSha` match, the migrations before, after and committed, and the smoke
   test. If a check fails the job goes red and the summary links the recovery
   and rollback steps.
9. Request a sign-in link on the live site for a mailbox you control and
   confirm it arrives and signs you in. A passing deploy does not show that
   email delivery works. If the request fails, the Vercel function logs show
   Resend's status and message on an `[email] Resend failed` line.
10. Sign in with WhatsApp from a phone number on the parent list and like a
    listing. Then sign out.

**Concurrency.** Runs share the group `deploy-production` (or `deploy-rehearsal`)
and a running deploy is never cancelled. GitHub keeps one pending run per group,
so dispatching again replaces an older pending run, not the running one.

Sign-in emails share Resend's free-tier allowance (100 a day, 3,000 a
month) with directory notifications. The app caps sign-in links at 60 per UTC
day and 1,900 per UTC month, and at 20 an hour from one IP address, so a flood
of requests can't use up the notification allowance. Raise
`MAGIC_LINK_DAILY_CAP` and `MAGIC_LINK_MONTHLY_CAP` in
`src/lib/auth/tokens.ts` after moving to a larger Resend plan.

### WhatsApp sign-in

Signing in starts a six-character code at once (the page submits itself; without
JavaScript the person presses "Get a sign-in code"). The site shows a `wa.me` link that opens
WhatsApp with "Sign me in to the directory: ABC-DEF" typed in. Computers also
get the link as a QR code, drawn on the server, to scan with a phone. Touch
devices get only the button. When the parent sends the message, Meta posts it
to `/api/whatsapp/webhook` with the sender's number. The app hashes the number,
matches the code to the waiting browser and signs that browser in if the number
is on the parent allowlist or set on an admin entry; an unrecognised number is
refused with a message on the sign-in page (and a matching WhatsApp reply when
replies are enabled) without opening a session. Codes last 10 minutes and work
once. The waiting page checks every three seconds, and an "I've sent it" button
does the same without JavaScript.

Messages people send to a business are free. The optional reply is a
free-form service message sent inside the 24-hour window the parent's own
message opens. From 1 October 2026 Meta charges for service messages past the
first 1,000 a month per business number, counted in the WhatsApp account's
time zone. The app sends at most 900 replies (`WHATSAPP_REPLY_MONTHLY_CAP`) in
any 32 consecutive UTC days, which covers a month in any time zone, then stops
replying until older replies leave that window. Sign-in works the same with or
without the reply. Check Meta's WhatsApp pricing page before setting
`WHATSAPP_ACCESS_TOKEN`, and don't send other service messages from the same
number: they share the free allowance.

Each IP address can have 30 codes waiting at once, so parents sharing school
Wi-Fi can still sign in. New codes stop while 5,000 sign-ins started in the
last 10 minutes are still stored; a finished sign-in deletes its row. The
sign-in table stores a keyed hash of the address, never the address itself.

Admins sign in the same way. The Admins page holds a WhatsApp number for each
admin, stored only as a keyed hash. A sign-in from that number opens the admin
console as that admin, counts them as a parent for liking listings by default,
and admin writes record the admin's email as before.
Only a session whose code was issued after the number was set gets admin rights.
Both events take values from one database sequence (`whatsapp_proof_seq`:
`auth_sessions.phone_proof_seq` against `admins.phone_set_seq`), and setting a
number briefly holds back new codes, so the order is exact. An older parent
session for the number, a code sent earlier but collected later, or a session
from before the number was changed or cleared, stays ordinary: that admin signs
out and in again. The main sign-in page shows only
WhatsApp. Providers, and admins who can't use WhatsApp, sign in by email at
`/sign-in/email`.

A code signs in whichever browser showed it, so someone who persuades an admin
to send a code they supplied gets an admin session. The owner accepted that
risk (2 December 2026); the code page tells people to send only a code shown on
their own screen.

The parent list holds phone numbers. An admin replaces it on the Parent
allowlist page from the family form's CSV export or a pasted list of the P&C
WhatsApp group's members, or adds and removes single numbers. The preview
sends only counts and hashes to the browser, and the app stores only keyed
hashes.

To set it up:

1. Create a Meta Business portfolio for the P&C and verify it with the P&C's
   ABN.
2. Add a phone number that isn't registered on the WhatsApp or WhatsApp
   Business app to a WhatsApp Business Account in WhatsApp Manager. Meta
   reviews the display name.
3. In the Meta developer dashboard, create an app with the WhatsApp product.
   Note its App Secret and the number's Phone number ID, and choose a long
   random verify token.
4. Set the `WHATSAPP_*` variables on the Vercel project and redeploy, so the
   webhook can answer Meta's check.
5. Under **WhatsApp > Configuration**, set the callback URL to
   `<APP_BASE_URL>/api/whatsapp/webhook` and the verify token to the value of
   `WHATSAPP_VERIFY_TOKEN`. Then subscribe to the `messages` field.
6. Upload the parent list, then sign in from a listed phone to check it.

Migration `0013_whatsapp_parent_sign_in.sql` empties the parent email list and
every like, because email hashes can't become phone hashes. Business and admin
sessions keep working. Parents signed in by email stay signed in but can no
longer like. After it runs, upload the parent list with phone numbers. The
previous build keeps working on the new schema, showing no likes and letting
nobody like, so the build before promotion and an Instant Rollback still
serve. Don't upload an email parent list from a previous build after `0013`
runs. A later migration removes the old email list and `likes.email_hash`.

`public/.well-known/security.txt` expires on 2027-11-30. Renew its `Expires`
date before then. A unit test fails once it lapses.

Keep privately managed website artwork in the live database's `site_artwork`
table. The Vercel build command applies it, and a build requires every artwork
file in its set. A rehearsal needs a row for every expected asset, filled with
neutral placeholder images. Never use real provider artwork or photos of
children. When replacing artwork, bump `STATIC_ARTWORK_VERSION` and, if the
share image changes, rename its file and update its references and redirects.

### Migration compatibility rule

An old deployment serves traffic while the migration runs and before promote,
and it keeps serving after a failed migration. So every release's migrations
must be **expand-only** and work with the previous release's code: add tables,
columns and indexes, and make constraints looser. Ship drops and renames in a
later release, once no live code uses them.

Mark a migration that drops or renames anything with a line `-- contract`.
Guard 4 then lets it deploy only on its own, and only while the serving
deployment's migrations equal the applied set. That catches a contract
migration bundled with other files and one dispatched while the serving
release is behind the schema.

Guard 4 reads migration files, not application code. It cannot tell whether the
serving release still uses the column. Ship the release that stops using it
first, check that it is the one serving, and only then dispatch the contract
migration. A release that changes only code leaves the migration set the same,
so the guard cannot tell one that stopped using the column from one that did
not. Unmarked destructive SQL gets no protection at all, so mark it.

### Recover from a failed deploy

**The migration failed partway.** The old app keeps serving, because the build
was never promoted. The summary lists the files that committed. If the run was
cancelled or hit a timeout, the summary may be missing: query the production
`schema_migrations` table directly to see which files committed, and check which
deployment the production alias points at, before dispatching again. The runner
stops at the first failing file, and that file never committed. Fix the file in
a PR instead of appending a new migration, merge it, and dispatch again. Files
that already committed are skipped.

Use Neon point-in-time restore only as a last resort. The free plan keeps 6
hours or 1 GB of history, whichever runs out first, so check the current limit
in Neon before relying on it. A restore rewinds the branch and moves later
writes to a backup branch. Before redeploying, compare that backup branch for
likes, listings and admin edits made after the restore point, and re-apply them
by hand.

**Promote or verification failed.** First compare where the production alias
points now with the "Serving before" deployment ID in the summary. If they are
the same, promotion never moved traffic and the old deployment is still
serving: do not roll back, because Instant Rollback would go one release
further back. If the alias moved to the new build, use Instant Rollback to the
previous deployment. The compatibility rule makes that safe.

**First dispatch after a reconcile.** Compare the migration set in `main` with the
production `schema_migrations` table and with the serving app before you
dispatch.

### Roll back production

Before any rollback, check which deployment the production alias points at.

1. In the live project's Vercel **Overview**, click **Instant Rollback** on
   the Production Deployment tile. On Hobby, Vercel offers only the
   immediately previous production deployment. For anything older, fix forward.
2. Check that the selected build can read the current Neon schema. Builds
   from before migration `0010` require the earlier schema. Builds from
   before `0013` run on it with no likes. Instant Rollback
   switches traffic to an existing build. Handle any database restore
   separately.
3. Confirm the dialog lists `greenwichpnc.org.au`. Click **Confirm Rollback**
   and repeat the live checks above.
4. Vercel pauses automatic domain assignment after a rollback. When the fix
   is ready, use **Undo Rollback** to promote the verified deployment and
   resume automatic assignment.

**Rollback by dispatch.** Dispatching an older ref works only when it passes
guards 2 to 4. In practice that means a code-only rollback with no migration in
between. Otherwise fix forward.

For a permanent code rollback, open a revert PR and dispatch it once merged.
[Vercel Instant Rollback documentation](https://vercel.com/docs/instant-rollback)
