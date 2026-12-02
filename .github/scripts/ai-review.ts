// Helper for .github/workflows/ai-review.yml.
//
// It keeps the review advisory and cheap: it decides whether a pull request head
// is reviewed, records the attempt in a sticky comment BEFORE any model call,
// runs the pinned OpenCodeReview (OCR) binary, and writes the result back.
//
// Runs on Node 24 with native type stripping, so keep the syntax erasable (no
// enums, namespaces or constructor parameter properties) and use only node:
// built-ins. It runs from the BASE commit checkout. It never executes PR code.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// ---------------------------------------------------------------------------
// Types

export interface PullInfo {
  state: string;
  draft: boolean;
  headSha: string;
  headRepo: string | null;
  baseRepo: string;
  author: string;
}

export interface Comment {
  id: number;
  body: string;
  author: string;
}

export interface Github {
  getPull(number: number): Promise<PullInfo>;
  listComments(number: number): Promise<Comment[]>;
  createComment(number: number, body: string): Promise<Comment>;
  updateComment(id: number, body: string): Promise<void>;
}

interface Item {
  path?: string;
  classification?: string;
  reason?: string;
}

export interface Finding {
  path?: string;
  content?: string;
  suggestion_code?: string;
  start_line?: number;
  end_line?: number;
}

export interface OcrJson {
  status?: string;
  message?: string;
  llm?: { provider?: string; model?: string };
  summary?: { files_reviewed?: number; comments?: number; budget_exceeded?: boolean };
  comments?: Finding[] | null;
  warnings?: { type?: string; message?: string; file?: string }[];
  manifest?: {
    terminal_state?: string;
    coverage?: { selected?: Item[]; completed?: Item[]; reused?: Item[]; failed?: Item[] };
  };
  retry_report?: {
    total_requests?: number;
    total_retries?: number;
    requests?: { attempts?: { error_class?: string; status_code?: number }[] }[];
  };
  session_id?: string;
}

export type FailureKind = "rate_limited" | "budget" | "timeout" | "network" | "provider" | "no-output" | "unknown";
export type ReviewState = "complete" | "partial" | "skipped" | "unavailable";

export interface Analysis {
  state: ReviewState;
  kind?: FailureKind;
  model: string;
  selected: number;
  completed: number;
  failedFiles: string[];
  findings: Finding[];
  sessionId?: string;
}

export interface RequestCount {
  logical: number;
  retries: number;
  http: number;
  // false when OCR left neither a session log nor a retry report, so the numbers are a floor, not a measurement
  known: boolean;
}

export interface OcrRun {
  exitCode: number;
  json: unknown;
  sessionJsonl: string | null;
}

export interface OcrRunner {
  preview(): Promise<unknown>;
  run(model: string, attempt: number): Promise<OcrRun>;
}

export interface Attempt {
  model: string;
  analysis: Analysis;
  requests: RequestCount;
}

// ---------------------------------------------------------------------------
// Limits. They reduce use of the free OpenRouter quota (50 requests a day) but do not
// bound it exactly: OCR has no total-request cap. Tune here.

export const MAX_FILES = 6;
export const MAX_ATTEMPTS = 2;
export const LEDGER_CAP = 200;
export const COMMENT_CAP = 60_000;
const MAX_FINDINGS_SHOWN = 20;
const MAX_FINDING_CHARS = 1_200;

export const MARKER = "<!-- ai-review:sticky -->";
const LEDGER_RE = /<!-- ai-review:ledger((?: [0-9a-f]{40})*) -->/;
const SHA_RE = /^[0-9a-f]{40}$/;
const BOT = "github-actions[bot]";

// ---------------------------------------------------------------------------
// Models: free only. A paid model id is ignored so no credits are ever spent.

export function parseModels(raw: string | undefined): { models: string[]; rejected: string[] } {
  const models: string[] = [];
  const rejected: string[] = [];
  for (const part of (raw ?? "").split(/[,\n]/)) {
    const id = part.trim();
    if (!id) continue;
    const valid = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(:[A-Za-z0-9._-]+)?$/.test(id);
    const free = id.endsWith(":free") || id === "openrouter/free";
    if (!valid || !free) rejected.push(id);
    else if (!models.includes(id)) models.push(id);
  }
  return { models: models.slice(0, MAX_ATTEMPTS), rejected };
}

// ---------------------------------------------------------------------------
// Ledger: head SHAs that already had a model attempt, hidden in the sticky comment.

export function parseLedger(body: string): string[] {
  const match = LEDGER_RE.exec(body);
  if (!match) return [];
  return (match[1] ?? "").split(" ").filter((s) => SHA_RE.test(s));
}

export function appendLedger(ledger: string[], sha: string): string[] {
  if (!SHA_RE.test(sha)) throw new Error("not a full commit SHA");
  const next = ledger.includes(sha) ? ledger : [...ledger, sha];
  return next.slice(-LEDGER_CAP);
}

export function isSticky(comment: Comment): boolean {
  return comment.author === BOT && comment.body.startsWith(MARKER);
}

export function stickyState(comments: Comment[]): { comment: Comment | null; ledger: string[] } {
  const all = comments.filter(isSticky);
  const ledger: string[] = [];
  for (const c of all) for (const sha of parseLedger(c.body)) if (!ledger.includes(sha)) ledger.push(sha);
  return { comment: all[0] ?? null, ledger };
}

// ---------------------------------------------------------------------------
// Gate: should this event cause a model call?

export interface GateInput {
  eventSha: string;
  pull: PullInfo;
  repo: string;
  ledger: string[];
}

const STALE_REASON = "event head is not the current head (stale run)";

export function decide(input: GateInput): { review: boolean; reason: string } {
  const { eventSha, pull, repo, ledger } = input;
  if (pull.state !== "open") return { review: false, reason: "pull request is not open" };
  if (pull.headRepo !== repo || pull.baseRepo !== repo) return { review: false, reason: "pull request is from a fork" };
  if (pull.draft) return { review: false, reason: "pull request is a draft" };
  if (pull.author === "dependabot[bot]") return { review: false, reason: "Dependabot pull request" };
  if (pull.headSha !== eventSha) return { review: false, reason: STALE_REASON };
  if (ledger.includes(eventSha)) return { review: false, reason: "this head commit already had a review attempt" };
  return { review: true, reason: "ok" };
}

// ---------------------------------------------------------------------------
// OCR output

export function planFromPreview(
  preview: unknown,
  maxFiles: number,
): { action: "review" | "none" | "too-large"; files: number } {
  const files = (preview as { files?: { will_review?: boolean }[] } | null)?.files;
  const count = Array.isArray(files) ? files.filter((f) => f?.will_review === true).length : 0;
  if (count === 0) return { action: "none", files: 0 };
  if (count > maxFiles) return { action: "too-large", files: count };
  return { action: "review", files: count };
}

function terminalState(json: OcrJson): string | undefined {
  const fromManifest = json.manifest?.terminal_state;
  if (fromManifest) return fromManifest;
  switch (json.status) {
    case "success":
      return "complete";
    case "completed_with_warnings":
    case "completed_with_errors":
      return "partial";
    default:
      return json.status;
  }
}

function classifyFailure(json: OcrJson): FailureKind {
  const attempts = (json.retry_report?.requests ?? []).flatMap((r) => r.attempts ?? []);
  if (attempts.some((a) => a.error_class === "rate_limited" || a.status_code === 429)) return "rate_limited";
  const failed = json.manifest?.coverage?.failed ?? [];
  if (failed.some((f) => f.classification === "budget")) return "budget";
  if (failed.some((f) => f.classification === "timeout") || attempts.some((a) => a.error_class === "timeout")) {
    return "timeout";
  }
  if (attempts.some((a) => a.error_class === "network")) return "network";
  if (failed.length > 0) return "provider";
  return "unknown";
}

export function analyseOcr(raw: unknown, exitCode: number, model: string): Analysis {
  const empty: Analysis = { state: "unavailable", kind: "no-output", model, selected: 0, completed: 0, failedFiles: [], findings: [] };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return empty;
  const json = raw as OcrJson;
  const coverage = json.manifest?.coverage;
  const selected = coverage?.selected?.length ?? json.summary?.files_reviewed ?? 0;
  const completed = (coverage?.completed?.length ?? 0) + (coverage?.reused?.length ?? 0);
  const failedFiles = (coverage?.failed ?? []).map((f) => f.path ?? "(unknown)");
  const findings = Array.isArray(json.comments) ? json.comments : [];
  const base = {
    model: json.llm?.model ?? model,
    selected,
    completed,
    failedFiles,
    findings,
    sessionId: json.session_id,
  };
  const term = terminalState(json);
  if (term === "skipped") return { ...base, state: "skipped" };
  const usable = completed > 0 || findings.length > 0;
  if (term === "failed" || (!usable && exitCode !== 0)) {
    return { ...base, state: "unavailable", kind: classifyFailure(json) };
  }
  if (term === "partial" || failedFiles.length > 0 || (exitCode !== 0 && usable)) {
    return usable ? { ...base, state: "partial" } : { ...base, state: "unavailable", kind: classifyFailure(json) };
  }
  if (term === "complete" || (exitCode === 0 && Array.isArray(json.comments))) return { ...base, state: "complete" };
  return { ...base, state: "unavailable", kind: "unknown" };
}

// A second model only helps when the first failed for a model-specific reason.
// A rate limit is account-wide, and a no-file result is not a failure.
export function shouldFallback(a: Analysis): boolean {
  return a.state === "unavailable" && a.kind !== "rate_limited";
}

// Counts come from the session log (one "llm_request" event per logical request, and a
// closing "session_end" event that carries the retry report) and from the result JSON.
// A log without its closing event, and no JSON, means OCR was cut off: the numbers are a
// lower bound, so `known` is false and the summary says "or more".
export function countRequests(sessionJsonl: string | null, json: unknown): RequestCount {
  let logical = 0;
  let sessionRetries = 0;
  let ended = false;
  if (sessionJsonl) {
    for (const line of sessionJsonl.split("\n")) {
      if (!line.startsWith("{")) continue;
      let event: { type?: string; llm_retry_report?: { total_requests?: number; total_retries?: number } };
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.type === "llm_request") logical += 1;
      if (event.type === "session_end") {
        ended = true;
        logical = Math.max(logical, event.llm_retry_report?.total_requests ?? 0);
        sessionRetries += event.llm_retry_report?.total_retries ?? 0;
      }
    }
  }
  const report = (json as OcrJson | null)?.retry_report;
  logical = Math.max(logical, report?.total_requests ?? 0);
  const retries = Math.max(sessionRetries, report?.total_retries ?? 0);
  return { logical, retries, http: logical + retries, known: ended || report !== undefined };
}

// ---------------------------------------------------------------------------
// Rendering. Model output is untrusted: it must not forge the ledger marker,
// notify people, or load remote images.

export function sanitise(text: string, limit: number): string {
  const clipped = text.length > limit ? `${text.slice(0, limit)}…` : text;
  return clipped
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/@/g, "@​")
    .replace(/!\[/g, "!\\[")
    .replace(/\r/g, "");
}

function fenced(text: string, limit: number): string {
  const body = (text.length > limit ? `${text.slice(0, limit)}…` : text).replace(/`{3,}/g, "``").replace(/<!--/g, "<​!--");
  return `\`\`\`\n${body}\n\`\`\``;
}

const KIND_TEXT: Record<FailureKind, string> = {
  rate_limited: "the free OpenRouter quota or rate limit was reached",
  budget: "the review ran past its token budget before finishing",
  timeout: "the model timed out",
  network: "OpenRouter could not be reached",
  provider: "the model or provider returned errors",
  "no-output": "OpenCodeReview produced no usable output",
  unknown: "the review did not finish",
};

export type Phase =
  | { kind: "in-progress" }
  | { kind: "result"; attempts: Attempt[]; note?: string }
  | { kind: "no-files" }
  | { kind: "too-large"; files: number; max: number }
  | { kind: "superseded" }
  | { kind: "error"; message: string };

export function renderComment(args: { ledger: string[]; headSha: string; phase: Phase }): string {
  const { ledger, headSha, phase } = args;
  const head = `\`${headSha.slice(0, 7)}\` (\`${headSha}\`)`;
  const lines: string[] = [MARKER, `<!-- ai-review:ledger${ledger.map((s) => ` ${s}`).join("")} -->`, "## AI review (advisory)", ""];
  const footer =
    "<sub>Advisory only: this never blocks a merge. Output comes from a free OpenRouter model and can be wrong. " +
    "Each head commit gets one review attempt; push a new commit to review again.</sub>";

  if (phase.kind === "in-progress") {
    lines.push(`Review of ${head} started. This comment updates when it finishes.`);
  } else if (phase.kind === "no-files") {
    lines.push(`**Head:** ${head}`, "", "Review skipped: no changed files are eligible for review.");
  } else if (phase.kind === "too-large") {
    lines.push(
      `**Head:** ${head}`,
      "",
      `Review unavailable: ${phase.files} files would be reviewed, above the limit of ${phase.max} set to limit use of the free daily quota.`,
    );
  } else if (phase.kind === "superseded") {
    lines.push(
      `**Head:** ${head}`,
      "",
      "Review stopped: the pull request head changed (or the pull request closed) before the model was called, so no model call was made for this commit.",
    );
  } else if (phase.kind === "error") {
    lines.push(`**Head:** ${head}`, "", `Review unavailable: ${sanitise(phase.message, 300)}.`);
  } else {
    const last = phase.attempts[phase.attempts.length - 1];
    if (!last) {
      lines.push(`**Head:** ${head}`, "", "Review unavailable: no model was available.");
    } else {
      const a = last.analysis;
      const tried = phase.attempts.map((x) => `\`${sanitise(x.model, 80)}\``).join(", then ");
      if (a.state === "unavailable") {
        lines.push(
          `**Head:** ${head}`,
          `**Models tried:** ${tried}`,
          "",
          `Review unavailable: ${KIND_TEXT[a.kind ?? "unknown"]}.`,
        );
      } else if (a.state === "skipped") {
        lines.push(`**Head:** ${head}`, `**Model:** \`${sanitise(a.model, 80)}\``, "", "Review skipped: no supported files changed.");
      } else {
        const coverage =
          a.state === "complete"
            ? `complete (${a.completed} of ${a.selected} files)`
            : `partial (${a.completed} of ${a.selected} files; not reviewed: ${a.failedFiles.map((f) => `\`${sanitise(f, 120)}\``).join(", ") || "unknown"})`;
        lines.push(`**Head:** ${head}`, `**Model:** \`${sanitise(a.model, 80)}\``, `**Coverage:** ${coverage}`, "");
        if (a.findings.length === 0) {
          lines.push("No findings.");
        } else {
          lines.push(`**${a.findings.length} finding${a.findings.length === 1 ? "" : "s"}**`, "");
          for (const f of a.findings.slice(0, MAX_FINDINGS_SHOWN)) {
            const where = f.start_line && f.start_line > 0 ? `${f.path ?? "?"}:${f.start_line}${f.end_line && f.end_line > f.start_line ? `-${f.end_line}` : ""}` : (f.path ?? "?");
            lines.push(`- \`${sanitise(where, 200).replace(/`/g, "'")}\`: ${sanitise(f.content ?? "", MAX_FINDING_CHARS).replace(/\n/g, "\n  ")}`);
            if (f.suggestion_code) lines.push("", fenced(f.suggestion_code, 600).replace(/^/gm, "  "), "");
          }
          if (a.findings.length > MAX_FINDINGS_SHOWN) lines.push(`- …and ${a.findings.length - MAX_FINDINGS_SHOWN} more.`);
        }
      }
    }
  }
  if (phase.kind === "result" && phase.note) lines.push("", sanitise(phase.note, 300));
  lines.push("", footer);
  const text = lines.join("\n");
  return text.length > COMMENT_CAP ? `${text.slice(0, COMMENT_CAP - 200)}\n\n_Comment truncated._\n\n${footer}` : text;
}

export function renderSummary(args: {
  headSha: string;
  reason: string;
  ran: boolean;
  phase?: Phase;
  attempts: Attempt[];
  rejectedModels: string[];
  // set by the run step: false means the PR comment could not be updated
  published?: boolean;
  commentBody?: string;
}): string {
  const lines = ["## AI review", "", `- Head: \`${args.headSha}\``, `- OCR run started: ${args.ran ? "yes" : "no"} (${args.reason})`];
  if (args.published === false) {
    lines.push("- **The PR comment could not be updated and still says the review started.** The result is below.");
  }
  if (args.rejectedModels.length > 0) {
    lines.push(`- Ignored non-free model ids in OCR_MODELS: ${args.rejectedModels.map((m) => `\`${sanitise(m, 80)}\``).join(", ")}`);
  }
  if (args.attempts.length > 0) {
    lines.push("", "| Attempt | Model | State | Logical requests | Retries | HTTP requests |", "| --- | --- | --- | --- | --- | --- |");
    args.attempts.forEach((a, i) => {
      const n = (v: number) => (a.requests.known ? String(v) : `${v}+ (unknown)`);
      lines.push(`| ${i + 1} | \`${sanitise(a.model, 80)}\` | ${a.analysis.state}${a.analysis.kind ? ` (${a.analysis.kind})` : ""} | ${n(a.requests.logical)} | ${n(a.requests.retries)} | ${n(a.requests.http)} |`);
    });
    const total = args.attempts.reduce((sum, a) => sum + a.requests.http, 0);
    const unknown = args.attempts.some((a) => !a.requests.known);
    lines.push("", `Observed OpenRouter requests this run: **${total}${unknown ? " or more (the request count for at least one attempt is incomplete)" : ""}** (daily free quota: 50).`);
  } else if (args.ran) {
    lines.push("", "Observed OpenRouter requests this run: **0** (no model was called).");
  } else {
    lines.push("", "Observed OpenRouter requests this run: **0**.");
  }
  if (args.published === false && args.commentBody) {
    lines.push("", "<details><summary>Result that could not be posted</summary>", "", "```markdown", args.commentBody.replace(/`{3,}/g, "``"), "```", "", "</details>");
  }
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// Flow

export interface GateResult {
  review: boolean;
  reason: string;
}

async function upsert(gh: Github, pr: number, comments: Comment[], body: string): Promise<void> {
  const { comment } = stickyState(comments);
  if (comment) await gh.updateComment(comment.id, body);
  else await gh.createComment(pr, body);
}

// Records the attempt in the sticky comment before any model call. If the write
// fails, no model call is made.
export async function gate(deps: {
  gh: Github;
  repo: string;
  pr: number;
  eventSha: string;
  keyPresent: boolean;
  modelCount: number;
}): Promise<GateResult> {
  const { gh, repo, pr, eventSha } = deps;
  if (!SHA_RE.test(eventSha)) return { review: false, reason: "event head SHA is not a full commit SHA" };
  // Nothing can be reviewed without a key or a free model, so do not use up the head SHA.
  if (!deps.keyPresent) return { review: false, reason: "the OPENROUTER_API_KEY secret is not configured" };
  if (deps.modelCount === 0) return { review: false, reason: "OCR_MODELS holds no free model id" };
  const pull = await gh.getPull(pr);
  const early = decide({ eventSha, pull, repo, ledger: [] });
  if (!early.review) {
    // GitHub keeps one pending run per concurrency group, so re-running an old run can
    // replace the queued run for the current head. Say so when the current head is unreviewed.
    if (early.reason === STALE_REASON) {
      try {
        const seen = stickyState(await gh.listComments(pr)).ledger;
        if (!seen.includes(pull.headSha)) {
          return { review: false, reason: `${STALE_REASON}; the current head ${pull.headSha.slice(0, 7)} has no review attempt yet, so re-run the latest workflow run for it` };
        }
      } catch {
        // keep the plain reason
      }
    }
    return early;
  }
  const comments = await gh.listComments(pr);
  const { ledger } = stickyState(comments);
  const verdict = decide({ eventSha, pull, repo, ledger });
  if (!verdict.review) return verdict;
  try {
    const next = appendLedger(ledger, eventSha);
    await upsert(gh, pr, comments, renderComment({ ledger: next, headSha: eventSha, phase: { kind: "in-progress" } }));
  } catch (error) {
    return { review: false, reason: `could not record the attempt (${(error as Error).message}); no model call made` };
  }
  return verdict;
}

export interface RunResult {
  attempts: Attempt[];
  phase: Phase;
  // false when the PR comment could not be updated and still says "started"
  published: boolean;
  commentBody: string;
}

const PUBLISH_TRIES = 3;

export async function runReview(deps: {
  gh: Github;
  ocr: OcrRunner;
  pr: number;
  headSha: string;
  models: string[];
  maxFiles?: number;
  setupError?: string;
  sleep?: (ms: number) => Promise<void>;
}): Promise<RunResult> {
  const { gh, ocr, pr, headSha, models } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const attempts: Attempt[] = [];
  let phase: Phase;

  // The gate ran before the install, fetch and preview, so confirm the head is still the
  // current one right before each model call, including the fallback. Fail closed.
  async function headIsCurrent(): Promise<boolean | "unknown"> {
    try {
      const pull = await gh.getPull(pr);
      return pull.state === "open" && !pull.draft && pull.headSha === headSha;
    } catch {
      return "unknown";
    }
  }

  const maxFiles = deps.maxFiles ?? MAX_FILES;
  async function compute(): Promise<Phase> {
    if (deps.setupError) return { kind: "error", message: deps.setupError };
    const plan = planFromPreview(await ocr.preview(), maxFiles);
    if (plan.action === "none") return { kind: "no-files" };
    if (plan.action === "too-large") return { kind: "too-large", files: plan.files, max: maxFiles };
    if (models.length === 0) return { kind: "error", message: "no free model is configured in OCR_MODELS" };
    for (const model of models.slice(0, MAX_ATTEMPTS)) {
      const current = await headIsCurrent();
      if (attempts.length > 0 && current !== true) {
        // The first attempt already ran; keep its result and say why the fallback did not.
        return { kind: "result", attempts, note: "No fallback model was tried: after the first attempt the pull request closed, went back to draft or changed head, or its state could not be confirmed." };
      }
      if (current === "unknown") return { kind: "error", message: "the current pull request head could not be confirmed before the model call" };
      if (!current) return { kind: "superseded" };
      let run: OcrRun;
      try {
        run = await ocr.run(model, attempts.length + 1);
      } catch {
        run = { exitCode: 1, json: null, sessionJsonl: null };
      }
      const analysis = analyseOcr(run.json, run.exitCode, model);
      attempts.push({ model, analysis, requests: countRequests(run.sessionJsonl, run.json) });
      if (!shouldFallback(analysis)) break;
    }
    return { kind: "result", attempts };
  }

  try {
    phase = await compute();
  } catch (error) {
    phase = { kind: "error", message: `the review could not start (${(error as Error).message})` };
  }

  // Re-read the comments so the ledger written by the gate (and by any earlier
  // run) is preserved when the visible result is written. Retry a failed write; if it
  // still fails the head stays marked as attempted, so the caller prints the result
  // in the job summary instead.
  let commentBody = renderComment({ ledger: [headSha], headSha, phase });
  let published = false;
  for (let i = 1; i <= PUBLISH_TRIES && !published; i += 1) {
    try {
      const comments = await gh.listComments(pr);
      const { ledger } = stickyState(comments);
      commentBody = renderComment({ ledger: appendLedger(ledger, headSha), headSha, phase });
      await upsert(gh, pr, comments, commentBody);
      published = true;
    } catch {
      if (i < PUBLISH_TRIES) await sleep(1_000 * i);
    }
  }
  return { attempts, phase, published, commentBody };
}

// ---------------------------------------------------------------------------
// GitHub REST client

export function githubClient(token: string, repo: string, apiUrl = "https://api.github.com"): Github {
  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await fetch(`${apiUrl}/repos/${repo}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "ai-review-workflow",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`GitHub API ${method} ${path} returned ${response.status}`);
    return response.status === 204 ? null : response.json();
  }
  return {
    async getPull(number) {
      const p = (await call("GET", `/pulls/${number}`)) as {
        state: string;
        draft?: boolean;
        head: { sha: string; repo: { full_name: string } | null };
        base: { repo: { full_name: string } };
        user: { login: string } | null;
      };
      return {
        state: p.state,
        draft: p.draft === true,
        headSha: p.head.sha,
        headRepo: p.head.repo?.full_name ?? null,
        baseRepo: p.base.repo.full_name,
        author: p.user?.login ?? "",
      };
    },
    async listComments(number) {
      const out: Comment[] = [];
      for (let page = 1; page <= 50; page += 1) {
        const rows = (await call("GET", `/issues/${number}/comments?per_page=100&page=${page}`)) as {
          id: number;
          body?: string;
          user: { login: string } | null;
        }[];
        for (const r of rows) out.push({ id: r.id, body: r.body ?? "", author: r.user?.login ?? "" });
        if (rows.length < 100) break;
      }
      return out;
    },
    async createComment(number, body) {
      const r = (await call("POST", `/issues/${number}/comments`, { body })) as { id: number; body?: string; user: { login: string } | null };
      return { id: r.id, body: r.body ?? body, author: r.user?.login ?? "" };
    },
    async updateComment(id, body) {
      await call("PATCH", `/issues/comments/${id}`, { body });
    },
  };
}

// ---------------------------------------------------------------------------
// Real OCR runner. OCR gets a minimal environment: the OpenRouter key and
// nothing else from the job, so the GitHub token never reaches it.

// Each attempt has its own fresh OCR_HOME, so every session log under it belongs to
// that attempt. Reading them all keeps the request count even when OCR was killed
// before it wrote its JSON (which is where the session id would come from).
function readSessions(home: string): string | null {
  const root = join(home, "sessions");
  const parts: string[] = [];
  try {
    for (const dir of readdirSync(root)) {
      let files: string[] = [];
      try {
        files = readdirSync(join(root, dir));
      } catch {
        continue; // not a directory
      }
      for (const name of files) {
        const file = join(root, dir, name);
        try {
          if (name.endsWith(".jsonl") && statSync(file).isFile()) parts.push(readFileSync(file, "utf8"));
        } catch {
          // unreadable file
        }
      }
    }
  } catch {
    // no sessions directory
  }
  return parts.length > 0 ? parts.join("\n") : null;
}

export function ocrRunner(opts: { bin: string; repoDir: string; base: string; head: string; work: string; key: string }): OcrRunner {
  function env(home: string, withKey: boolean): NodeJS.ProcessEnv {
    return {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: home,
      TMPDIR: tmpdir(),
      OCR_HOME: home,
      OCR_LLM_TIMEOUT: "120",
      ...(withKey ? { OPENROUTER_API_KEY: opts.key } : {}),
    } as unknown as NodeJS.ProcessEnv; // Next's types make NODE_ENV mandatory; OCR does not need it
  }
  const range = ["--repo", opts.repoDir, "--from", opts.base, "--to", opts.head];
  return {
    async preview() {
      const home = join(opts.work, "ocr-home-preview");
      mkdirSync(home, { recursive: true });
      const r = spawnSync(opts.bin, ["review", ...range, "--preview", "--format", "json"], {
        env: env(home, false),
        encoding: "utf8",
        timeout: 120_000,
        maxBuffer: 50_000_000,
      });
      if (r.status !== 0) throw new Error(`preview exited with ${r.status ?? "a signal"}`);
      return JSON.parse(r.stdout);
    },
    async run(model, attempt) {
      const home = join(opts.work, `ocr-home-${attempt}`);
      mkdirSync(home, { recursive: true });
      // Only this attempt's sessions may be counted.
      rmSync(join(home, "sessions"), { recursive: true, force: true });
      const out = join(opts.work, `attempt-${attempt}.json`);
      const taskMinutes = attempt > 1 ? 4 : 8;
      const args = [
        "review", ...range,
        "--provider", "openrouter", "--model", model,
        "--effort", "low", "--concurrency", "2",
        // 50 is OCR's floor for tool rounds per file; the token budget is what actually bounds a looping model.
        // The fallback attempt gets half the token budget and half the time, so the two attempts are
        // budgeted at 1.5 budgets in total. OCR checks a budget between rounds and can run one final
        // round past it, so these are limits on use, not exact ceilings.
        "--max-tools", "50",
        "--max-tokens-budget", String(Math.floor(Number(process.env.OCR_TOKEN_BUDGET ?? "150000") / (attempt > 1 ? 2 : 1))),
        "--timeout", String(taskMinutes),
        "--format", "json", "--audience", "agent", "-o", out,
      ];
      // Worst case in the job: 2 min preview + 10 + 6 min for the two attempts + setup, which has to
      // stay under the workflow's timeout so a stuck run still publishes its "unavailable" note.
      const r = spawnSync(opts.bin, args, { env: env(home, true), encoding: "utf8", timeout: (taskMinutes + 2) * 60_000, maxBuffer: 50_000_000 });
      let json: unknown = null;
      try {
        json = JSON.parse(readFileSync(out, "utf8"));
      } catch {
        json = null;
      }
      return { exitCode: r.status ?? 1, json, sessionJsonl: readSessions(home) };
    },
  };
}

// ---------------------------------------------------------------------------
// CLI

function output(name: string, value: string): void {
  const file = process.env.GITHUB_OUTPUT;
  const oneLine = value.replace(/\s+/g, " ");
  if (file) appendFileSync(file, `${name}=${oneLine}\n`);
  else console.log(`${name}=${oneLine}`);
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

export async function main(argv: string[]): Promise<void> {
  const command = argv[2];
  const repo = required("GITHUB_REPOSITORY");
  const pr = Number(required("PR_NUMBER"));
  const eventSha = required("EVENT_HEAD_SHA");
  const gh = githubClient(required("GITHUB_TOKEN"), repo, process.env.GITHUB_API_URL || undefined);

  if (command === "gate") {
    let result: GateResult;
    try {
      const { models } = parseModels(process.env.OCR_MODELS);
      result = await gate({ gh, repo, pr, eventSha, keyPresent: process.env.KEY_PRESENT === "true", modelCount: models.length });
    } catch (error) {
      result = { review: false, reason: `gate failed (${(error as Error).message}); no model call made` };
    }
    output("review", String(result.review));
    output("reason", result.reason);
    console.log(`gate: review=${result.review} (${result.reason})`);
    if (!result.review && process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, renderSummary({ headSha: eventSha, reason: result.reason, ran: false, attempts: [], rejectedModels: [] }));
    }
    return;
  }

  if (command === "run") {
    const { models, rejected } = parseModels(process.env.OCR_MODELS);
    const work = join(required("RUNNER_TEMP"), "ai-review");
    mkdirSync(work, { recursive: true });
    const ocr = ocrRunner({
      bin: required("OCR_BIN"),
      repoDir: process.cwd(),
      base: required("BASE_SHA"),
      head: eventSha,
      work,
      key: process.env.OPENROUTER_API_KEY ?? "",
    });
    // The install and fetch steps are allowed to fail without failing the job;
    // check their results here so the comment says "unavailable" instead of "started".
    // Neither probe needs a credential, so they get a bare environment.
    const probeEnv = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: work } as unknown as NodeJS.ProcessEnv;
    const bin = required("OCR_BIN");
    const haveBinary = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 30_000, env: probeEnv }).status === 0;
    const haveHead = spawnSync("git", ["cat-file", "-e", `${eventSha}^{commit}`], { encoding: "utf8", env: probeEnv }).status === 0;
    const setupError = !haveBinary ? "the OpenCodeReview binary could not be installed" : !haveHead ? "the pull request head could not be fetched" : undefined;
    const result = await runReview({ gh, ocr, pr, headSha: eventSha, models, setupError });
    const summary = renderSummary({
      headSha: eventSha,
      reason: "gate passed",
      ran: result.attempts.length > 0,
      attempts: result.attempts,
      rejectedModels: rejected,
      published: result.published,
      commentBody: result.commentBody,
    });
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
    else writeFileSync(join(work, "summary.md"), summary);
    // The summary can hold model text, and the runner parses stdout for workflow commands,
    // so log only fixed text here.
    const total = result.attempts.reduce((n, a) => n + a.requests.http, 0);
    console.log(`ai-review: ${result.phase.kind}; ${result.attempts.length} attempt(s); ${total} request(s) observed; comment ${result.published ? "updated" : "NOT updated"}; details are in the job summary`);
    return;
  }

  throw new Error("usage: ai-review.ts <gate|run>");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv).catch((error: unknown) => {
    // Advisory workflow: report and finish green.
    console.log(`ai-review: ${(error as Error).message}`);
  });
}
