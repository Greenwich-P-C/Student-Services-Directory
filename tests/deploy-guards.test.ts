import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkCi,
  domainFor,
  evaluateCiRun,
  evaluateProduction,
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
  unappliedMigrations,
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
  it("lists expected migrations the readback does not show as applied", () => {
    expect(unappliedMigrations(["0013_a.sql", "0014_b.sql"], ["0013_a.sql"])).toEqual(["0014_b.sql"]);
    expect(unappliedMigrations([], ["0001_a.sql"])).toEqual([]);
    expect(unappliedMigrations(["0013_a.sql"], ["0001_a.sql", "0013_a.sql"])).toEqual([]);
  });

  it("treats an unread applied set or pending set as not applied", () => {
    expect(unappliedMigrations(["0013_a.sql"], undefined)).toHaveLength(1);
    expect(unappliedMigrations(undefined, [])).toHaveLength(1);
  });

  it("reads Deployment Protection from the project, not from a 401 or 403", () => {
    expect(parseProtection({ ssoProtection: { deploymentType: "all_except_custom_domains" } })).toBe(true);
    expect(parseProtection({ ssoProtection: null })).toBe(false);
    expect(parseProtection({})).toBe(false);
    expect(parseProtection(null)).toBe(false);
    expect(parseProtection({ ssoProtection: {} })).toBe(false);
    // A mode that protects previews only leaves a production deployment's generated URL public.
    expect(parseProtection({ ssoProtection: { deploymentType: "preview" } })).toBe(false);
    expect(parseProtection({ ssoProtection: { deploymentType: "all" } })).toBe(true);
    expect(parseProtection({ ssoProtection: { deploymentType: "none" } })).toBe(false);
  });

  it("compares the whole ledger, so a migration that deletes an earlier row is caught", () => {
    const expected = ["0001_a.sql", "0002_b.sql", "0003_c.sql"];
    expect(unappliedMigrations(expected, ["0002_b.sql", "0003_c.sql"])).toEqual(["0001_a.sql"]);
    expect(unappliedMigrations(expected, [])).toEqual(expected);
    expect(unappliedMigrations([], [])).toEqual([]);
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

describe("commands, run as the workflow runs them", () => {
  // No network: each case must finish, or refuse, before any call. A call would
  // fail on the unreachable proxy below and change the outcome.
  const dir = mkdtempSync(path.join(tmpdir(), "deploy-cmd-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function runCommand(command: string, state: object, env: Record<string, string> = {}) {
    const stateFile = path.join(dir, `${command}-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(stateFile, JSON.stringify(state));
    const result = spawnSync("node", [path.resolve("scripts/deploy/deploy.ts"), command], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "",
        DEPLOY_STATE: stateFile,
        HTTPS_PROXY: "http://127.0.0.1:9",
        ...env,
      } as unknown as NodeJS.ProcessEnv,
    });
    return { status: result.status, out: `${result.stdout}${result.stderr}`, state: JSON.parse(readFileSync(stateFile, "utf8")) as Record<string, unknown> };
  }

  it("promote refuses before any Vercel call when the ledger lacks a migration the ref carries", () => {
    const r = runCommand("promote", { stagedId: "dpl_2", refMigrationNames: ["0001_a.sql", "0002_b.sql"], migrationsAfter: ["0002_b.sql"] });
    expect(r.status).toBe(1);
    expect(r.out).toContain("Not promoting");
    expect(r.out).toContain("0001_a.sql");
    expect(r.out).not.toContain("VERCEL_TOKEN");
  });

  it("promote refuses when the applied set was never read", () => {
    const r = runCommand("promote", { stagedId: "dpl_2", refMigrationNames: ["0001_a.sql"] });
    expect(r.status).toBe(1);
    expect(r.out).toContain("Not promoting");
  });

  it("alias-now makes no call and leaves the state alone when guard 4 recorded no baseline", () => {
    const env = { JOB_STATUS: "failure", VERCEL_TOKEN: "t", VERCEL_ORG_ID: "team_x" };
    const r = runCommand("alias-now", { guards: { "1 on main": "pass" }, domain: "example.org" }, env);
    expect(r.status).toBe(0);
    expect(r.state).not.toHaveProperty("aliasNow");
  });

  it("report holds no credentials, makes no call, and renders the recorded alias", () => {
    const r = runCommand("report", { servingBefore: { id: "dpl_old", gitSha: null }, aliasNow: "dpl_old" }, { JOB_STATUS: "failure", GITHUB_REPOSITORY: "o/r" });
    expect(r.status).toBe(0);
    expect(r.out).toContain("Production domain is unchanged");
  });

  it("resolve refuses a production dispatch from a branch other than main", () => {
    const r = runCommand("resolve", {}, { TARGET_ENV: "production", GITHUB_REF: "refs/heads/other", GITHUB_SHA: SHA });
    expect(r.status).toBe(1);
    expect(r.out).toContain("only be dispatched from main");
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
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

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
