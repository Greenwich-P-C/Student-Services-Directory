import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkCi,
  domainFor,
  diskMigrationMismatch,
  CUTOVER_BUILD_COMMAND,
  evaluateProjectBuildSettings,
  evaluateRefBuildConfig,
  FORBIDDEN_HOOKS,
  SUPPORTED_SCRIPTS,
  evaluateCiRun,
  evaluateProduction,
  evaluateProjectDomain,
  evaluateRebuild,
  evaluateSchema,
  evaluateStaged,
  hasContractMarker,
  isOnMain,
  isStagedRefused,
  migrationNamesAt,
  parseDeployment,
  parseListingsCount,
  parseProtection,
  readAppliedMigrations,
  readMigrationsAt,
  renderReport,
  resolveSha,
  selectCiRun,
  shouldReadAlias,
  teamQuery,
  ledgerMismatch,
  validateRefInput,
  type RunsApi,
  type WorkflowRun,
} from "../scripts/deploy/deploy";

const SHA = "a".repeat(40);

function run(over: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: 1,
    run_number: 1,
    run_attempt: 1,
    status: "completed",
    conclusion: "success",
    head_sha: SHA,
    head_branch: "main",
    event: "push",
    ...over,
  };
}

describe("guard 2: CI green on the exact commit", () => {
  it("fails with 'no CI result' when nothing matches", () => {
    expect(evaluateCiRun(selectCiRun([], SHA), SHA)).toEqual({ ok: false, message: `no CI result for ${SHA}` });
  });

  it("ignores runs for other events, branches and SHAs", () => {
    const runs = [
      run({ id: 2, event: "pull_request" }),
      run({ id: 3, head_branch: "feature" }),
      run({ id: 4, head_sha: "b".repeat(40) }),
    ];
    expect(selectCiRun(runs, SHA)).toBeNull();
  });

  it("fails while the run is in progress, with the dispatch-again message", () => {
    const verdict = evaluateCiRun(run({ status: "in_progress", conclusion: null }), SHA);
    expect(verdict).toEqual({ ok: false, message: `CI still running for ${SHA}; dispatch again when green` });
  });

  it("fails for every non-success conclusion", () => {
    for (const conclusion of ["failure", "cancelled", "timed_out", "skipped", null]) {
      expect(evaluateCiRun(run({ conclusion }), SHA).ok).toBe(false);
    }
  });

  it("passes on a completed success", () => {
    expect(evaluateCiRun(run(), SHA).ok).toBe(true);
  });

  it("takes the newest run, so an older green run never counts", () => {
    const older = run({ id: 10, run_number: 5, conclusion: "success" });
    const newer = run({ id: 11, run_number: 6, status: "in_progress", conclusion: null });
    expect(selectCiRun([older, newer], SHA)?.id).toBe(11);
    expect(selectCiRun([newer, older], SHA)?.id).toBe(11);
  });

  it("refuses a newer failing re-run on a SHA whose first attempt was green", async () => {
    // The listing still shows attempt 1 (success); the run's latest attempt is 2 (failure).
    const calls: string[] = [];
    const api: RunsApi = {
      listRuns: async () => [run({ id: 7, run_attempt: 1, conclusion: "success" })],
      getRun: async (id) => (calls.push(`run ${id}`), run({ id, run_attempt: 2, conclusion: "failure" })),
      getAttempt: async (id, attempt) => {
        calls.push(`attempt ${id}/${attempt}`);
        return attempt === 2 ? run({ id, run_attempt: 2, conclusion: "failure" }) : run({ id, run_attempt: 1 });
      },
    };
    const verdict = await checkCi(api, SHA);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain("failure");
    expect(calls).toEqual(["run 7", "attempt 7/2", "run 7"]);
  });

  it("fails closed when the listing is newer than the run read (a re-run is starting)", async () => {
    // Listing shows attempt 2 queued; the run detail still shows attempt 1 (green).
    const api: RunsApi = {
      listRuns: async () => [run({ id: 7, run_attempt: 2, status: "queued", conclusion: null })],
      getRun: async (id) => run({ id, run_attempt: 1 }),
      getAttempt: async (id, attempt) => run({ id, run_attempt: attempt }),
    };
    const verdict = await checkCi(api, SHA);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain("CI changed while it was being checked");
  });

  it("fails closed when a re-run starts between reading the run and its attempt", async () => {
    let reads = 0;
    const api: RunsApi = {
      listRuns: async () => [run({ id: 7 })],
      // First read: attempt 1 (green). Second read: attempt 2 has begun.
      getRun: async (id) => run({ id, run_attempt: ++reads === 1 ? 1 : 2, status: "in_progress", conclusion: null }),
      getAttempt: async (id, attempt) => run({ id, run_attempt: attempt }),
    };
    const verdict = await checkCi(api, SHA);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain("CI changed while it was being checked");
  });

  it("refuses a re-run that is still running", async () => {
    const api: RunsApi = {
      listRuns: async () => [run({ id: 7 })],
      getRun: async (id) => run({ id, run_attempt: 2, status: "in_progress", conclusion: null }),
      getAttempt: async (id, attempt) => run({ id, run_attempt: attempt, status: "in_progress", conclusion: null }),
    };
    expect((await checkCi(api, SHA)).message).toContain("CI still running");
  });

  it("passes when the latest attempt is green", async () => {
    const api: RunsApi = {
      listRuns: async () => [run({ id: 7 })],
      getRun: async (id) => run({ id, run_attempt: 2 }),
      getAttempt: async (id, attempt) => run({ id, run_attempt: attempt }),
    };
    expect((await checkCi(api, SHA)).ok).toBe(true);
  });

  it("fails with 'no CI result' when only a PR run exists for the SHA", async () => {
    const api: RunsApi = {
      listRuns: async () => [run({ event: "pull_request" })],
      getRun: async () => run(),
      getAttempt: async () => run(),
    };
    expect((await checkCi(api, SHA)).message).toBe(`no CI result for ${SHA}`);
  });
});

describe("guard 3: the ref can be rebuilt", () => {
  const pkg = (scripts: Record<string, string>) => JSON.stringify({ scripts });

  it("passes with both scripts", () => {
    expect(evaluateRebuild(pkg({ "db:apply-artwork": "x", "db:migrate": "y" })).ok).toBe(true);
  });

  it("refuses when either script is missing, with the rollback message", () => {
    const incomplete: Record<string, string>[] = [{ "db:migrate": "y" }, { "db:apply-artwork": "x" }, {}];
    for (const scripts of incomplete) {
      expect(evaluateRebuild(pkg(scripts))).toEqual({
        ok: false,
        message: "this revision predates the current build; use Vercel Instant Rollback for it",
      });
    }
  });

  it("refuses blank or whitespace-only scripts", () => {
    expect(evaluateRebuild(pkg({ "db:apply-artwork": "x", "db:migrate": "" })).ok).toBe(false);
    expect(evaluateRebuild(pkg({ "db:apply-artwork": "  ", "db:migrate": "y" })).ok).toBe(false);
  });

  it("refuses a missing or unparsable package.json", () => {
    expect(evaluateRebuild(null).ok).toBe(false);
    expect(evaluateRebuild("{").ok).toBe(false);
  });
});

describe("guard 4: schema compatibility", () => {
  const file = (sql = "ALTER TABLE t ADD COLUMN c int;") => sql;
  const contract = "-- contract\nALTER TABLE t DROP COLUMN c;";
  const files = (names: string[], overrides: Record<string, string> = {}) =>
    Object.fromEntries(names.map((n) => [n, overrides[n] ?? file()]));

  it("recognises the contract marker only as a line comment", () => {
    expect(hasContractMarker("-- contract\nDROP TABLE x;")).toBe(true);
    expect(hasContractMarker("  --   Contract: drops column\nDROP TABLE x;")).toBe(true);
    expect(hasContractMarker("SELECT 1; -- contract")).toBe(false);
    expect(hasContractMarker("-- contracted out\nSELECT 1;")).toBe(false);
    expect(hasContractMarker("-- expand only\nALTER TABLE t ADD COLUMN c int;")).toBe(false);
  });

  it("accepts expand-only releases, with or without a readable serving set", () => {
    const refMigrations = files(["0001_a.sql", "0002_b.sql", "0003_c.sql"]);
    for (const serving of [["0001_a.sql", "0002_b.sql"], null]) {
      const verdict = evaluateSchema({ applied: ["0001_a.sql", "0002_b.sql"], refMigrations, serving });
      expect(verdict.ok).toBe(true);
      expect(verdict.pending).toEqual(["0003_c.sql"]);
    }
  });

  it("accepts a redeploy with nothing pending", () => {
    const verdict = evaluateSchema({ applied: ["0001_a.sql"], refMigrations: files(["0001_a.sql"]), serving: ["0001_a.sql"] });
    expect(verdict).toMatchObject({ ok: true, pending: [] });
  });

  it("refuses a ref older than the applied schema", () => {
    const verdict = evaluateSchema({
      applied: ["0001_a.sql", "0002_b.sql", "0003_c.sql"],
      refMigrations: files(["0001_a.sql", "0002_b.sql"]),
      serving: ["0001_a.sql", "0002_b.sql", "0003_c.sql"],
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain("ref older than the schema");
    expect(verdict.message).toContain("0003_c.sql");
  });

  it("refuses a pending contract migration next to another pending file", () => {
    const verdict = evaluateSchema({
      applied: ["0001_a.sql"],
      refMigrations: files(["0001_a.sql", "0002_b.sql", "0003_drop.sql"], { "0003_drop.sql": contract }),
      serving: ["0001_a.sql"],
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.contractPending).toEqual(["0003_drop.sql"]);
    expect(verdict.message).toContain("must ship alone");
  });

  it("refuses a lone contract migration while the serving set differs from the applied set", () => {
    const refMigrations = files(["0001_a.sql", "0002_drop.sql"], { "0002_drop.sql": contract });
    const behind = evaluateSchema({ applied: ["0001_a.sql", "0000_x.sql"], refMigrations: { ...refMigrations, "0000_x.sql": file() }, serving: ["0000_x.sql"] });
    expect(behind.ok).toBe(false);
    expect(behind.message).toContain("serving deployment's migrations differ");
  });

  it("refuses a lone contract migration when the serving set is unknown", () => {
    const verdict = evaluateSchema({
      applied: ["0001_a.sql"],
      refMigrations: files(["0001_a.sql", "0002_drop.sql"], { "0002_drop.sql": contract }),
      serving: null,
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain("could not be read");
  });

  it("allows a lone contract migration once the serving set equals the applied set", () => {
    const verdict = evaluateSchema({
      applied: ["0001_a.sql", "0002_b.sql"],
      refMigrations: files(["0001_a.sql", "0002_b.sql", "0003_drop.sql"], { "0003_drop.sql": contract }),
      serving: ["0001_a.sql", "0002_b.sql"],
    });
    expect(verdict).toMatchObject({ ok: true, contractPending: ["0003_drop.sql"] });
  });

  it("ignores non-migration files", () => {
    const verdict = evaluateSchema({ applied: [], refMigrations: { "README.md": "x", "0001_a.sql": file() }, serving: [] });
    expect(verdict.pending).toEqual(["0001_a.sql"]);
  });

  it("reads applied migrations, treating a missing table as empty", () => {
    const missing = readAppliedMigrations(() => "f\n");
    expect(missing).toEqual([]);
    const queries: string[] = [];
    const present = readAppliedMigrations((sql) => {
      queries.push(sql);
      return sql.startsWith("SELECT to_regclass") ? "t\n" : "0001_a.sql\n0002_b.sql\n";
    });
    expect(present).toEqual(["0001_a.sql", "0002_b.sql"]);
    expect(queries).toHaveLength(2);
  });
});

describe("staged URL and smoke checks", () => {
  it("accepts Deployment Protection's refusals only", () => {
    expect(isStagedRefused(401, null)).toBe(true);
    expect(isStagedRefused(403, null)).toBe(true);
    expect(isStagedRefused(307, "https://vercel.com/sso-api?url=x")).toBe(true);
    expect(isStagedRefused(200, null)).toBe(false);
    expect(isStagedRefused(307, "https://example.com/login")).toBe(false);
    expect(isStagedRefused(307, "https://evilvercel.com/")).toBe(false);
    expect(isStagedRefused(404, null)).toBe(false);
    expect(isStagedRefused(500, null)).toBe(false);
  });

  it("requires a numeric count", () => {
    expect(parseListingsCount('{"count":12}')).toBe(12);
    expect(parseListingsCount('{"count":0}')).toBe(0);
    expect(parseListingsCount('{"count":"12"}')).toBeNull();
    expect(parseListingsCount("{}")).toBeNull();
    expect(parseListingsCount("<html>")).toBeNull();
  });
});

describe("promotion gates", () => {
  it("requires the ledger to equal the approved set exactly", () => {
    expect(ledgerMismatch(["0013_a.sql", "0014_b.sql"], ["0013_a.sql"])).toEqual(["0014_b.sql not applied"]);
    expect(ledgerMismatch(["0013_a.sql"], ["0013_a.sql"])).toEqual([]);
    expect(ledgerMismatch([], [])).toEqual([]);
  });

  it("refuses a ledger row guard 4 never approved (a file generated after the guard read the tree)", () => {
    expect(ledgerMismatch(["0013_add.sql"], ["0013_add.sql", "0014_drop.sql"])).toEqual(["0014_drop.sql applied but never approved by guard 4"]);
    expect(ledgerMismatch([], ["0001_a.sql"])).toEqual(["0001_a.sql applied but never approved by guard 4"]);
  });

  describe("supported build configuration (exact allowlists)", () => {
    const supported = { ...SUPPORTED_SCRIPTS, dev: "next dev", "db:seed": "node scripts/seed.ts" };
    const pkg = (scripts: Record<string, string>) => JSON.stringify({ scripts });
    const vercelJson = JSON.stringify({ regions: ["syd1"], git: { deploymentEnabled: { "**": false } }, crons: [] });

    it("accepts the repository's own package.json and vercel.json", () => {
      const repoPkg = readFileSync(path.resolve("package.json"), "utf8");
      const repoVercel = readFileSync(path.resolve("vercel.json"), "utf8");
      expect(evaluateRefBuildConfig(repoPkg, repoVercel)).toMatchObject({ ok: true });
      expect(evaluateRefBuildConfig(pkg(supported), vercelJson).ok).toBe(true);
      expect(evaluateRefBuildConfig(pkg(supported), null).ok).toBe(true);
    });

    it("refuses any other value for a supported script, however it is spelled", () => {
      // Each of these would run a migration inside the Vercel build or around the runner.
      const variants: Record<string, string>[] = [
        { build: "npm run prepare-release && next build" },
        { build: "node scripts/migrate.ts && next build" },
        { "db:apply-artwork": "npm run db:migrate && node --import tsx scripts/apply-site-artwork.ts" },
        { "db:migrate": "node scripts/normalise.js && node --import tsx scripts/migrate.ts" },
      ];
      for (const change of variants) {
        const verdict = evaluateRefBuildConfig(pkg({ ...supported, ...change }), vercelJson);
        expect(verdict.ok).toBe(false);
        expect(verdict.message).toContain(`script "${Object.keys(change)[0]}"`);
      }
      expect(evaluateRefBuildConfig(pkg({ build: "next build" }), null).message).toContain('"db:migrate" is null');
    });

    it("refuses every npm hook around install, the build chain and the migration, used or not", () => {
      for (const hook of FORBIDDEN_HOOKS) {
        const verdict = evaluateRefBuildConfig(pkg({ ...supported, [hook]: "echo hi" }), vercelJson);
        expect(verdict.ok).toBe(false);
        expect(verdict.message).toContain(`"${hook}" hook`);
      }
      expect(FORBIDDEN_HOOKS).toEqual(expect.arrayContaining(["predb:apply-artwork", "predb:migrate", "postdb:migrate", "prebuild", "prepare", "postinstall"]));
    });

    it("refuses vercel.json keys that run commands or pick a builder", () => {
      for (const key of ["buildCommand", "installCommand", "ignoreCommand", "builds", "framework", "outputDirectory"]) {
        const config = { regions: ["syd1"], [key]: "npm run build" };
        const verdict = evaluateRefBuildConfig(pkg(supported), JSON.stringify(config));
        expect(verdict.ok).toBe(false);
        expect(verdict.message).toContain(`vercel.json sets "${key}"`);
      }
      expect(evaluateRefBuildConfig(pkg(supported), "{").ok).toBe(false);
      expect(evaluateRefBuildConfig(pkg(supported), "[]").ok).toBe(false);
    });

    it("refuses any other Vercel configuration file, which could override the build command", () => {
      const root = ["package.json", "vercel.json", "next.config.ts", "vercel-cli-notes.md", "db"];
      expect(evaluateRefBuildConfig(pkg(supported), vercelJson, root).ok).toBe(true);
      for (const file of ["vercel.ts", "vercel.mts", "vercel.js", "vercel.toml", "Vercel.TOML", "now.json"]) {
        const verdict = evaluateRefBuildConfig(pkg(supported), null, [...root.filter((n) => n !== "vercel.json"), file]);
        expect(verdict.ok).toBe(false);
        expect(verdict.message).toContain(`the ref has ${file}`);
      }
      // A tracked .vercel/ can carry a compiled vercel.json that the CLI reads instead.
      for (const withRootJson of [true, false]) {
        const entries = [...root.filter((n) => withRootJson || n !== "vercel.json"), ".vercel"];
        const verdict = evaluateRefBuildConfig(pkg(supported), withRootJson ? vercelJson : null, entries);
        expect(verdict.ok).toBe(false);
        expect(verdict.message).toContain("the ref tracks .vercel/");
      }
      expect(evaluateRefBuildConfig(pkg(supported), vercelJson, [...root, ".vercelignore", "vercel-notes"]).ok).toBe(true);
    });

    it("requires the project to build with exactly the cutover command and run nothing else", () => {
      const good = { buildCommand: CUTOVER_BUILD_COMMAND, framework: "nextjs", installCommand: null, rootDirectory: null, outputDirectory: null };
      expect(evaluateProjectBuildSettings(good)).toMatchObject({ ok: true });
      // The "Other" preset, or a custom output folder, can publish static files instead of the app.
      expect(evaluateProjectBuildSettings({ ...good, framework: null }).message).toContain('framework preset is null, expected "nextjs"');
      expect(evaluateProjectBuildSettings({ ...good, framework: "vite" }).ok).toBe(false);
      expect(evaluateProjectBuildSettings({ ...good, outputDirectory: "public" }).message).toContain("output directory");
      // An empty override makes Vercel publish static files; only an unset override passes.
      expect(evaluateProjectBuildSettings({ ...good, outputDirectory: "" }).message).toContain('output directory ("")');
      const { outputDirectory: _unset, ...withoutOverride } = good;
      expect(evaluateProjectBuildSettings(withoutOverride)).toMatchObject({ ok: true });
      // Today's pre-cutover command: production dispatch stays closed until cutover changes it,
      // whatever the ref's own vercel.json says.
      const today = evaluateProjectBuildSettings({ buildCommand: "npm run db:migrate && npm run db:apply-artwork && npm run build" });
      expect(today.ok).toBe(false);
      expect(today.message).toContain("build command");
      expect(evaluateProjectBuildSettings({ buildCommand: null }).ok).toBe(false);
      expect(evaluateProjectBuildSettings({ buildCommand: "npm run build" }).ok).toBe(false);
      expect(evaluateProjectBuildSettings({ buildCommand: CUTOVER_BUILD_COMMAND, framework: "nextjs", installCommand: "npm i && npm run db:migrate" }).message).toContain("install command");
      expect(evaluateProjectBuildSettings({ buildCommand: CUTOVER_BUILD_COMMAND, framework: "nextjs", commandForIgnoringBuildStep: "npm run db:migrate" }).message).toContain("ignored build step");
      expect(evaluateProjectBuildSettings({ buildCommand: CUTOVER_BUILD_COMMAND, framework: "nextjs", rootDirectory: "apps/web" }).message).toContain("root directory");
      expect(evaluateProjectBuildSettings(null).ok).toBe(false);
    });
  });

  it("treats an unread applied set or pending set as not applied", () => {
    expect(ledgerMismatch(["0013_a.sql"], undefined)).toHaveLength(1);
    expect(ledgerMismatch(undefined, [])).toHaveLength(1);
  });

  it("reads Deployment Protection from the project, not from a 401 or 403", () => {
    expect(parseProtection({ ssoProtection: { deploymentType: "all_except_custom_domains" } })).toBe(true);
    expect(parseProtection({ ssoProtection: null })).toBe(false);
    expect(parseProtection({})).toBe(false);
    expect(parseProtection(null)).toBe(false);
    expect(parseProtection({ ssoProtection: {} })).toBe(false);
    // A mode that protects previews only leaves a production deployment's generated URL public.
    expect(parseProtection({ ssoProtection: { deploymentType: "preview" } })).toBe(false);
    // `all` would also challenge the public production domain, so the smoke test could never pass.
    expect(parseProtection({ ssoProtection: { deploymentType: "all" } })).toBe(false);
    expect(parseProtection({ ssoProtection: { deploymentType: "prod_deployment_urls_and_all_previews" } })).toBe(true);
    expect(parseProtection({ ssoProtection: { deploymentType: "none" } })).toBe(false);
  });

  it("accepts only a verified, unredirected production domain of the configured project", () => {
    const good = { name: "example.org", projectId: "prj_1", verified: true, redirect: null, gitBranch: null };
    expect(evaluateProjectDomain(good, "example.org", "prj_1").ok).toBe(true);
    expect(evaluateProjectDomain({ ...good, name: "EXAMPLE.org" }, "example.org", "prj_1").ok).toBe(true);
    expect(evaluateProjectDomain(null, "example.org", "prj_1").message).toContain("not a domain of the configured");
    expect(evaluateProjectDomain({ ...good, verified: false }, "example.org", "prj_1").message).toContain("not verified");
    expect(evaluateProjectDomain({ ...good, verified: undefined }, "example.org", "prj_1").ok).toBe(false);
    expect(evaluateProjectDomain({ ...good, redirect: "www.example.org" }, "example.org", "prj_1").message).toContain("redirects");
    expect(evaluateProjectDomain({ ...good, gitBranch: "staging" }, "example.org", "prj_1").message).toContain("branch staging");
    expect(evaluateProjectDomain({ ...good, customEnvironmentId: "env_staging" }, "example.org", "prj_1").message).toContain("custom environment env_staging");
    expect(evaluateProjectDomain({ ...good, customEnvironmentId: null }, "example.org", "prj_1").ok).toBe(true);
    expect(evaluateProjectDomain({ ...good, projectId: "prj_2" }, "example.org", "prj_1").ok).toBe(false);
    expect(evaluateProjectDomain({ ...good, name: "other.org" }, "example.org", "prj_1").ok).toBe(false);
    expect(evaluateProjectDomain("x", "example.org", "prj_1").ok).toBe(false);
  });

  it("compares the whole ledger, so a migration that deletes an earlier row is caught", () => {
    const expected = ["0001_a.sql", "0002_b.sql", "0003_c.sql"];
    expect(ledgerMismatch(expected, ["0002_b.sql", "0003_c.sql"])).toEqual(["0001_a.sql not applied"]);
    expect(ledgerMismatch(expected, [])).toHaveLength(3);
  });

  it("requires the staged deployment to be a production build of the configured project", () => {
    const staged = { id: "dpl_2", url: "x", readyState: "READY", target: "production", projectId: "prj_1", gitSha: SHA };
    expect(evaluateStaged(staged, "prj_1").ok).toBe(true);
    expect(evaluateStaged({ ...staged, projectId: "prj_other" }, "prj_1").ok).toBe(false);
    expect(evaluateStaged({ ...staged, projectId: null }, "prj_1").ok).toBe(false);
    expect(evaluateStaged({ ...staged, target: "preview" }, "prj_1").ok).toBe(false);
    expect(evaluateStaged({ ...staged, target: null }, "prj_1").ok).toBe(false);
  });

  it("falls back to the default domain for production only", () => {
    expect(domainFor("production", undefined)).toBe("greenwichpnc.org.au");
    expect(domainFor("production", " example.org ")).toBe("example.org");
    expect(() => domainFor("rehearsal", "")).toThrow("PRODUCTION_DOMAIN");
    expect(() => domainFor("rehearsal", undefined)).toThrow("PRODUCTION_DOMAIN");
    expect(domainFor("rehearsal", "rehearsal.example.org")).toBe("rehearsal.example.org");
    expect(() => domainFor("production", "bad host/")).toThrow("not a hostname");
  });

  it("reads the alias in the report only after guard 4 recorded a baseline, and never after a success", () => {
    expect(shouldReadAlias({}, "failure")).toBe(false);
    expect(shouldReadAlias({ guards: { "1 on main": "pass" } }, "failure")).toBe(false);
    expect(shouldReadAlias({ servingBefore: { id: "dpl_1", gitSha: null } }, "failure")).toBe(true);
    expect(shouldReadAlias({ servingBefore: { id: null, gitSha: null } }, "failure")).toBe(true);
    expect(shouldReadAlias({ servingBefore: { id: "dpl_1", gitSha: null } }, "success")).toBe(false);
    expect(shouldReadAlias({ servingBefore: { id: "dpl_1", gitSha: null }, promoted: true }, "failure")).toBe(false);
  });
});

describe("Vercel responses and production checks", () => {
  it("reads gitSha, and falls back to a Git deployment's commit", () => {
    expect(parseDeployment({ id: "dpl_1", url: "x.vercel.app", readyState: "READY", meta: { gitSha: SHA } }).gitSha).toBe(SHA);
    expect(parseDeployment({ id: "dpl_1", meta: { githubCommitSha: "c".repeat(40) } }).gitSha).toBe("c".repeat(40));
    expect(parseDeployment({ id: "dpl_1" })).toMatchObject({ gitSha: null, readyState: "UNKNOWN", projectId: null });
    expect(parseDeployment({ id: "dpl_1", projectId: "prj_1", target: "production" })).toMatchObject({ projectId: "prj_1", target: "production" });
    expect(() => parseDeployment({})).toThrow("without an id");
  });

  it("scopes API calls to a team id only", () => {
    expect(teamQuery("team_abc")).toBe("?teamId=team_abc");
    expect(teamQuery("user_abc")).toBe("");
  });

  const good = { aliasId: "dpl_2", aliasGitSha: SHA, promotedId: "dpl_2", expectedSha: SHA, count: 3 };

  it("passes when the alias, gitSha and smoke test all agree", () => {
    expect(evaluateProduction(good).every((c) => c.ok)).toBe(true);
  });

  it("fails each check independently", () => {
    expect(evaluateProduction({ ...good, aliasId: "dpl_1" }).map((c) => c.ok)).toEqual([false, true, true]);
    expect(evaluateProduction({ ...good, aliasGitSha: null }).map((c) => c.ok)).toEqual([true, false, true]);
    expect(evaluateProduction({ ...good, count: null }).map((c) => c.ok)).toEqual([true, true, false]);
  });
});

describe("checked-out migration files", () => {
  const root = mkdtempSync(path.join(tmpdir(), "deploy-disk-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const approved = { "0001_a.sql": "SELECT 1;\n", "0002_b.sql": "SELECT 2;\n" };
  let n = 0;
  function checkout(files: Record<string, string>, link?: string): string {
    const app = path.join(root, `app${n++}`);
    mkdirSync(path.join(app, "db"), { recursive: true });
    if (link) {
      mkdirSync(path.join(app, link), { recursive: true });
      symlinkSync(`../${link}`, path.join(app, "db/migrations"));
    } else {
      mkdirSync(path.join(app, "db/migrations"));
    }
    for (const [name, sql] of Object.entries(files)) writeFileSync(path.join(app, "db/migrations", name), sql);
    return app;
  }

  it("passes when disk matches the approved names and bytes", () => {
    expect(diskMigrationMismatch(checkout({ ...approved, "README.md": "x" }), approved)).toEqual([]);
  });

  it("refuses a migration generated after guard 4 read the tree", () => {
    const app = checkout({ ...approved, "0003_drop.sql": "-- contract\nDROP TABLE t;\n" });
    expect(diskMigrationMismatch(app, approved)).toEqual(["0003_drop.sql is on disk but was never approved"]);
  });

  it("refuses a missing or rewritten migration", () => {
    expect(diskMigrationMismatch(checkout({ "0001_a.sql": "SELECT 1;\n" }), approved)).toEqual(["0002_b.sql was approved but is not on disk"]);
    expect(diskMigrationMismatch(checkout({ ...approved, "0002_b.sql": "SELECT 2;\r\n" }), approved)).toEqual(["0002_b.sql on disk differs from the approved content"]);
  });

  it("refuses a migrations directory that resolves elsewhere, or is missing", () => {
    expect(diskMigrationMismatch(checkout(approved, "elsewhere"), approved)).toContain("db/migrations resolves outside the checkout's own path");
    const empty = path.join(root, "empty");
    mkdirSync(empty);
    expect(diskMigrationMismatch(empty, approved)).toEqual(["db/migrations is missing from the checkout"]);
  });
});

describe("commands, run as the workflow runs them", () => {
  // Each command runs in a child node process with fetch replaced by a stub that
  // logs every request and answers only from the given routes. psql and the
  // Vercel CLI are scripts; the Vercel stub logs its arguments.
  const cli = path.resolve("scripts/deploy/deploy.ts");
  const dir = mkdtempSync(path.join(tmpdir(), "deploy-cmd-"));
  const repo = path.join(dir, "repo");
  const stub = path.join(dir, "fetch-stub.mjs");
  const psql = path.join(dir, "psql");
  const vercel = path.join(dir, "vercel");
  let repoSha = "";
  let wrapperSha = "";
  let tomlSha = "";
  let compiledSha = "";

  type Route = { match: string; status?: number; body?: unknown };

  beforeAll(() => {
    writeFileSync(
      stub,
      [
        'import { appendFileSync } from "node:fs";',
        "const routes = JSON.parse(process.env.FETCH_ROUTES ?? '[]');",
        "globalThis.fetch = async (input, init) => {",
        "  const url = String(input);",
        "  appendFileSync(process.env.FETCH_LOG, `${url} redirect=${init?.redirect ?? 'follow'}\\n`);",
        "  const route = routes.find((r) => url.includes(r.match));",
        "  if (!route) throw new Error(`unexpected fetch ${url}`);",
        "  return new Response(JSON.stringify(route.body ?? {}), { status: route.status ?? 200 });",
        "};",
      ].join("\n"),
    );
    // An empty database: schema_migrations does not exist yet.
    writeFileSync(psql, "#!/bin/sh\necho f\n", { mode: 0o755 });
    // Logs its arguments; `deploy` prints a deployment URL as the real CLI does.
    writeFileSync(vercel, '#!/bin/sh\necho "$*" >> "$VERCEL_LOG"\nif [ "$1" = deploy ]; then echo https://staged.example; fi\n', { mode: 0o755 });
    mkdirSync(path.join(repo, "db/migrations"), { recursive: true });
    writeFileSync(path.join(repo, "db/migrations/0001_a.sql"), "SELECT 1;\n");
    // The repository's real build configuration, so guard 3 runs against it.
    writeFileSync(path.join(repo, "package.json"), readFileSync(path.resolve("package.json"), "utf8"));
    writeFileSync(path.join(repo, "vercel.json"), readFileSync(path.resolve("vercel.json"), "utf8"));
    const git = (...args: string[]) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: repo, encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.invalid");
    git("config", "user.name", "T");
    git("config", "commit.gpgsign", "false");
    git("add", ".");
    git("commit", "-q", "-m", "one");
    repoSha = git("rev-parse", "HEAD");
    // A ref whose build wraps another script.
    const pkg = JSON.parse(readFileSync(path.join(repo, "package.json"), "utf8")) as { scripts: Record<string, string> };
    pkg.scripts.build = "npm run prepare-release && next build";
    writeFileSync(path.join(repo, "package.json"), JSON.stringify(pkg));
    git("commit", "-q", "-a", "-m", "wrapper");
    wrapperSha = git("rev-parse", "HEAD");
    // A ref that moves the Vercel configuration into vercel.toml.
    git("reset", "-q", "--hard", repoSha);
    git("rm", "-q", "vercel.json");
    writeFileSync(path.join(repo, "vercel.toml"), 'buildCommand = "npm run db:migrate && npm run build"\n');
    git("add", ".");
    git("commit", "-q", "-m", "toml");
    tomlSha = git("rev-parse", "HEAD");
    // A ref that drops vercel.json and commits a compiled .vercel/vercel.json, which the CLI reads.
    git("reset", "-q", "--hard", repoSha);
    git("rm", "-q", "vercel.json");
    mkdirSync(path.join(repo, ".vercel"));
    writeFileSync(path.join(repo, ".vercel/vercel.json"), JSON.stringify({ buildCommand: "npm run db:migrate && npm run build" }));
    git("add", "-f", ".");
    git("commit", "-q", "-m", "compiled");
    compiledSha = git("rev-parse", "HEAD");
    git("reset", "-q", "--hard", repoSha);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function runCommand(command: string, state: object, env: Record<string, string> = {}, routes: Route[] = []) {
    const id = `${command}-${Math.random().toString(36).slice(2)}`;
    const stateFile = path.join(dir, `${id}.json`);
    const log = path.join(dir, `${id}.log`);
    const vercelLog = path.join(dir, `${id}.vercel.log`);
    writeFileSync(stateFile, JSON.stringify(state));
    writeFileSync(log, "");
    writeFileSync(vercelLog, "");
    const result = spawnSync("node", ["--import", pathToFileURL(stub).href, cli, command], {
      cwd: repo,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "",
        DEPLOY_STATE: stateFile,
        FETCH_LOG: log,
        FETCH_ROUTES: JSON.stringify(routes),
        PSQL_BIN: psql,
        VERCEL_BIN: vercel,
        VERCEL_LOG: vercelLog,
        ...env,
      } as unknown as NodeJS.ProcessEnv,
    });
    return {
      status: result.status,
      out: `${result.stdout}${result.stderr}`,
      state: JSON.parse(readFileSync(stateFile, "utf8")) as Record<string, unknown>,
      calls: readFileSync(log, "utf8").split("\n").filter(Boolean),
      vercelCalls: readFileSync(vercelLog, "utf8").split("\n").filter(Boolean),
    };
  }

  const vercelEnv = { VERCEL_TOKEN: "t", VERCEL_ORG_ID: "user_x", VERCEL_PROJECT_ID: "prj_1" };

  it("promote refuses before any call when the ledger lacks a migration the ref carries", () => {
    // The pending file was applied, but the migration deleted the 0001 ledger row.
    const state = { stagedId: "dpl_2", pending: ["0002_b.sql"], refMigrationNames: ["0001_a.sql", "0002_b.sql"], migrationsAfter: ["0002_b.sql"] };
    const r = runCommand("promote", state, vercelEnv);
    expect(r.status).toBe(1);
    expect(r.out).toContain("Not promoting");
    expect(r.out).toContain("0001_a.sql");
    expect(r.calls).toEqual([]);
    expect(r.vercelCalls).toEqual([]);
  });

  it("promote refuses a ledger row guard 4 never approved, without running the CLI", () => {
    const state = { stagedId: "dpl_2", refMigrationNames: ["0001_a.sql"], migrationsAfter: ["0001_a.sql", "0002_gen.sql"] };
    const r = runCommand("promote", state, vercelEnv);
    expect(r.status).toBe(1);
    expect(r.out).toContain("0002_gen.sql applied but never approved");
    expect(r.vercelCalls).toEqual([]);
  });

  it("promote refuses when the applied set was never read", () => {
    const r = runCommand("promote", { stagedId: "dpl_2", refMigrationNames: ["0001_a.sql"] }, vercelEnv);
    expect(r.status).toBe(1);
    expect(r.out).toContain("Not promoting");
    expect(r.calls).toEqual([]);
    expect(r.vercelCalls).toEqual([]);
  });

  it("promote runs the CLI once the ledger matches", () => {
    const r = runCommand("promote", { stagedId: "dpl_2", refMigrationNames: ["0001_a.sql"], migrationsAfter: ["0001_a.sql"] }, vercelEnv);
    expect(r.status).toBe(0);
    expect(r.vercelCalls).toEqual(["promote dpl_2 --yes"]);
    expect(r.state.promoted).toBe(true);
  });

  it("guard-rebuild accepts the repository's real build configuration and makes no call", () => {
    const r = runCommand("guard-rebuild", { sha: repoSha });
    expect(r.out).not.toContain("::error");
    expect(r.status).toBe(0);
    expect(r.state.guards).toMatchObject({ "3 rebuildable": "pass" });
    expect(r.calls).toEqual([]);
    expect(r.vercelCalls).toEqual([]);
  });

  it("guard-rebuild refuses a wrapped build script, a vercel.toml or a tracked .vercel/ before any call", () => {
    const wrapped = runCommand("guard-rebuild", { sha: wrapperSha });
    expect(wrapped.status).toBe(1);
    expect(wrapped.out).toContain('script "build"');
    const toml = runCommand("guard-rebuild", { sha: tomlSha });
    expect(toml.status).toBe(1);
    expect(toml.out).toContain("the ref has vercel.toml");
    const compiled = runCommand("guard-rebuild", { sha: compiledSha });
    expect(compiled.status).toBe(1);
    expect(compiled.out).toContain("the ref tracks .vercel/");
    for (const r of [wrapped, toml, compiled]) {
      expect(r.state.guards ?? {}).not.toHaveProperty("3 rebuildable");
      expect(r.calls).toEqual([]);
      expect(r.vercelCalls).toEqual([]);
    }
  });

  it("deploy builds without moving the domain and records the staged production build", () => {
    const routes: Route[] = [
      { match: "/v13/deployments/staged.example", body: { id: "dpl_2", url: "staged.example", readyState: "READY", target: "production", projectId: "prj_1", meta: { gitSha: SHA } } },
    ];
    const r = runCommand("deploy", { sha: SHA }, vercelEnv, routes);
    expect(r.out).not.toContain("::error");
    expect(r.status).toBe(0);
    expect(r.vercelCalls).toEqual([`deploy --prod --skip-domain --yes --meta gitSha=${SHA}`]);
    expect(r.state).toMatchObject({ stagedId: "dpl_2", stagedUrl: "staged.example" });
  });

  it("deploy refuses a staged build of another project", () => {
    const routes: Route[] = [
      { match: "/v13/deployments/staged.example", body: { id: "dpl_2", readyState: "READY", target: "production", projectId: "prj_other", meta: { gitSha: SHA } } },
    ];
    const r = runCommand("deploy", { sha: SHA }, vercelEnv, routes);
    expect(r.status).toBe(1);
    expect(r.out).toContain("belongs to project prj_other");
  });

  it("check-migration-files compares the checkout with the approved tree", () => {
    const app = path.join(dir, "app");
    mkdirSync(path.join(app, "db/migrations"), { recursive: true });
    writeFileSync(path.join(app, "db/migrations/0001_a.sql"), "SELECT 1;\n");
    expect(runCommand("check-migration-files", { sha: repoSha }, { APP_DIR: app }).status).toBe(0);
    writeFileSync(path.join(app, "db/migrations/0002_gen.sql"), "-- contract\nDROP TABLE t;\n");
    const r = runCommand("check-migration-files", { sha: repoSha }, { APP_DIR: app });
    expect(r.status).toBe(1);
    expect(r.out).toContain("0002_gen.sql is on disk but was never approved");
  });

  it("alias-now makes no call when guard 4 recorded no baseline", () => {
    const r = runCommand("alias-now", { guards: { "1 on main": "pass" }, domain: "example.org" }, { JOB_STATUS: "failure", ...vercelEnv });
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([]);
    expect(r.state).not.toHaveProperty("aliasNow");
  });

  it("alias-now reads and records the alias once a baseline exists", () => {
    const routes = [{ match: "/v13/deployments/example.org", body: { id: "dpl_old" } }];
    const state = { domain: "example.org", servingBefore: { id: "dpl_old", gitSha: null } };
    const r = runCommand("alias-now", state, { JOB_STATUS: "failure", ...vercelEnv }, routes);
    expect(r.calls).toHaveLength(1);
    expect(r.state.aliasNow).toBe("dpl_old");
  });

  it("report makes no call and renders the recorded alias", () => {
    const r = runCommand("report", { servingBefore: { id: "dpl_old", gitSha: null }, aliasNow: "dpl_old" }, { JOB_STATUS: "failure", GITHUB_REPOSITORY: "o/r" });
    expect(r.status).toBe(0);
    expect(r.out).toContain("Production domain is unchanged");
    expect(r.calls).toEqual([]);
  });

  it("resolve refuses a production dispatch from a branch other than main", () => {
    const r = runCommand("resolve", {}, { TARGET_ENV: "production", GITHUB_REF: "refs/heads/other", GITHUB_SHA: SHA });
    expect(r.status).toBe(1);
    expect(r.out).toContain("only be dispatched from main");
    expect(r.calls).toEqual([]);
  });

  describe("guard-schema against Vercel responses", () => {
    const domainRecord = { name: "example.org", projectId: "prj_1", verified: true, redirect: null, gitBranch: null };
    const goodProject = { ssoProtection: { deploymentType: "all_except_custom_domains" }, buildCommand: CUTOVER_BUILD_COMMAND, framework: "nextjs", installCommand: null, outputDirectory: null };
    const routes = (over: { serving?: Route; domain?: Route; project?: Route } = {}): Route[] => [
      over.serving ?? { match: "/v13/deployments/example.org", status: 404 },
      over.domain ?? { match: "/v9/projects/prj_1/domains/example.org", body: domainRecord },
      over.project ?? { match: "/v9/projects/prj_1", body: goodProject },
    ];
    const env = { ...vercelEnv, DATABASE_URL_UNPOOLED: "postgres://u@127.0.0.1:1/x" };
    const run = (r: Route[]) => runCommand("guard-schema", { sha: repoSha, domain: "example.org" }, env, r);

    it("passes on a first deploy to a verified domain with Standard Protection", () => {
      const r = run(routes());
      expect(r.out).not.toContain("::error");
      expect(r.status).toBe(0);
      expect(r.state.guards).toMatchObject({ "4 schema": "pass" });
      expect(r.state.refMigrationNames).toEqual(["0001_a.sql"]);
      expect(r.calls).toHaveLength(3);
    });

    it("refuses an unverified domain before reading protection", () => {
      const r = run(routes({ domain: { match: "/domains/", body: { ...domainRecord, verified: false } } }));
      expect(r.status).toBe(1);
      expect(r.out).toContain("not verified");
      expect(r.calls).toHaveLength(2);
    });

    it("refuses a domain the project does not have", () => {
      const r = run(routes({ domain: { match: "/domains/", status: 404 } }));
      expect(r.status).toBe(1);
      expect(r.out).toContain("not a domain of the configured");
    });

    it("refuses protection that would also block the public domain", () => {
      const r = run(routes({ project: { match: "/v9/projects/prj_1", body: { ...goodProject, ssoProtection: { deploymentType: "all" } } } }));
      expect(r.status).toBe(1);
      expect(r.out).toContain("Standard Protection");
    });

    it("refuses while the project's build command still migrates (production stays closed until cutover)", () => {
      const project = { ...goodProject, buildCommand: "npm run db:migrate && npm run db:apply-artwork && npm run build" };
      const r = run(routes({ project: { match: "/v9/projects/prj_1", body: project } }));
      expect(r.status).toBe(1);
      expect(r.out).toContain("not set up for build-then-migrate");
      expect(r.state.guards ?? {}).not.toHaveProperty("4 schema");
    });

    it("refuses a domain assigned to a custom environment", () => {
      const r = run(routes({ domain: { match: "/domains/", body: { ...domainRecord, customEnvironmentId: "env_staging" } } }));
      expect(r.status).toBe(1);
      expect(r.out).toContain("custom environment env_staging");
    });

    it("refuses a domain served by another project", () => {
      const r = run(routes({ serving: { match: "/v13/deployments/", body: { id: "dpl_x", projectId: "prj_other" } } }));
      expect(r.status).toBe(1);
      expect(r.out).toContain("served by project prj_other");
      expect(r.calls).toHaveLength(1);
    });
  });

  it("check-staged refuses when either probe is answered", () => {
    const routes: Route[] = [
      { match: "/v9/projects/prj_1", body: { ssoProtection: { deploymentType: "all_except_custom_domains" } } },
      { match: "staged.example/api/", status: 200, body: { count: 1 } },
      { match: "staged.example/", status: 401 },
    ];
    const r = runCommand("check-staged", { stagedUrl: "staged.example" }, vercelEnv, routes);
    expect(r.status).toBe(1);
    expect(r.state.stagedAnonymous).toContain("/api/listings?countOnly=1 NOT refused (200)");
    expect(r.calls.filter((c) => c.includes("staged.example")).every((c) => c.endsWith("redirect=manual"))).toBe(true);
  });

  it("verify runs the smoke test after the alias checks and without following redirects", () => {
    const routes: Route[] = [
      { match: "/v13/deployments/example.org", body: { id: "dpl_2", meta: { gitSha: SHA } } },
      { match: "example.org/api/listings", body: { count: 4 } },
    ];
    const r = runCommand("verify", { domain: "example.org", stagedId: "dpl_2", sha: SHA }, vercelEnv, routes);
    expect(r.status).toBe(0);
    expect(r.calls).toHaveLength(2);
    expect(r.calls[0]).toContain("/v13/deployments/");
    expect(r.calls[1]).toBe("https://example.org/api/listings?countOnly=1 redirect=manual");
  });
});

describe("report", () => {
  it("states that the alias is unchanged after a failure before promote", () => {
    const text = renderReport(
      {
        sha: SHA,
        targetEnv: "production",
        servingBefore: { id: "dpl_old", gitSha: null },
        migrationsBefore: ["0001_a.sql"],
        migrationsAfter: ["0001_a.sql", "0002_b.sql"],
        failure: "migrate: boom",
      },
      "failure",
      "owner/repo",
      "dpl_old",
    );
    expect(text).toContain("Production domain is unchanged");
    expect(text).toContain("Committed by this run: `0002_b.sql`");
    expect(text).toContain("README.md#recover-from-a-failed-deploy");
  });

  it("flags a moved alias loudly", () => {
    const text = renderReport({ servingBefore: { id: "dpl_old", gitSha: null } }, "failure", "owner/repo", "dpl_new");
    expect(text).toContain("Check production now");
  });
});

describe("ref input and git guards", () => {
  it("rejects option-like and range refs", () => {
    for (const bad of ["--upload-pack=x", "-x", "a..b", "a b", "a;b", "$(x)", "a".repeat(201)]) {
      expect(() => validateRefInput(bad)).toThrow("Invalid ref");
    }
    expect(validateRefInput("  ")).toBe("");
    expect(validateRefInput("feature/x-1.2")).toBe("feature/x-1.2");
  });

  describe("in a repository", () => {
    let dir: string;
    let onMain: string;
    let unmerged: string;
    let linked: string;
    let dirLinked: string;
    let noDb: string;
    // Hooks off: the host's global git hooks must not slow down or alter the fixtures.
    const git = (...args: string[]) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: dir, encoding: "utf8" }).trim();

    beforeAll(() => {
      dir = mkdtempSync(path.join(tmpdir(), "deploy-guards-"));
      git("init", "-q", "-b", "main");
      git("config", "user.email", "t@example.invalid");
      git("config", "user.name", "T");
      git("config", "commit.gpgsign", "false");
      mkdirSync(path.join(dir, "db/migrations"), { recursive: true });
      writeFileSync(path.join(dir, "db/migrations/0001_a.sql"), "SELECT 1;\n");
      writeFileSync(path.join(dir, "db/migrations/0002_drop.sql"), "-- contract\nSELECT 2;\n");
      writeFileSync(path.join(dir, "db/migrations/notes.md"), "ignored\n");
      git("add", ".");
      git("commit", "-q", "-m", "one");
      onMain = git("rev-parse", "HEAD");
      git("update-ref", "refs/remotes/origin/main", onMain);
      git("switch", "-q", "-c", "feature");
      writeFileSync(path.join(dir, "db/migrations/0003_c.sql"), "SELECT 3;\n");
      // A non-ASCII name, which git quotes in ls-tree output unless told not to.
      writeFileSync(path.join(dir, "db/migrations/0004_rénames.sql"), "-- contract\nSELECT 4;\n");
      git("add", ".");
      git("commit", "-q", "-m", "two");
      unmerged = git("rev-parse", "HEAD");
      // A symlink named like a migration: the runner would read it, so the guard must refuse the ref.
      symlinkSync("0004_rénames.sql", path.join(dir, "db/migrations/0005_link.sql"));
      git("add", ".");
      git("commit", "-q", "-m", "three");
      linked = git("rev-parse", "HEAD");
      git("reset", "-q", "--hard", unmerged);
      // db/migrations itself a symlink to a directory the guard would never list.
      git("rm", "-q", "-r", "db/migrations");
      mkdirSync(path.join(dir, "elsewhere"));
      writeFileSync(path.join(dir, "elsewhere/0001_a.sql"), "SELECT 1;\n");
      writeFileSync(path.join(dir, "elsewhere/0002_drop.sql"), "-- contract\nDROP TABLE t;\n");
      mkdirSync(path.join(dir, "db"), { recursive: true });
      symlinkSync("../elsewhere", path.join(dir, "db/migrations"));
      git("add", ".");
      git("commit", "-q", "-m", "dir link");
      dirLinked = git("rev-parse", "HEAD");
      // No db directory at all.
      git("rm", "-q", "-r", "db");
      git("commit", "-q", "-m", "no db");
      noDb = git("rev-parse", "HEAD");
      git("reset", "-q", "--hard", unmerged);
      git("update-ref", "refs/remotes/origin/feature", unmerged);
      git("tag", "v1", onMain);
      // Tags that shadow the remote-tracking branches under a short-name lookup.
      git("tag", "origin/main", unmerged);
      git("tag", "main", unmerged);
    });

    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it("guard 1: on main only when reachable from origin/main", () => {
      expect(isOnMain(onMain, dir)).toBe(true);
      expect(isOnMain(unmerged, dir)).toBe(false);
    });

    it("resolves an empty ref to the default SHA", () => {
      expect(resolveSha("", onMain, dir)).toBe(onMain);
      expect(() => resolveSha("", "main", dir)).toThrow("full SHA");
    });

    it("resolves branches, tags and SHAs to one full SHA", () => {
      expect(resolveSha("feature", onMain, dir)).toBe(unmerged);
      expect(resolveSha("v1", unmerged, dir)).toBe(onMain);
      expect(resolveSha(unmerged, onMain, dir)).toBe(unmerged);
      expect(resolveSha(unmerged.slice(0, 10), onMain, dir)).toBe(unmerged);
    });

    it("refuses refs it cannot resolve without fetching option-like input", () => {
      expect(() => resolveSha("--upload-pack=touch /tmp/x", onMain, dir)).toThrow("Invalid ref");
      expect(() => resolveSha("does-not-exist", onMain, dir)).toThrow();
    });

    it("guard 1 is not fooled by a tag named origin/main", () => {
      // Under a short-name lookup the tag wins and points at the unmerged commit.
      expect(isOnMain(unmerged, dir)).toBe(false);
      expect(isOnMain(onMain, dir)).toBe(true);
    });

    it("resolves a branch name to the remote-tracking branch, not a tag of the same name", () => {
      expect(resolveSha("main", unmerged, dir)).toBe(onMain);
      expect(resolveSha("origin/main", unmerged, dir)).toBe(onMain);
      expect(resolveSha("refs/tags/origin/main", onMain, dir)).toBe(unmerged);
    });

    it("refuses a ref whose db/migrations is a symlink, or missing", () => {
      expect(() => migrationNamesAt(dirLinked, dir)).toThrow("db/migrations is not a directory");
      expect(() => migrationNamesAt(noDb, dir)).toThrow("db is missing");
    });

    it("refuses a ref where a migration-named entry is not a regular file", () => {
      expect(() => migrationNamesAt(linked, dir)).toThrow("not a regular file");
      expect(() => readMigrationsAt(linked, dir)).toThrow("0005_link.sql");
    });

    it("reads migration files at a commit, including non-ASCII names", () => {
      expect(migrationNamesAt(onMain, dir)).toEqual(["0001_a.sql", "0002_drop.sql"]);
      expect(migrationNamesAt(unmerged, dir)).toEqual(["0001_a.sql", "0002_drop.sql", "0003_c.sql", "0004_rénames.sql"]);
      expect(readMigrationsAt(onMain, dir)["0002_drop.sql"]).toContain("-- contract");
    });

    it("guard 4 sees a contract migration with a non-ASCII name next to another pending file", () => {
      const verdict = evaluateSchema({
        applied: ["0001_a.sql", "0002_drop.sql"],
        refMigrations: readMigrationsAt(unmerged, dir),
        serving: ["0001_a.sql", "0002_drop.sql"],
      });
      expect(verdict.contractPending).toEqual(["0004_rénames.sql"]);
      expect(verdict.ok).toBe(false);
      expect(verdict.message).toContain("must ship alone");
    });
  });
});
