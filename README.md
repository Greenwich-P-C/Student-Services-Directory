# Greenwich P&C student services directory

School families can browse local activities and services. A P&C admin reviews
listings and edits. Approved parents can like listings. The P&C does not endorse
or verify providers.

The source is available to read on GitHub. See [LICENSE](LICENSE) for the
copyright terms and [SECURITY.md](SECURITY.md) for private vulnerability reports.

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

## Deploy with Vercel

Connect a Vercel project to this repository with `main` as the production
branch. Keep Git Fork Protection on. Use an isolated project and synthetic
database for a rehearsal. Store deployment credentials in Vercel's environment
settings and keep them out of GitHub Actions.

After merging to `main`, check the connected project's Deployments page for a
Git-triggered deployment. Confirm it matches the new `main` commit, is Ready,
and serves the project's production domain. Open the directory and query
`/api/listings?countOnly=1` on that domain. Expect HTTP 200 with a numeric
`count` to confirm the deployment can read its database.

| Variable | Purpose |
| --- | --- |
| `APP_BASE_URL` | Canonical site origin for the environment. |
| `DATABASE_URL` | Postgres connection string for the app. Use the pooled URL for Neon. |
| `DATABASE_URL_UNPOOLED` | Direct Postgres connection for remote migrations. Run migrations from an authorised environment. |
| `EMAIL_HASH_KEY` | Secret of at least 32 characters. Keep the same key wherever an environment reads the same database. Use an independent key for a separate database. |
| `RESEND_API_KEY`, `MAGIC_LINK_FROM` | Configure and verify email delivery before enabling sign-in. The console sender is for local use. |
| `CRON_SECRET` | Secret for the scheduled school-year sync. |
| `ROBOTS_ALLOW_INDEX` | Set to `false` for a rehearsal. |

Production migrations may require a coordinated deployment. Check schema
compatibility before rolling back.

Keep privately managed website artwork in the live database's `site_artwork`
table. Configure that project's build command as
`npm run db:migrate && npm run db:apply-artwork && npm run build`. A build
requires every artwork file in its set. Rehearsals use the bundled placeholders
with the default build command.
When replacing artwork, bump `STATIC_ARTWORK_VERSION` and, if the share
image changes, rename its file and update its references and redirects.
