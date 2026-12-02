/**
 * Logic for .github/workflows/deploy.yml, kept out of the workflow so it can be
 * unit-tested (tests/deploy-guards.test.ts) and linted.
 *
 * Run by the workflow with plain `node` (Node strips the types), from the
 * trusted checkout of the workflow's own commit. It has no imports outside
 * node:*, so it needs no `npm ci` and a deployed ref cannot alter the guards.
 * Keep it free of enums, namespaces and parameter properties, which type
 * stripping does not support.
 *
 * Every command reads its inputs from environment variables and records
 * progress in a JSON state file, which the final `report` command renders into
 * the job summary. Secrets are never written to the state file or the summary.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------
// Pure logic
// ---------------------------------------------------------------------------

export const CI_WORKFLOW = "ci.yml";
export const DEFAULT_DOMAIN = "greenwichpnc.org.au";
export const MIGRATIONS_PATH = "db/migrations";
export const REQUIRED_SCRIPTS = ["db:apply-artwork", "db:migrate"] as const;

const SHA_RE = /^[0-9a-f]{40}$/;
const MIGRATION_FILE_RE = /^\d{4}_.+\.sql$/;

export type Verdict = { ok: boolean; message: string };

/** A commit-ish typed into the dispatch form. Empty means "use the default". */
export function validateRefInput(input: string): string {
  const ref = input.trim();
  if (ref === "") return "";
  if (ref.length > 200 || ref.includes("..") || !/^[A-Za-z0-9][A-Za-z0-9._/~^-]*$/.test(ref)) {
    throw new Error(`Invalid ref "${ref.slice(0, 80)}". Use a branch, tag or commit SHA.`);
  }
  return ref;
}

export type WorkflowRun = {
  id: number;
  run_number: number;
  run_attempt: number;
  status: string | null;
  conclusion: string | null;
  head_sha: string;
  head_branch: string | null;
  event: string;
};

/** The newest push run on main for exactly this SHA, or null. */
export function selectCiRun(runs: WorkflowRun[], sha: string): WorkflowRun | null {
  const matching = runs.filter((r) => r.head_sha === sha && r.event === "push" && r.head_branch === "main");
  matching.sort((a, b) => b.run_number - a.run_number);
  return matching[0] ?? null;
}

/** Guard 2 verdict for one run attempt. */
export function evaluateCiRun(run: WorkflowRun | null, sha: string): Verdict {
  if (!run) return { ok: false, message: `no CI result for ${sha}` };
  if (run.head_sha !== sha) return { ok: false, message: `no CI result for ${sha}` };
  if (run.status !== "completed") {
    return { ok: false, message: `CI still running for ${sha}; dispatch again when green` };
  }
  if (run.conclusion !== "success") {
    return { ok: false, message: `CI did not pass for ${sha} (conclusion: ${run.conclusion ?? "none"})` };
  }
  return { ok: true, message: `CI passed for ${sha} (run ${run.id}, attempt ${run.run_attempt})` };
}

export type RunsApi = {
  listRuns(sha: string): Promise<WorkflowRun[]>;
  getRun(id: number): Promise<WorkflowRun>;
  getAttempt(id: number, attempt: number): Promise<WorkflowRun>;
};

/**
 * Guard 2: newest matching run, then its latest attempt, read directly. A
 * listing can show an older attempt's result, so it never decides the verdict.
 */
export async function checkCi(api: RunsApi, sha: string): Promise<Verdict> {
  const run = selectCiRun(await api.listRuns(sha), sha);
  if (!run) return evaluateCiRun(null, sha);
  const unsettled: Verdict = { ok: false, message: `CI changed while it was being checked for ${sha}; dispatch again when green` };
  const latest = await api.getRun(run.id);
  // The listing is newer than the run read: a re-run is starting. Fail closed.
  if (latest.run_attempt < run.run_attempt) return unsettled;
  const attempt = await api.getAttempt(latest.id, latest.run_attempt);
  // A re-run began between the reads, so the attempt just read is no longer the latest.
  const again = await api.getRun(run.id);
  if (again.run_attempt !== latest.run_attempt || attempt.run_attempt !== latest.run_attempt) return unsettled;
  return evaluateCiRun(attempt, sha);
}

/** Guard 3: the ref's package.json can run the current build chain. */
export function evaluateRebuild(packageJson: string | null): Verdict {
  const refusal = {
    ok: false,
    message: "this revision predates the current build; use Vercel Instant Rollback for it",
  };
  if (packageJson === null) return refusal;
  let scripts: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(packageJson) as { scripts?: Record<string, unknown> };
    scripts = parsed.scripts ?? {};
  } catch {
    return refusal;
  }
  const missing = REQUIRED_SCRIPTS.filter((name) => {
    const body = scripts[name];
    return typeof body !== "string" || body.trim() === "";
  });
  if (missing.length) return refusal;
  return { ok: true, message: "package.json defines db:apply-artwork and db:migrate" };
}

/**
 * The build and migration commands this workflow supports, exactly. Guard 3
 * compares the ref against these instead of searching commands for anything
 * that looks like a migration: every spelling outside the list is refused.
 * Change a script and this list in the same PR; once merged, the workflow on
 * main accepts the new value. A historical ref with other values is refused,
 * like one that predates the build chain.
 */
export const CUTOVER_BUILD_COMMAND = "npm run db:apply-artwork && npm run build";
export const SUPPORTED_SCRIPTS: Readonly<Record<string, string>> = {
  build: "next build",
  "db:apply-artwork": "node --env-file-if-exists=.env.local --import tsx scripts/apply-site-artwork.ts",
  "db:migrate": "node --env-file-if-exists=.env.local --import tsx scripts/migrate.ts",
};
/** npm runs these around install, the build chain or the migration. None may exist. */
export const FORBIDDEN_HOOKS = [
  "preinstall", "install", "postinstall", "prepublish", "preprepare", "prepare", "postprepare", "dependencies",
  "prebuild", "postbuild", "predb:apply-artwork", "postdb:apply-artwork", "predb:migrate", "postdb:migrate",
];
/** Configuration files Vercel reads besides vercel.json. */
export const OTHER_VERCEL_CONFIG = /^(vercel\.(ts|mts|cts|js|mjs|cjs|toml|yaml|yml)|now\.json)$/i;
/** vercel.json keys that configure routing or scheduling only. Any other key (build, install or ignore commands, builders) is refused. */
export const ALLOWED_VERCEL_KEYS = ["$schema", "regions", "git", "crons", "headers", "redirects", "rewrites", "cleanUrls", "trailingSlash"];

/** Guard 3: the ref's build and migration configuration is exactly the supported one. */
export function evaluateRefBuildConfig(packageJson: string | null, vercelJson: string | null, rootEntries: string[] = []): Verdict {
  const problems: string[] = [];
  let scripts: Record<string, unknown> = {};
  try {
    scripts = (packageJson ? (JSON.parse(packageJson) as { scripts?: Record<string, unknown> }).scripts : undefined) ?? {};
  } catch {
    return { ok: false, message: "the ref's package.json is not valid JSON" };
  }
  for (const [name, expected] of Object.entries(SUPPORTED_SCRIPTS)) {
    if (scripts[name] !== expected) problems.push(`package.json script "${name}" is ${JSON.stringify(scripts[name] ?? null)}, expected ${JSON.stringify(expected)}`);
  }
  for (const hook of FORBIDDEN_HOOKS) {
    if (hook in scripts) problems.push(`package.json defines the "${hook}" hook`);
  }
  // Vercel also reads its project configuration from these files, and any of
  // them can override the build command. Only vercel.json is checked, so the
  // others may not exist.
  for (const name of rootEntries) {
    if (OTHER_VERCEL_CONFIG.test(name)) problems.push(`the ref has ${name}; only vercel.json may configure Vercel`);
    // The CLI reads a compiled .vercel/vercel.json in place of the root one
    // (in place of nothing, when the root has none) and sends its build
    // settings with the deployment. Upload filtering does not stop that.
    if (name.toLowerCase() === ".vercel") problems.push("the ref tracks .vercel/, whose vercel.json the Vercel CLI would read instead of the checked one");
  }
  if (vercelJson !== null) {
    let config: unknown;
    try {
      config = JSON.parse(vercelJson);
    } catch {
      return { ok: false, message: "the ref's vercel.json is not valid JSON" };
    }
    if (typeof config !== "object" || config === null || Array.isArray(config)) {
      problems.push("vercel.json is not an object");
    } else {
      for (const key of Object.keys(config)) {
        if (!ALLOWED_VERCEL_KEYS.includes(key)) problems.push(`vercel.json sets "${key}"`);
      }
    }
  }
  return problems.length
    ? { ok: false, message: `the ref's build configuration is not the supported one: ${problems.join("; ")}. Update SUPPORTED_SCRIPTS in scripts/deploy/deploy.ts in the same PR if the change is intended.` }
    : { ok: true, message: "the ref's build configuration is the supported one" };
}

/**
 * Guard 4: the Vercel project builds with exactly the cutover command and runs
 * no other command of its own. Until cutover changes the build command, this
 * keeps production dispatch closed whatever the ref contains.
 */
export function evaluateProjectBuildSettings(project: unknown): Verdict {
  const p = (project ?? {}) as Record<string, unknown>;
  const empty = (v: unknown) => v === undefined || v === null || v === "";
  const problems: string[] = [];
  if (p.buildCommand !== CUTOVER_BUILD_COMMAND) problems.push(`its build command is ${JSON.stringify(p.buildCommand ?? null)}, expected ${JSON.stringify(CUTOVER_BUILD_COMMAND)}`);
  if (!empty(p.installCommand)) problems.push(`it sets an install command (${JSON.stringify(p.installCommand)})`);
  if (!empty(p.commandForIgnoringBuildStep)) problems.push("it sets an ignored build step command");
  if (!empty(p.rootDirectory)) problems.push(`it sets a root directory (${JSON.stringify(p.rootDirectory)})`);
  // Any other preset can publish a static folder instead of the Next.js app,
  // which would reach READY, migrate and take traffic before the smoke test.
  if (p.framework !== "nextjs") problems.push(`its framework preset is ${JSON.stringify(p.framework ?? null)}, expected "nextjs"`);
  // An empty string is an override too: Vercel's builder detection then
  // publishes the frontend as static files instead of building Next.js.
  if (p.outputDirectory !== undefined && p.outputDirectory !== null) problems.push(`it sets an output directory (${JSON.stringify(p.outputDirectory)})`);
  return problems.length
    ? { ok: false, message: `the Vercel project is not set up for build-then-migrate: ${problems.join("; ")}. See cutover step 6.` }
    : { ok: true, message: "the Vercel project builds with the cutover command" };
}

export function migrationFiles(names: string[]): string[] {
  return names.filter((n) => MIGRATION_FILE_RE.test(n)).sort();
}

/** A migration is destructive (drop or rename) when it carries a `-- contract` line. */
export function hasContractMarker(sql: string): boolean {
  return /^[ \t]*--[ \t]*contract\b/im.test(sql);
}

export type SchemaInput = {
  /** Names in the production schema_migrations table. */
  applied: string[];
  /** The ref's migration files, name to SQL. */
  refMigrations: Record<string, string>;
  /** Migration files at the serving deployment's gitSha. Null when unknown. */
  serving: string[] | null;
};

export type SchemaVerdict = Verdict & {
  reasons: string[];
  pending: string[];
  contractPending: string[];
};

const list = (names: string[]) => names.join(", ");

/** Guard 4: the schema is compatible with the ref. */
export function evaluateSchema(input: SchemaInput): SchemaVerdict {
  const appliedSet = new Set(input.applied);
  const refNames = migrationFiles(Object.keys(input.refMigrations));
  const refSet = new Set(refNames);
  const reasons: string[] = [];

  const unknownToRef = [...appliedSet].filter((n) => !refSet.has(n)).sort();
  if (unknownToRef.length) {
    reasons.push(
      `ref older than the schema: production has applied ${list(unknownToRef)}, which this ref lacks. ` +
        "Fix forward, or use Vercel Instant Rollback to the immediately previous deployment.",
    );
  }

  const pending = refNames.filter((n) => !appliedSet.has(n));
  const contractPending = pending.filter((n) => hasContractMarker(input.refMigrations[n] ?? ""));
  if (contractPending.length) {
    if (pending.length > 1) {
      reasons.push(
        `unsafe drop: contract migration ${list(contractPending)} must ship alone, but pending files are ${list(pending)}.`,
      );
    }
    if (input.serving === null) {
      reasons.push(
        `unsafe drop: contract migration ${list(contractPending)} is pending and the serving deployment's migration set could not be read.`,
      );
    } else {
      const servingSet = new Set(input.serving);
      const notServing = [...appliedSet].filter((n) => !servingSet.has(n)).sort();
      const notApplied = [...servingSet].filter((n) => !appliedSet.has(n)).sort();
      if (notServing.length || notApplied.length) {
        reasons.push(
          `unsafe drop: contract migration ${list(contractPending)} is pending, but the serving deployment's migrations differ from the applied set` +
            ` (applied but not serving: ${list(notServing) || "none"}; serving but not applied: ${list(notApplied) || "none"}).` +
            " Ship the release that stops using the column first, and let it serve.",
        );
      }
    }
  }

  return {
    ok: reasons.length === 0,
    message: reasons.length ? reasons.join(" ") : `schema compatible; pending: ${list(pending) || "none"}`,
    reasons,
    pending,
    contractPending,
  };
}

/** Anonymous access to the staged URL must be refused (Deployment Protection). */
export function isStagedRefused(status: number, location: string | null): boolean {
  if (status === 401 || status === 403) return true;
  if (status >= 300 && status < 400 && location) {
    try {
      const host = new URL(location, "https://staged.invalid").hostname;
      return host === "vercel.com" || host.endsWith(".vercel.com");
    } catch {
      return false;
    }
  }
  return false;
}

/** The smoke test answer: a numeric `count`. */
export function parseListingsCount(body: string): number | null {
  try {
    const value = (JSON.parse(body) as { count?: unknown }).count;
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export type Deployment = {
  id: string;
  url: string;
  readyState: string;
  target: string | null;
  projectId: string | null;
  gitSha: string | null;
};

/**
 * Whether the project's Deployment Protection suits this workflow: it covers a
 * production deployment's generated URL (so the staged build is private), but
 * not the production custom domain (so the public smoke test can pass).
 * `preview` leaves the staged URL public; `all` also blocks the public site.
 */
export function parseProtection(project: unknown): boolean {
  const sso = ((project ?? {}) as Record<string, unknown>).ssoProtection;
  if (typeof sso !== "object" || sso === null) return false;
  const suitable = ["all_except_custom_domains", "prod_deployment_urls_and_all_previews"];
  const mode = (sso as Record<string, unknown>).deploymentType;
  return typeof mode === "string" && suitable.includes(mode);
}

/**
 * The project-domain record proves the domain will receive this project's
 * production traffic: same name and project, verified, not a redirect, and
 * not tied to a Git branch (a branch domain is not the production alias).
 */
export function evaluateProjectDomain(record: unknown, domain: string, projectId: string): Verdict {
  if (record === null || typeof record !== "object") {
    return { ok: false, message: `${domain} is not a domain of the configured Vercel project. Check PRODUCTION_DOMAIN and VERCEL_PROJECT_ID.` };
  }
  const r = record as Record<string, unknown>;
  const problems: string[] = [];
  if (typeof r.name !== "string" || r.name.toLowerCase() !== domain.toLowerCase()) problems.push(`it names ${String(r.name)}`);
  if (r.projectId !== projectId) problems.push(`it belongs to project ${String(r.projectId)}`);
  if (r.verified !== true) problems.push("it is not verified");
  if (typeof r.redirect === "string" && r.redirect !== "") problems.push(`it redirects to ${r.redirect}`);
  if (typeof r.gitBranch === "string" && r.gitBranch !== "") problems.push(`it is assigned to branch ${r.gitBranch}`);
  if (r.customEnvironmentId != null) problems.push(`it is assigned to custom environment ${String(r.customEnvironmentId)}`);
  return problems.length
    ? { ok: false, message: `${domain} is not a verified production domain of the configured project: ${problems.join("; ")}.` }
    : { ok: true, message: `${domain} is a verified production domain of the configured project` };
}

/** The staged deployment is a production build of the project we mean to promote. */
export function evaluateStaged(d: Deployment, projectId: string): Verdict {
  if (d.projectId !== projectId) {
    return { ok: false, message: `Deployment ${d.id} belongs to project ${d.projectId ?? "unknown"}, not the configured project.` };
  }
  if (d.target !== "production") {
    return { ok: false, message: `Deployment ${d.id} targets ${d.target ?? "nothing"}, not production.` };
  }
  return { ok: true, message: "staged deployment is a production build of the configured project" };
}

/**
 * Reads a deployment from a Vercel API response. A Vercel Git deployment
 * records its commit as githubCommitSha rather than the gitSha we set, so a
 * serving deployment from before the cutover still has a readable commit.
 */
export function parseDeployment(json: unknown): Deployment {
  const d = (json ?? {}) as Record<string, unknown>;
  const meta = (d.meta ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
  const id = str(d.id) ?? str(d.uid);
  if (!id) throw new Error("Vercel returned a deployment without an id.");
  return {
    id,
    url: str(d.url) ?? "",
    readyState: str(d.readyState) ?? str(d.status) ?? "UNKNOWN",
    target: str(d.target),
    projectId: str(d.projectId),
    gitSha: str(meta.gitSha) ?? str(meta.githubCommitSha),
  };
}

export type ProductionCheck = {
  aliasId: string | null;
  aliasGitSha: string | null;
  promotedId: string;
  expectedSha: string;
  count: number | null;
};

export type CheckResult = { name: string; ok: boolean; detail: string };

/** Post-promote verification, in the order the design requires. */
export function evaluateProduction(c: ProductionCheck): CheckResult[] {
  return [
    {
      name: "Production alias resolves to the promoted deployment",
      ok: c.aliasId === c.promotedId,
      detail: `alias → ${c.aliasId ?? "not found"}, promoted ${c.promotedId}`,
    },
    {
      name: "Deployment gitSha equals the resolved SHA",
      ok: c.aliasGitSha === c.expectedSha,
      detail: `gitSha ${c.aliasGitSha ?? "missing"}, expected ${c.expectedSha}`,
    },
    {
      name: "Smoke test: /api/listings?countOnly=1 returns 200 with a numeric count",
      ok: c.count !== null,
      detail: c.count === null ? "no numeric count" : `count ${c.count}`,
    },
  ];
}

/** Applied migrations through a query runner (psql in the workflow). */
export function readAppliedMigrations(run: (sql: string) => string): string[] {
  if (run("SELECT to_regclass('public.schema_migrations') IS NOT NULL").trim() !== "t") return [];
  return run("SELECT name FROM schema_migrations ORDER BY name")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

export function teamQuery(orgId: string): string {
  return orgId.startsWith("team_") ? `?teamId=${encodeURIComponent(orgId)}` : "";
}

// ---------------------------------------------------------------------------
// Git
// ---------------------------------------------------------------------------

function git(args: string[], cwd: string): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function tryRevParse(name: string, cwd: string): string | null {
  const r = spawnSync("git", ["rev-parse", "--verify", "--quiet", "--end-of-options", `${name}^{commit}`], {
    cwd,
    encoding: "utf8",
  });
  const out = r.stdout.trim();
  return r.status === 0 && SHA_RE.test(out) ? out : null;
}

/** Resolves the dispatch ref to one full SHA. Every later step uses it. */
export function resolveSha(refInput: string, defaultSha: string, cwd: string): string {
  const ref = validateRefInput(refInput);
  if (ref === "") {
    if (!SHA_RE.test(defaultSha)) throw new Error("The workflow commit SHA is not a full SHA.");
    return defaultSha;
  }
  // Fully qualified, so a tag or branch named like a remote cannot shadow it.
  // A spelling that already names a remote-tracking branch (`origin/main`) wins over a tag of that name.
  for (const candidate of [`refs/remotes/${ref}`, `refs/remotes/origin/${ref}`, `refs/tags/${ref}`, ref]) {
    const sha = tryRevParse(candidate, cwd);
    if (sha) return sha;
  }
  git(["fetch", "--no-tags", "origin", ref], cwd);
  const fetched = tryRevParse("FETCH_HEAD", cwd);
  if (!fetched) throw new Error(`Could not resolve "${ref}" to a commit.`);
  return fetched;
}

/** Guard 1: the SHA is reachable from origin/main. */
export function isOnMain(sha: string, cwd: string): boolean {
  const r = spawnSync("git", ["merge-base", "--is-ancestor", sha, "refs/remotes/origin/main"], { cwd, encoding: "utf8" });
  if (r.status === 0) return true;
  if (r.status === 1) return false;
  throw new Error(`git merge-base failed: ${r.stderr.trim() || `exit ${r.status}`}`);
}

function hasCommit(sha: string, cwd: string): boolean {
  return tryRevParse(sha, cwd) !== null;
}

function ensureCommit(sha: string, cwd: string): void {
  if (!hasCommit(sha, cwd)) git(["fetch", "--no-tags", "origin", sha], cwd);
}

/** Regular files under db/migrations at a commit, by the same name rule as the migration runner. */
export function migrationNamesAt(sha: string, cwd: string): string[] {
  // Every component of the path must be a real directory. If `db` or
  // `db/migrations` were a symlink, ls-tree would list nothing while the
  // runner followed the link and applied files this guard never saw.
  const parts = MIGRATIONS_PATH.split("/");
  for (let i = 1; i <= parts.length; i++) {
    const component = parts.slice(0, i).join("/");
    const entry = git(["ls-tree", "-z", sha, "--", component], cwd).split("\0")[0] ?? "";
    const [mode, type] = entry.slice(0, Math.max(entry.indexOf("\t"), 0)).split(" ");
    if (type !== "tree" || mode !== "040000") {
      throw new Error(`${component} is ${entry ? `not a directory (mode ${mode})` : "missing"} at ${sha}. Refusing to deploy a ref the guards cannot read in full.`);
    }
  }
  // -z keeps non-ASCII names unquoted, so the guard sees the names the runner reads.
  const out = git(["ls-tree", "-z", sha, `${MIGRATIONS_PATH}/`], cwd);
  const names: string[] = [];
  for (const entry of out.split("\0")) {
    const tab = entry.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type] = entry.slice(0, tab).split(" ");
    const name = path.posix.basename(entry.slice(tab + 1));
    if (!MIGRATION_FILE_RE.test(name)) continue;
    // The runner reads any matching name, following symlinks, so a matching
    // entry that is not a regular file could hide SQL from this guard.
    if (type !== "blob" || (mode !== "100644" && mode !== "100755")) {
      throw new Error(`${MIGRATIONS_PATH}/${name} is not a regular file (mode ${mode}). Refusing to deploy a ref the guards cannot read in full.`);
    }
    names.push(name);
  }
  return migrationFiles(names);
}

/**
 * What the migration runner will read from a checked-out ref, by the runner's
 * own discovery rule (readdir, the same name pattern), compared with the names
 * and bytes guard 4 approved from the Git tree. Catches a checkout or an
 * install step that adds, drops or rewrites a migration file.
 */
export function diskMigrationMismatch(appDir: string, approved: Record<string, string>): string[] {
  const dir = path.join(appDir, MIGRATIONS_PATH);
  const problems: string[] = [];
  let real: string;
  try {
    real = realpathSync(dir);
  } catch {
    return [`${MIGRATIONS_PATH} is missing from the checkout`];
  }
  if (real !== path.join(realpathSync(appDir), MIGRATIONS_PATH)) problems.push(`${MIGRATIONS_PATH} resolves outside the checkout's own path`);
  const onDisk = readdirSync(dir).filter((n) => MIGRATION_FILE_RE.test(n)).sort();
  const approvedNames = Object.keys(approved).sort();
  for (const n of onDisk) if (!(n in approved)) problems.push(`${n} is on disk but was never approved`);
  for (const n of approvedNames) if (!onDisk.includes(n)) problems.push(`${n} was approved but is not on disk`);
  for (const n of onDisk) {
    if (!(n in approved)) continue;
    const file = path.join(dir, n);
    if (!lstatSync(file).isFile()) problems.push(`${n} is not a regular file on disk`);
    else if (readFileSync(file, "utf8") !== approved[n]) problems.push(`${n} on disk differs from the approved content`);
  }
  return problems;
}

export function readMigrationsAt(sha: string, cwd: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of migrationNamesAt(sha, cwd)) {
    result[name] = git(["show", `${sha}:${MIGRATIONS_PATH}/${name}`], cwd);
  }
  return result;
}

function readFileAt(sha: string, file: string, cwd: string): string | null {
  const r = spawnSync("git", ["show", `${sha}:${file}`], { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout : null;
}

// ---------------------------------------------------------------------------
// External services
// ---------------------------------------------------------------------------

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set.`);
  return value;
}

function githubApi(token: string, repo: string): RunsApi {
  const base = process.env.GITHUB_API_URL ?? "https://api.github.com";
  const get = async (suffix: string): Promise<unknown> => {
    const res = await fetch(`${base}/repos/${repo}/${suffix}`, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!res.ok) throw new Error(`GitHub API ${suffix.split("?")[0]} answered ${res.status}.`);
    return res.json();
  };
  return {
    async listRuns(sha) {
      const query = new URLSearchParams({ event: "push", branch: "main", head_sha: sha, per_page: "100" });
      const body = (await get(`actions/workflows/${CI_WORKFLOW}/runs?${query}`)) as { workflow_runs?: WorkflowRun[] };
      return body.workflow_runs ?? [];
    },
    getRun: async (id) => (await get(`actions/runs/${id}`)) as WorkflowRun,
    getAttempt: async (id, attempt) => (await get(`actions/runs/${id}/attempts/${attempt}`)) as WorkflowRun,
  };
}

type VercelConfig = { token: string; orgId: string; projectId: string | null };

function vercelConfig(needProject: boolean): VercelConfig {
  return {
    token: requireEnv("VERCEL_TOKEN"),
    orgId: requireEnv("VERCEL_ORG_ID"),
    projectId: needProject ? requireEnv("VERCEL_PROJECT_ID") : (process.env.VERCEL_PROJECT_ID ?? null),
  };
}

/** A Vercel API GET, scoped to the team when the org id is one. */
async function vercelGet(pathname: string, cfg: VercelConfig): Promise<unknown> {
  const res = await fetch(`https://api.vercel.com${pathname}${teamQuery(cfg.orgId)}`, {
    headers: { Authorization: `Bearer ${cfg.token}` },
  });
  if (!res.ok) throw new Error(`Vercel API answered ${res.status} for ${pathname.split("?")[0]}.`);
  return res.json();
}

/**
 * The post-run ledger must equal exactly the migrations guard 4 approved: every
 * file the ref carries, and nothing else. A missing name means a migration did
 * not apply or deleted a ledger row. An extra name means the runner applied a
 * file guard 4 never inspected (generated after the guard read the tree).
 */
export function ledgerMismatch(expected: string[] | undefined, after: string[] | undefined): string[] {
  if (expected === undefined || after === undefined) return ["the applied set was not read"];
  const applied = new Set(after);
  const approved = new Set(expected);
  return [
    ...expected.filter((n) => !applied.has(n)).map((n) => `${n} not applied`),
    ...after.filter((n) => !approved.has(n)).map((n) => `${n} applied but never approved by guard 4`),
  ];
}


/** A Vercel API GET that answers null for 404. */
async function vercelGetOrNull(pathname: string, cfg: VercelConfig): Promise<unknown | null> {
  const res = await fetch(`https://api.vercel.com${pathname}${teamQuery(cfg.orgId)}`, {
    headers: { Authorization: `Bearer ${cfg.token}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Vercel API answered ${res.status} for ${pathname.split("?")[0]}.`);
  return res.json();
}

/** A deployment by id or hostname, or null when Vercel has none (404). */
async function getDeployment(idOrHost: string, cfg: VercelConfig): Promise<Deployment | null> {
  const res = await fetch(`https://api.vercel.com/v13/deployments/${encodeURIComponent(idOrHost)}${teamQuery(cfg.orgId)}`, {
    headers: { Authorization: `Bearer ${cfg.token}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Vercel API answered ${res.status} for deployment ${idOrHost}.`);
  return parseDeployment(await res.json());
}

function psqlRunner(url: string): (sql: string) => string {
  return (sql) => {
    // Not execFileSync: its error message would repeat the connection string.
    const r = spawnSync(process.env.PSQL_BIN ?? "psql", [url, "-X", "-A", "-t", "-q", "-v", "ON_ERROR_STOP=1", "-c", sql], {
      encoding: "utf8",
      env: { ...process.env, PGCONNECT_TIMEOUT: "20" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (r.error || r.status !== 0) {
      const detail = (r.stderr ?? "").replaceAll(url, "[database url]").trim().split("\n")[0] ?? "";
      throw new Error(`psql failed (${r.error ? r.error.message : `exit ${r.status}`}): ${detail}`);
    }
    return r.stdout;
  };
}

function vercelCli(args: string[], cwd: string): string {
  const r = spawnSync(process.env.VERCEL_BIN ?? "vercel", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`vercel ${args[0]} failed with exit code ${r.status}.`);
  return r.stdout;
}

// ---------------------------------------------------------------------------
// State and summary
// ---------------------------------------------------------------------------

export type State = {
  targetEnv?: string;
  refInput?: string;
  allowUnmerged?: boolean;
  sha?: string;
  domain?: string;
  guards?: Record<string, string>;
  servingBefore?: { id: string | null; gitSha: string | null };
  migrationsBefore?: string[];
  pending?: string[];
  refMigrationNames?: string[];
  migrationsAfter?: string[];
  aliasNow?: string | null;
  stagedId?: string;
  stagedUrl?: string;
  stagedAnonymous?: string;
  promoted?: boolean;
  checks?: CheckResult[];
  failure?: string;
};

function statePath(): string {
  return process.env.DEPLOY_STATE ?? path.join(process.env.RUNNER_TEMP ?? tmpdir(), "deploy-state.json");
}

export function loadState(): State {
  const file = statePath();
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as State) : {};
}

export function saveState(patch: Partial<State>): State {
  const next = { ...loadState(), ...patch };
  writeFileSync(statePath(), JSON.stringify(next, null, 2));
  return next;
}

function recordGuard(name: string, result: string): void {
  saveState({ guards: { ...loadState().guards, [name]: result } });
}

function summary(markdown: string): void {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
  else console.log(markdown);
}

function setOutput(name: string, value: string): void {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

/** The hostname that serves the site. Only `production` may fall back to the default. */
export function domainFor(targetEnv: string, configured: string | undefined): string {
  const given = (configured ?? "").trim();
  if (!given && targetEnv !== "production") {
    throw new Error(`Set the PRODUCTION_DOMAIN variable on the ${targetEnv} environment. Only production defaults to ${DEFAULT_DOMAIN}.`);
  }
  const value = given || DEFAULT_DOMAIN;
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(value)) throw new Error("PRODUCTION_DOMAIN is not a hostname.");
  return value;
}

/** Whether the final report may read the production alias: only once guard 4 recorded a baseline. */
export function shouldReadAlias(state: State, jobStatus: string): boolean {
  return jobStatus !== "success" && state.servingBefore !== undefined && !state.promoted;
}

function domain(): string {
  const value = domainFor(process.env.TARGET_ENV ?? "production", process.env.PRODUCTION_DOMAIN);
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(value)) throw new Error("PRODUCTION_DOMAIN is not a hostname.");
  return value;
}

const code = (s: string) => `\`${s}\``;

export function renderReport(state: State, jobStatus: string, repo: string, aliasNow: string | null | undefined): string {
  const lines: string[] = [];
  const guards = Object.entries(state.guards ?? {}).map(([k, v]) => `${k}: ${v}`);
  lines.push(`## Deploy ${jobStatus === "success" ? "succeeded" : "did not complete"}`, "");
  lines.push("| Item | Value |", "| --- | --- |");
  lines.push(`| Environment | ${state.targetEnv ?? "unknown"} |`);
  lines.push(`| Ref input | ${state.refInput ? code(state.refInput) : "(empty: workflow commit)"} |`);
  lines.push(`| Resolved SHA | ${state.sha ? code(state.sha) : "not resolved"} |`);
  lines.push(`| allow_unmerged | ${state.allowUnmerged ? "**true**" : "false"} |`);
  lines.push(`| Guards | ${guards.join("; ") || "none ran"} |`);
  lines.push(`| Serving before | ${state.servingBefore?.id ? code(state.servingBefore.id) : "none"} |`);
  lines.push(`| Staged deployment | ${state.stagedId ? `${code(state.stagedId)} (${state.stagedUrl ?? ""})` : "not created"} |`);
  lines.push(`| Anonymous staged request | ${state.stagedAnonymous ?? "not checked"} |`);
  lines.push(`| Promoted | ${state.promoted ? "yes" : "no"} |`);
  lines.push("");
  lines.push("### Migrations");
  const before = state.migrationsBefore;
  const after = state.migrationsAfter;
  lines.push(`- Applied before: ${before ? list(before.map(code)) || "none" : "not read"}`);
  lines.push(`- Applied after: ${after ? list(after.map(code)) || "none" : "not read"}`);
  if (before && after) {
    const committed = after.filter((n) => !before.includes(n));
    lines.push(`- Committed by this run: ${committed.length ? list(committed.map(code)) : "none"}`);
  }
  if (state.checks?.length) {
    lines.push("", "### Verification");
    for (const c of state.checks) lines.push(`- ${c.ok ? "✅" : "❌"} ${c.name}: ${c.detail}`);
  }
  if (state.failure) lines.push("", `### Failure`, "", state.failure);
  if (jobStatus !== "success") {
    if (!state.promoted && state.servingBefore) {
      const unchanged = aliasNow === state.servingBefore.id;
      lines.push(
        "",
        unchanged
          ? `Production domain is unchanged: it still serves ${code(aliasNow ?? "")}.`
          : `**Check production now.** The domain served ${code(state.servingBefore.id ?? "nothing")} before this run and now resolves to ${code(aliasNow ?? "unknown")}.`,
      );
    }
    lines.push(
      "",
      `Recovery steps: https://github.com/${repo}/blob/main/README.md#recover-from-a-failed-deploy`,
      "Rollback steps: " + `https://github.com/${repo}/blob/main/README.md#roll-back-production`,
    );
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

type Command = () => Promise<void>;

const cwd = () => process.cwd();

const commands: Record<string, Command> = {
  async resolve() {
    const targetEnv = requireEnv("TARGET_ENV");
    const allowUnmerged = process.env.ALLOW_UNMERGED === "true";
    if (targetEnv === "production" && process.env.GITHUB_REF !== "refs/heads/main") {
      throw new Error("A production deploy can only be dispatched from main.");
    }
    const sha = resolveSha(process.env.REF_INPUT ?? "", requireEnv("GITHUB_SHA"), cwd());
    saveState({ targetEnv, refInput: validateRefInput(process.env.REF_INPUT ?? ""), allowUnmerged, sha, domain: domain() });
    setOutput("sha", sha);
    console.log(`Resolved ${sha}`);
    if (allowUnmerged) {
      summary(
        [
          "> [!WARNING]",
          "> **Unmerged deploy override.** `allow_unmerged` is true, so the on-main and CI-green guards were skipped.",
          "> This run builds and migrates the production database from a commit that was not checked on `main`.",
          "",
        ].join("\n"),
      );
    }
  },

  async "guard-main"() {
    const state = loadState();
    const sha = state.sha ?? "";
    if (state.allowUnmerged) return recordGuard("1 on main", "skipped (override)");
    if (!isOnMain(sha, cwd())) throw new Error(`${sha} is not reachable from origin/main. Merge it first, or use allow_unmerged.`);
    recordGuard("1 on main", "pass");
  },

  async "guard-ci"() {
    const state = loadState();
    if (state.allowUnmerged) return recordGuard("2 CI green", "skipped (override)");
    const verdict = await checkCi(githubApi(requireEnv("GH_TOKEN"), requireEnv("GITHUB_REPOSITORY")), state.sha ?? "");
    if (!verdict.ok) throw new Error(verdict.message);
    recordGuard("2 CI green", "pass");
    console.log(verdict.message);
  },

  async "guard-rebuild"() {
    const sha = loadState().sha ?? "";
    const packageJson = readFileAt(sha, "package.json", cwd());
    const verdict = evaluateRebuild(packageJson);
    if (!verdict.ok) throw new Error(verdict.message);
    const rootEntries = git(["ls-tree", "-z", "--name-only", sha], cwd()).split("\0").filter(Boolean);
    const config = evaluateRefBuildConfig(packageJson, readFileAt(sha, "vercel.json", cwd()), rootEntries);
    if (!config.ok) throw new Error(config.message);
    recordGuard("3 rebuildable", "pass");
  },

  async "guard-schema"() {
    const state = loadState();
    const sha = state.sha ?? "";
    const dir = cwd();
    const cfg = vercelConfig(false);
    const applied = readAppliedMigrations(psqlRunner(requireEnv("DATABASE_URL_UNPOOLED")));
    const serving = await getDeployment(state.domain ?? domain(), cfg);
    saveState({ migrationsBefore: applied, servingBefore: { id: serving?.id ?? null, gitSha: serving?.gitSha ?? null } });
    // The domain must belong to the project this run will deploy to and promote in.
    const projectId = requireEnv("VERCEL_PROJECT_ID");
    if (serving && serving.projectId !== projectId) {
      throw new Error(`${state.domain} is served by project ${serving.projectId ?? "unknown"}, not the configured project. Check PRODUCTION_DOMAIN and VERCEL_PROJECT_ID.`);
    }
    // Positive binding, even when nothing serves the domain yet: a mistyped
    // domain must not get as far as a build, a migration and a promote.
    const host = state.domain ?? domain();
    const assigned = await vercelGetOrNull(`/v9/projects/${encodeURIComponent(projectId)}/domains/${encodeURIComponent(host)}`, cfg);
    const binding = evaluateProjectDomain(assigned, host, projectId);
    if (!binding.ok) throw new Error(binding.message);
    // Protection must suit the workflow before anything is staged, so a
    // staged build never sits public while a later check fails.
    const project = await vercelGet(`/v9/projects/${encodeURIComponent(projectId)}`, cfg);
    if (!parseProtection(project)) {
      throw new Error(
        "Deployment Protection must be Standard Protection: on for generated deployment URLs, off for the production domain. Change it on the Vercel project before deploying.",
      );
    }
    // Build before migrate holds only if the build itself does not migrate.
    // Guard 3 fixed the ref's side; this fixes the project's side, and keeps
    // production dispatch closed until cutover changes the build command.
    const build = evaluateProjectBuildSettings(project);
    if (!build.ok) throw new Error(build.message);

    let servingMigrations: string[] | null = null;
    if (serving?.gitSha && SHA_RE.test(serving.gitSha)) {
      try {
        ensureCommit(serving.gitSha, dir);
        servingMigrations = migrationNamesAt(serving.gitSha, dir);
      } catch (error) {
        console.log(`Could not read migrations at the serving commit: ${(error as Error).message}`);
      }
    }
    const refMigrations = readMigrationsAt(sha, dir);
    const verdict = evaluateSchema({ applied, refMigrations, serving: servingMigrations });
    saveState({ pending: verdict.pending, refMigrationNames: migrationFiles(Object.keys(refMigrations)) });
    if (!verdict.ok) throw new Error(verdict.message);
    recordGuard("4 schema", "pass");
    console.log(verdict.message);
  },

  /** Remote build without moving the production domain. Nothing touches the database. */
  async deploy() {
    const state = loadState();
    const sha = state.sha ?? "";
    const cfg = vercelConfig(true);
    const out = vercelCli(["deploy", "--prod", "--skip-domain", "--yes", "--meta", `gitSha=${sha}`], cwd());
    const url = out.trim().split("\n").pop()?.trim() ?? "";
    if (!/^https:\/\/[^\s/]+\/?$/.test(url)) throw new Error("vercel deploy did not print a deployment URL.");
    const host = new URL(url).hostname;
    let deployment: Deployment | null = null;
    for (let attempt = 0; attempt < 30; attempt++) {
      deployment = await getDeployment(host, cfg);
      if (deployment && ["READY", "ERROR", "CANCELED"].includes(deployment.readyState)) break;
      await sleep(10_000);
    }
    if (!deployment) throw new Error("Vercel has no record of the new deployment.");
    saveState({ stagedId: deployment.id, stagedUrl: host });
    if (deployment.readyState !== "READY") throw new Error(`Deployment ${deployment.id} ended ${deployment.readyState}.`);
    if (deployment.gitSha !== sha) throw new Error(`Deployment ${deployment.id} records gitSha ${deployment.gitSha ?? "none"}, expected ${sha}.`);
    const staged = evaluateStaged(deployment, requireEnv("VERCEL_PROJECT_ID"));
    if (!staged.ok) throw new Error(staged.message);
    console.log(`Staged ${deployment.id} at ${host}`);
  },

  /**
   * Deployment Protection must be on and must refuse anonymous requests before
   * any migration runs. An app answering 401 or 403 itself does not count, so
   * the project setting is read and two paths are probed.
   */
  async "check-staged"() {
    const host = loadState().stagedUrl;
    if (!host) throw new Error("No staged deployment URL recorded.");
    const cfg = vercelConfig(true);
    const project = await vercelGet(`/v9/projects/${encodeURIComponent(cfg.projectId ?? "")}`, cfg);
    if (!parseProtection(project)) {
      saveState({ stagedAnonymous: "Deployment Protection is not Standard Protection" });
      throw new Error("Deployment Protection changed during the run and is no longer Standard Protection. Not migrating.");
    }
    const outcomes: string[] = [];
    let allRefused = true;
    for (const probe of ["/", "/api/listings?countOnly=1"]) {
      const res = await fetch(`https://${host}${probe}`, { redirect: "manual", headers: { "Cache-Control": "no-store" } });
      const refused = isStagedRefused(res.status, res.headers.get("location"));
      allRefused &&= refused;
      outcomes.push(`${probe} ${refused ? "refused" : "NOT refused"} (${res.status})`);
    }
    saveState({ stagedAnonymous: outcomes.join("; ") });
    if (!allRefused) throw new Error(`The staged URL answered an anonymous request: ${outcomes.join("; ")}.`);
  },

  /**
   * Just before migrating: the files the runner will read from the checked-out
   * ref, after npm ci, must be exactly the names and bytes guard 4 approved.
   */
  async "check-migration-files"() {
    const state = loadState();
    const approved = readMigrationsAt(state.sha ?? "", cwd());
    const problems = diskMigrationMismatch(requireEnv("APP_DIR"), approved);
    if (problems.length) throw new Error(`Not migrating: the checked-out migrations differ from what guard 4 approved: ${list(problems)}.`);
    console.log(`Checked ${Object.keys(approved).length} migration files against the approved set.`);
  },

  /** Records the applied migrations after the run, whether it succeeded or not. */
  async "migrations-after"() {
    saveState({ migrationsAfter: readAppliedMigrations(psqlRunner(requireEnv("DATABASE_URL_UNPOOLED"))) });
  },

  async promote() {
    const state = loadState();
    const id = state.stagedId;
    if (!id) throw new Error("No staged deployment to promote.");
    // A migrate script that exits 0 without applying everything must not be promoted.
    const mismatch = ledgerMismatch(state.refMigrationNames, state.migrationsAfter);
    if (mismatch.length) {
      throw new Error(`Not promoting: the migration ledger does not match what guard 4 approved: ${list(mismatch)}.`);
    }
    vercelConfig(true);
    vercelCli(["promote", id, "--yes"], cwd());
    saveState({ promoted: true });
  },

  async verify() {
    const state = loadState();
    const cfg = vercelConfig(false);
    const host = state.domain ?? domain();
    let aliasId: string | null = null;
    let aliasGitSha: string | null = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      const aliased = await getDeployment(host, cfg);
      aliasId = aliased?.id ?? null;
      aliasGitSha = aliased?.gitSha ?? null;
      if (aliasId === state.stagedId) break;
      await sleep(10_000);
    }
    // Smoke only once the alias is the promoted deployment at the right commit,
    // and never follow a redirect to some other endpoint.
    let count: number | null = null;
    const identified = aliasId === state.stagedId && aliasGitSha === state.sha;
    for (let attempt = 0; identified && attempt < 6 && count === null; attempt++) {
      try {
        const res = await fetch(`https://${host}/api/listings?countOnly=1`, { redirect: "manual", headers: { "Cache-Control": "no-store" } });
        if (res.status === 200) count = parseListingsCount(await res.text());
      } catch {
        // retry
      }
      if (count === null) await sleep(10_000);
    }
    const checks = evaluateProduction({
      aliasId,
      aliasGitSha,
      promotedId: state.stagedId ?? "",
      expectedSha: state.sha ?? "",
      count,
    });
    saveState({ checks });
    const failed = checks.filter((c) => !c.ok);
    if (failed.length) throw new Error(`Verification failed: ${failed.map((c) => c.name).join("; ")}.`);
  },

  /**
   * After a failure, reads where the production alias points now. Runs in its
   * own step that only receives credentials once guard 4 has run, and makes no
   * call unless guard 4 recorded a baseline. Never fails the job.
   */
  async "alias-now"() {
    const state = loadState();
    if (!shouldReadAlias(state, process.env.JOB_STATUS ?? "unknown")) return;
    try {
      saveState({ aliasNow: (await getDeployment(state.domain ?? domain(), vercelConfig(false)))?.id ?? null });
    } catch {
      // The report says the alias could not be read.
    }
  },

  /** Final job summary. Holds no credentials and makes no network call. Never fails the job. */
  async report() {
    const state = loadState();
    summary(renderReport(state, process.env.JOB_STATUS ?? "unknown", process.env.GITHUB_REPOSITORY ?? "", state.aliasNow));
  },
};

async function main(): Promise<void> {
  const name = process.argv[2] ?? "";
  const command = commands[name];
  if (!command) {
    console.error(`Unknown command "${name}". Known: ${Object.keys(commands).join(", ")}.`);
    process.exit(2);
  }
  try {
    await command();
  } catch (error) {
    const message = (error as Error).message;
    console.log(`::error title=deploy ${name}::${message.replaceAll("\n", " ")}`);
    if (name !== "report" && name !== "alias-now") saveState({ failure: `${name}: ${message}` });
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
