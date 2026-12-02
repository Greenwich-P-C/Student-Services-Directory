# Greenwich P&C student services directory

School families can browse local activities and services. A P&C admin reviews
listings and edits. Approved parents can like listings. The P&C does not endorse
or verify providers.

The source is available to read on GitHub. See [LICENSE](LICENSE) for the
copyright terms and [SECURITY.md](SECURITY.md) for private vulnerability reports.
The owner's product decisions are in [docs/brief.md](docs/brief.md), and the
rules for working on the code are in [AGENTS.md](AGENTS.md).

## Run locally

Use Node 24 and Postgres 18. The database helper starts a throwaway cluster on
loopback. The seed uses synthetic accounts and family data, publicly advertised
provider details and neutral sample artwork.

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

## Deploy with Vercel

Connect a Vercel project to this repository with `main` as the production
branch. Keep Git Fork Protection on. Use an isolated project and synthetic
database for a rehearsal. Store deployment credentials in Vercel's environment
settings and keep them out of GitHub Actions.

| Variable | Purpose |
| --- | --- |
| `APP_BASE_URL` | Canonical site origin for the environment. |
| `DATABASE_URL` | Postgres connection string for the app. Use the pooled URL for Neon. |
| `DATABASE_URL_UNPOOLED` | Direct Postgres connection for remote migrations. Run migrations from an authorised environment. |
| `EMAIL_HASH_KEY` | Secret of at least 32 characters. Keep the same key wherever an environment reads the same database. Use an independent key for a separate database. |
| `RESEND_API_KEY`, `MAGIC_LINK_FROM` | Configure and verify email delivery before enabling sign-in. The `MAGIC_LINK_FROM` domain must show as verified in Resend, with Resend's DKIM and bounce DNS records published. Otherwise Resend refuses every send and sign-in answers 503. The console sender is for local use. |
| `CRON_SECRET` | Secret for the scheduled school-year sync. |
| `ROBOTS_ALLOW_INDEX` | Set to `false` for a rehearsal. |

### Deploy to production

1. Merge a PR into protected `main` once it is up to date, its review
   conversations are resolved, and both required checks pass.
   The checks are `Lint, typecheck, test, build` and `End-to-end (Playwright)`.
2. Vercel deploys the new `main` commit automatically. In the live project's
   **Deployments** tab, confirm the deployment matches that commit, is
   **Ready** and **Current**, and serves `greenwichpnc.org.au`.
3. Open the directory and check that the crest and listing images load. Query
   `/api/listings?countOnly=1` on the live domain and expect HTTP 200 with a
   numeric `count`. Check that `/admin` redirects a signed-out visitor to
   sign-in.
4. Request a sign-in link on the live site for a mailbox you control and
   confirm it arrives and signs you in. A passing build does not show that
   email delivery works. If the request fails, the Vercel function logs show
   Resend's status and message on an `[email] Resend failed` line.

Sign-in emails share Resend's free-tier allowance (100 a day, 3,000 a
month) with directory notifications. The app caps sign-in links at 60 per UTC
day and 1,900 per UTC month, and at 20 an hour from one IP address, so a flood
of requests can't use up the notification allowance. Raise
`MAGIC_LINK_DAILY_CAP` and `MAGIC_LINK_MONTHLY_CAP` in
`src/lib/auth/tokens.ts` after moving to a larger Resend plan.

`public/.well-known/security.txt` expires on 2027-11-30. Renew its `Expires`
date before then. A unit test fails once it lapses.

Keep privately managed website artwork in the live database's `site_artwork`
table. Configure that project's build command as
`npm run db:migrate && npm run db:apply-artwork && npm run build`. A build
requires every artwork file in its set. Rehearsals use the bundled placeholders
with the default build command.
When replacing artwork, bump `STATIC_ARTWORK_VERSION` and, if the share
image changes, rename its file and update its references and redirects.

### Roll back production

1. In the live project's Vercel **Overview**, click **Instant Rollback** on
   the Production Deployment tile. On Hobby, Vercel offers the previous
   production deployment.
2. Check that the selected build can read the current Neon schema. Builds
   from before migration `0010` require the earlier schema. Instant Rollback
   switches traffic to an existing build. Handle any database restore
   separately.
3. Confirm the dialog lists `greenwichpnc.org.au`. Click **Confirm Rollback**
   and repeat the live checks above.
4. Vercel pauses automatic domain assignment after a rollback. When the fix
   is ready, use **Undo Rollback** to promote the verified deployment and
   resume automatic assignment.

For a permanent code rollback, open a revert PR. If the revert removes
`db:apply-artwork`, update the live project's build command before deploying
the revert. [Vercel Instant Rollback documentation](https://vercel.com/docs/instant-rollback)
