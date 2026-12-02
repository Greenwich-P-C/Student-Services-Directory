import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  checkCi,
  evaluateCiRun,
  evaluateProduction,
  evaluateRebuild,
  evaluateSchema,
  hasContractMarker,
  isOnMain,
  isStagedRefused,
  migrationNamesAt,
  parseDeployment,
  parseListingsCount,
  readAppliedMigrations,
  readMigrationsAt,
  renderReport,
  resolveSha,
  selectCiRun,
  teamQuery,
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
    expect(calls).toEqual(["run 7", "attempt 7/2"]);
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

describe("Vercel responses and production checks", () => {
  it("reads gitSha, and falls back to a Git deployment's commit", () => {
    expect(parseDeployment({ id: "dpl_1", url: "x.vercel.app", readyState: "READY", meta: { gitSha: SHA } }).gitSha).toBe(SHA);
    expect(parseDeployment({ id: "dpl_1", meta: { githubCommitSha: "c".repeat(40) } }).gitSha).toBe("c".repeat(40));
    expect(parseDeployment({ id: "dpl_1" })).toMatchObject({ gitSha: null, readyState: "UNKNOWN" });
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
      git("add", ".");
      git("commit", "-q", "-m", "two");
      unmerged = git("rev-parse", "HEAD");
      git("update-ref", "refs/remotes/origin/feature", unmerged);
      git("tag", "v1", onMain);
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

    it("reads migration files at a commit", () => {
      expect(migrationNamesAt(onMain, dir)).toEqual(["0001_a.sql", "0002_drop.sql"]);
      expect(migrationNamesAt(unmerged, dir)).toEqual(["0001_a.sql", "0002_drop.sql", "0003_c.sql"]);
      expect(readMigrationsAt(onMain, dir)["0002_drop.sql"]).toContain("-- contract");
    });
  });
});
