// Unit tests for .github/scripts/ai-review.ts: the ledger, skip rules, request
// budget and result handling behind .github/workflows/ai-review.yml (issue #13).
// GitHub and OpenCodeReview are faked; nothing here calls a model.
import { describe, expect, it } from "vitest";
import {
  COMMENT_CAP,
  MARKER,
  analyseOcr,
  appendLedger,
  countRequests,
  decide,
  gate,
  parseLedger,
  parseModels,
  planFromPreview,
  renderComment,
  renderSummary,
  runReview,
  sanitise,
  shouldFallback,
  stickyState,
  type Comment,
  type Github,
  type OcrRun,
  type OcrRunner,
  type PullInfo,
} from "../.github/scripts/ai-review";

const REPO = "example-org/example-repo";
const SHA1 = "1".repeat(40);
const SHA2 = "2".repeat(40);
const SHA3 = "3".repeat(40);
const BOT = "github-actions[bot]";

// ---- fakes ----------------------------------------------------------------

interface FakeGh extends Github {
  pull: PullInfo;
  comments: Comment[];
  log: string[];
  failWrites: boolean;
}

function fakeGh(overrides: Partial<PullInfo> = {}): FakeGh {
  let nextId = 100;
  const gh: FakeGh = {
    pull: { state: "open", draft: false, headSha: SHA1, headRepo: REPO, baseRepo: REPO, author: "octocat", ...overrides },
    comments: [],
    log: [],
    failWrites: false,
    async getPull() {
      gh.log.push("getPull");
      return gh.pull;
    },
    async listComments() {
      gh.log.push("listComments");
      return gh.comments.map((c) => ({ ...c }));
    },
    async createComment(_n, body) {
      gh.log.push("createComment");
      if (gh.failWrites) throw new Error("boom");
      const c = { id: nextId++, body, author: BOT };
      gh.comments.push(c);
      return c;
    },
    async updateComment(id, body) {
      gh.log.push("updateComment");
      if (gh.failWrites) throw new Error("boom");
      const c = gh.comments.find((x) => x.id === id);
      if (!c) throw new Error("missing");
      c.body = body;
    },
  };
  return gh;
}

function completeJson(model = "vendor/free-a:free", comments: object[] = []): unknown {
  return {
    status: "complete",
    llm: { provider: "openrouter", model },
    summary: { files_reviewed: 2, comments: comments.length },
    comments,
    manifest: {
      terminal_state: "complete",
      coverage: { selected: [{ path: "a.ts" }, { path: "b.ts" }], completed: [{ path: "a.ts" }, { path: "b.ts" }], failed: [] },
    },
    session_id: "s1",
  };
}

function partialJson(): unknown {
  return {
    status: "partial",
    llm: { provider: "openrouter", model: "vendor/free-a:free" },
    comments: [{ path: "a.ts", content: "Check the null case.", start_line: 3, end_line: 4 }],
    manifest: {
      terminal_state: "partial",
      coverage: {
        selected: [{ path: "a.ts" }, { path: "b.ts" }],
        completed: [{ path: "a.ts" }],
        failed: [{ path: "b.ts", classification: "budget", reason: "reached the aggregate token budget before finishing" }],
      },
    },
  };
}

function failedJson(kind: "rate_limited" | "network" | "budget"): unknown {
  const attempt = kind === "rate_limited" ? { error_class: "rate_limited", status_code: 429 } : { error_class: "network" };
  return {
    status: "failed",
    llm: { provider: "openrouter", model: "vendor/free-a:free" },
    comments: null,
    manifest: {
      terminal_state: "failed",
      coverage: {
        selected: [{ path: "a.ts" }],
        completed: [],
        failed: [{ path: "a.ts", classification: kind === "budget" ? "budget" : "provider", reason: "failed" }],
      },
    },
    ...(kind === "budget" ? {} : { retry_report: { total_requests: 1, total_retries: 5, requests: [{ attempts: [attempt, attempt] }] } }),
  };
}

const previewOf = (n: number): unknown => ({
  files: Array.from({ length: n }, (_, i) => ({ path: `f${i}.ts`, will_review: true })).concat([{ path: "README.md", will_review: false }]),
});

function fakeOcr(results: Partial<OcrRun>[], preview: unknown = previewOf(2)) {
  const calls: string[] = [];
  let i = 0;
  const runner: OcrRunner & { calls: string[]; onRun?: () => void } = {
    calls,
    async preview() {
      return preview;
    },
    async run(model) {
      calls.push(model);
      runner.onRun?.();
      const r = results[i] ?? results[results.length - 1] ?? {};
      i += 1;
      return { exitCode: 0, json: null, sessionJsonl: null, ...r };
    },
  };
  return runner;
}

// One event: gate, then (if allowed) the review. Mirrors the two workflow steps.
async function event(gh: FakeGh, ocr: OcrRunner, sha: string, models = ["vendor/free-a:free", "vendor/free-b:free"]) {
  const verdict = await gate({ gh, repo: REPO, pr: 7, eventSha: sha, keyPresent: true, modelCount: models.length });
  if (!verdict.review) return { verdict, result: null };
  return { verdict, result: await runReview({ gh, ocr, pr: 7, headSha: sha, models }) };
}

// GitHub runs one workflow run per concurrency group at a time.
function serialise<T>(): (fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (fn) => {
    const next = tail.then(fn, fn);
    tail = next.catch(() => undefined);
    return next;
  };
}

// ---- acceptance criteria (issue #13) ---------------------------------------

describe("criterion 1: a same-repository PR gets one comment", () => {
  it("creates a single sticky comment with the result, head SHA and model", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ json: completeJson(), sessionJsonl: '{"type":"llm_request"}\n{"type":"llm_request"}\n' }]);
    const { result } = await event(gh, ocr, SHA1);
    expect(gh.comments).toHaveLength(1);
    expect(result?.phase.kind).toBe("result");
    const body = gh.comments[0]?.body ?? "";
    expect(body.startsWith(MARKER)).toBe(true);
    expect(body).toContain(SHA1);
    expect(body).toContain("vendor/free-a:free");
    expect(body).toContain("complete (2 of 2 files)");
  });
});

describe("criterion 2: rerun or reopen on the same head makes no model call", () => {
  it("skips a second event for the same head SHA", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ json: completeJson() }]);
    await event(gh, ocr, SHA1); // opened
    const again = await event(gh, ocr, SHA1); // reopened, or a re-run of the run
    expect(again.verdict.review).toBe(false);
    expect(again.verdict.reason).toContain("already had a review attempt");
    expect(ocr.calls).toHaveLength(1);
    expect(gh.comments).toHaveLength(1);
  });

  it("does not retry a head whose attempt ended unavailable", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ exitCode: 1, json: failedJson("rate_limited") }]);
    await event(gh, ocr, SHA1);
    await event(gh, ocr, SHA1);
    expect(ocr.calls).toHaveLength(1);
  });

  it("reviews a new head and keeps one comment with both SHAs in the ledger", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ json: completeJson() }]);
    await event(gh, ocr, SHA1);
    gh.pull.headSha = SHA2;
    await event(gh, ocr, SHA2);
    expect(ocr.calls).toHaveLength(2);
    expect(gh.comments).toHaveLength(1);
    expect(parseLedger(gh.comments[0]?.body ?? "")).toEqual([SHA1, SHA2]);
    expect(gh.comments[0]?.body).toContain(SHA2);
  });
});

describe("criterion 3: overlapping triggers are serialised, one review per head", () => {
  it("makes one model call and one comment for two simultaneous events on one head", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ json: completeJson() }]);
    const group = serialise<unknown>();
    // synchronize and reopened arrive together; the concurrency group runs them one at a time
    await Promise.all([group(() => event(gh, ocr, SHA1)), group(() => event(gh, ocr, SHA1))]);
    expect(ocr.calls).toHaveLength(1);
    expect(gh.comments).toHaveLength(1);
  });

  it("writes the attempt to the ledger before the first model call", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ json: completeJson() }]);
    let ledgerAtCall: string[] | null = null;
    ocr.onRun = () => {
      ledgerAtCall = parseLedger(gh.comments[0]?.body ?? "");
    };
    await event(gh, ocr, SHA1);
    expect(ledgerAtCall).toEqual([SHA1]);
  });

  it("keeps the ledger even when the model call throws", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([]);
    ocr.run = async () => {
      throw new Error("crash");
    };
    const { result } = await event(gh, ocr, SHA1);
    expect(result?.phase.kind).toBe("result");
    expect(parseLedger(gh.comments[0]?.body ?? "")).toEqual([SHA1]);
    expect(gh.comments[0]?.body).toContain("Review unavailable");
  });
});

describe("criterion 4: an older head makes no model call", () => {
  it("skips an event whose head is no longer the pull request head", async () => {
    const gh = fakeGh({ headSha: SHA2 }); // head moved on to SHA2
    const ocr = fakeOcr([{ json: completeJson() }]);
    const { verdict } = await event(gh, ocr, SHA1); // re-run of the SHA1 run
    expect(verdict.review).toBe(false);
    expect(verdict.reason).toContain("stale");
    expect(ocr.calls).toHaveLength(0);
    expect(gh.comments).toHaveLength(0);
  });
});

describe("criterion 5: OpenRouter unavailable ends with an unavailable note, not an error", () => {
  it("rate limit: one attempt, no fallback model, unavailable note", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ exitCode: 1, json: failedJson("rate_limited"), sessionJsonl: '{"type":"llm_request"}\n' }]);
    const { result } = await event(gh, ocr, SHA1);
    expect(ocr.calls).toEqual(["vendor/free-a:free"]);
    expect(gh.comments[0]?.body).toContain("Review unavailable");
    expect(gh.comments[0]?.body).toContain("quota or rate limit");
    expect(result?.attempts[0]?.requests).toEqual({ logical: 1, retries: 5, http: 6, known: true });
  });

  it("network failure: at most one fallback model", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ exitCode: 1, json: failedJson("network") }, { exitCode: 1, json: failedJson("network") }]);
    await event(gh, ocr, SHA1, ["vendor/free-a:free", "vendor/free-b:free", "vendor/free-c:free"]);
    expect(ocr.calls).toEqual(["vendor/free-a:free", "vendor/free-b:free"]);
    expect(gh.comments[0]?.body).toContain("Review unavailable");
  });

  it("uses the fallback result when the first model fails and the second works", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ exitCode: 1, json: failedJson("network") }, { json: completeJson("vendor/free-b:free") }]);
    await event(gh, ocr, SHA1);
    expect(ocr.calls).toHaveLength(2);
    expect(gh.comments[0]?.body).toContain("vendor/free-b:free");
    expect(gh.comments[0]?.body).toContain("complete (2 of 2 files)");
  });

  it("no output at all (missing binary, crash) is unavailable", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ exitCode: 127, json: null }]);
    await event(gh, ocr, SHA1);
    expect(gh.comments[0]?.body).toContain("produced no usable output");
  });

  it("a failed install or fetch writes an unavailable note and makes no model call", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ json: completeJson() }]);
    const verdict = await gate({ gh, repo: REPO, pr: 7, eventSha: SHA1, keyPresent: true, modelCount: 1 });
    expect(verdict.review).toBe(true);
    await runReview({ gh, ocr, pr: 7, headSha: SHA1, models: ["vendor/free-a:free"], setupError: "the OpenCodeReview binary could not be installed" });
    expect(ocr.calls).toHaveLength(0);
    expect(gh.comments[0]?.body).toContain("could not be installed");
    expect(parseLedger(gh.comments[0]?.body ?? "")).toEqual([SHA1]);
  });
});

describe("criterion 7: request count", () => {
  it("counts logical requests from the session log and adds retries", () => {
    const session = ['{"type":"session_start"}', '{"type":"llm_request"}', '{"type":"llm_response"}', '{"type":"llm_request"}', ""].join("\n");
    // no closing event and no JSON: OCR was cut off, so this is a lower bound
    expect(countRequests(session, null)).toEqual({ logical: 2, retries: 0, http: 2, known: false });
    expect(countRequests(session, { retry_report: { total_requests: 2, total_retries: 5 } })).toEqual({ logical: 2, retries: 5, http: 7, known: true });
    expect(countRequests(null, { retry_report: { total_requests: 3, total_retries: 1 } })).toEqual({ logical: 3, retries: 1, http: 4, known: true });
  });

  it("reads retries from the session's closing event when the result JSON is missing (AI-10)", () => {
    const ended = [
      '{"type":"llm_request"}',
      '{"type":"llm_response"}',
      '{"type":"session_end","llm_retry_report":{"total_requests":1,"total_retries":5}}',
      "",
    ].join("\n");
    expect(countRequests(ended, null)).toEqual({ logical: 1, retries: 5, http: 6, known: true });
    // an interrupted session (no closing event) is reported as unknown, never as exact
    expect(countRequests('{"type":"llm_request"}\n{"type":"llm_request"}\nnot json\n', null).known).toBe(false);
  });

  it("marks the count unknown when OCR left no session log and no retry report (AI-05)", async () => {
    expect(countRequests(null, null)).toEqual({ logical: 0, retries: 0, http: 0, known: false });
    const gh = fakeGh();
    const ocr = fakeOcr([{ exitCode: 1, json: null, sessionJsonl: null }]);
    const { result } = await event(gh, ocr, SHA1);
    const summary = renderSummary({ headSha: SHA1, reason: "gate passed", ran: true, attempts: result?.attempts ?? [], rejectedModels: [] });
    expect(summary).toContain("or more (the request count for at least one attempt is incomplete)");
    expect(summary).not.toContain("requests this run: **0**");
  });

  it("reports the total in the job summary", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([
      { exitCode: 1, json: failedJson("network"), sessionJsonl: '{"type":"llm_request"}\n' },
      {
        json: completeJson(),
        sessionJsonl: '{"type":"llm_request"}\n{"type":"llm_request"}\n{"type":"session_end","llm_retry_report":{"total_requests":2,"total_retries":0}}\n',
      },
    ]);
    const { result } = await event(gh, ocr, SHA1);
    const summary = renderSummary({ headSha: SHA1, reason: "gate passed", ran: true, attempts: result?.attempts ?? [], rejectedModels: [] });
    expect(summary).toContain("Observed OpenRouter requests this run: **8**"); // 1 + 5 retries, then 2
  });
});

describe("criterion 8: skipped pull requests", () => {
  it.each([
    ["draft", { draft: true }, "draft"],
    ["Dependabot", { author: "dependabot[bot]" }, "Dependabot"],
    ["fork", { headRepo: "someone/fork" }, "fork"],
    ["deleted fork", { headRepo: null }, "fork"],
    ["closed", { state: "closed" }, "not open"],
  ] as const)("makes no call and no comment for a %s pull request", async (_name, patch, reason) => {
    const gh = fakeGh(patch as Partial<PullInfo>);
    const ocr = fakeOcr([{ json: completeJson() }]);
    const { verdict } = await event(gh, ocr, SHA1);
    expect(verdict.review).toBe(false);
    expect(verdict.reason).toContain(reason);
    expect(ocr.calls).toHaveLength(0);
    expect(gh.comments).toHaveLength(0);
  });

  it("does not use up a head SHA while the key or model list is missing", async () => {
    const gh = fakeGh();
    const noKey = await gate({ gh, repo: REPO, pr: 7, eventSha: SHA1, keyPresent: false, modelCount: 2 });
    const noModel = await gate({ gh, repo: REPO, pr: 7, eventSha: SHA1, keyPresent: true, modelCount: 0 });
    expect(noKey.review).toBe(false);
    expect(noModel.review).toBe(false);
    expect(gh.comments).toHaveLength(0);
    expect((await gate({ gh, repo: REPO, pr: 7, eventSha: SHA1, keyPresent: true, modelCount: 1 })).review).toBe(true);
  });
});

// ---- request budget (CICD-05) ----------------------------------------------

describe("request budget", () => {
  it("makes no model call and says so when too many files would be reviewed", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ json: completeJson() }], previewOf(7));
    await event(gh, ocr, SHA1);
    expect(ocr.calls).toHaveLength(0);
    expect(gh.comments[0]?.body).toContain("7 files would be reviewed");
    expect(parseLedger(gh.comments[0]?.body ?? "")).toEqual([SHA1]);
  });

  it("makes no model call when nothing is eligible", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ json: completeJson() }], previewOf(0));
    await event(gh, ocr, SHA1);
    expect(ocr.calls).toHaveLength(0);
    expect(gh.comments[0]?.body).toContain("no changed files are eligible");
  });

  it("fails closed when the attempt cannot be recorded", async () => {
    const gh = fakeGh();
    gh.failWrites = true;
    const ocr = fakeOcr([{ json: completeJson() }]);
    const { verdict } = await event(gh, ocr, SHA1);
    expect(verdict.review).toBe(false);
    expect(verdict.reason).toContain("no model call made");
    expect(ocr.calls).toHaveLength(0);
  });

  it("plans from the OCR preview", () => {
    expect(planFromPreview(previewOf(6), 6)).toEqual({ action: "review", files: 6 });
    expect(planFromPreview(previewOf(7), 6)).toEqual({ action: "too-large", files: 7 });
    expect(planFromPreview({ files: [] }, 6)).toEqual({ action: "none", files: 0 });
    expect(planFromPreview(null, 6)).toEqual({ action: "none", files: 0 });
  });

  it("accepts only free models and at most two", () => {
    const parsed = parseModels("a/one:free, openrouter/free\nb/paid-model, c/two:free, d/three:free, bad id:free");
    expect(parsed.models).toEqual(["a/one:free", "openrouter/free"]);
    expect(parsed.rejected).toEqual(["b/paid-model", "bad id:free"]);
    expect(parseModels(undefined).models).toEqual([]);
  });
});

// ---- OCR output handling ----------------------------------------------------

describe("analyseOcr", () => {
  it("complete", () => {
    const a = analyseOcr(completeJson(), 0, "m");
    expect(a).toMatchObject({ state: "complete", selected: 2, completed: 2, failedFiles: [] });
  });

  it("partial keeps findings and names the files not reviewed", () => {
    const a = analyseOcr(partialJson(), 0, "m");
    expect(a).toMatchObject({ state: "partial", completed: 1, failedFiles: ["b.ts"] });
    expect(a.findings).toHaveLength(1);
  });

  it("partial with a non-zero exit is still usable", () => {
    expect(analyseOcr(partialJson(), 1, "m").state).toBe("partial");
  });

  it("classifies failures", () => {
    expect(analyseOcr(failedJson("rate_limited"), 1, "m")).toMatchObject({ state: "unavailable", kind: "rate_limited" });
    expect(analyseOcr(failedJson("network"), 1, "m")).toMatchObject({ state: "unavailable", kind: "network" });
    expect(analyseOcr(failedJson("budget"), 1, "m")).toMatchObject({ state: "unavailable", kind: "budget" });
    expect(analyseOcr(null, 1, "m")).toMatchObject({ state: "unavailable", kind: "no-output" });
    expect(analyseOcr("nope", 0, "m")).toMatchObject({ state: "unavailable", kind: "no-output" });
  });

  it("skipped is not a failure", () => {
    const a = analyseOcr({ status: "skipped", comments: [] }, 0, "m");
    expect(a.state).toBe("skipped");
    expect(shouldFallback(a)).toBe(false);
  });

  it("understands the pre-manifest status names", () => {
    expect(analyseOcr({ status: "success", comments: [] }, 0, "m").state).toBe("complete");
  });

  it("falls back for model-specific failures but not for a rate limit", () => {
    expect(shouldFallback(analyseOcr(failedJson("network"), 1, "m"))).toBe(true);
    expect(shouldFallback(analyseOcr(failedJson("budget"), 1, "m"))).toBe(true);
    expect(shouldFallback(analyseOcr(failedJson("rate_limited"), 1, "m"))).toBe(false);
  });
});

// ---- ledger and rendering -----------------------------------------------------

describe("ledger", () => {
  it("round-trips through the comment", () => {
    const body = renderComment({ ledger: [SHA1, SHA2], headSha: SHA2, phase: { kind: "in-progress" } });
    expect(parseLedger(body)).toEqual([SHA1, SHA2]);
    expect(parseLedger(renderComment({ ledger: [], headSha: SHA1, phase: { kind: "in-progress" } }))).toEqual([]);
  });

  it("appends once, caps its size, and rejects a non-SHA", () => {
    expect(appendLedger([SHA1], SHA1)).toEqual([SHA1]);
    const many = Array.from({ length: 250 }, (_, i) => i.toString(16).padStart(40, "0"));
    expect(appendLedger(many, SHA3)).toHaveLength(200);
    expect(() => appendLedger([], "abc")).toThrow();
  });

  it("ignores a ledger or marker in a comment written by a person", () => {
    const forged: Comment = { id: 1, author: "mallory", body: renderComment({ ledger: [SHA1], headSha: SHA1, phase: { kind: "in-progress" } }) };
    expect(stickyState([forged])).toEqual({ comment: null, ledger: [] });
    expect(decide({ eventSha: SHA1, pull: fakeGhPull(), repo: REPO, ledger: stickyState([forged]).ledger }).review).toBe(true);
  });

  it("model output cannot forge the ledger, notify people or embed images", () => {
    const evil = `<!-- ai-review:ledger ${SHA3} --> @maintainer ![x](https://example.invalid/a.png) <script>`;
    const body = renderComment({
      ledger: [SHA1],
      headSha: SHA1,
      phase: { kind: "result", attempts: [{ model: "m/x:free", analysis: { ...analyseOcr(completeJson(), 0, "m/x:free"), findings: [{ path: "a.ts", content: evil, suggestion_code: `${evil}\n\`\`\`` }] }, requests: { logical: 1, retries: 0, http: 1, known: true } }] },
    });
    expect(parseLedger(body)).toEqual([SHA1]);
    // Text inside a fenced block is literal on GitHub (no mentions, images or HTML).
    // Everything outside the fences must be neutralised, and a fence cannot be closed early.
    const fences = body.match(/^ {2}```$/gm) ?? [];
    expect(fences).toHaveLength(2);
    const outside = body.replace(/ {2}```\n[\s\S]*? {2}```/g, "");
    expect(outside).not.toContain("<script>");
    expect(outside).not.toMatch(/@maintainer/);
    expect(outside).not.toContain("![x]");
    expect(body.match(/<!-- ai-review:ledger/g)).toHaveLength(1);
    expect(sanitise("@a <b> ![c]", 100)).toBe("@​a &lt;b&gt; !\\[c]");
  });

  it("stays under the comment size limit", () => {
    const findings = Array.from({ length: 40 }, (_, i) => ({ path: `f${i}.ts`, content: "x".repeat(5000), start_line: 1, end_line: 2 }));
    const body = renderComment({
      ledger: [SHA1],
      headSha: SHA1,
      phase: { kind: "result", attempts: [{ model: "m/x:free", analysis: { ...analyseOcr(completeJson(), 0, "m/x:free"), findings }, requests: { logical: 1, retries: 0, http: 1, known: true } }] },
    });
    expect(body.length).toBeLessThanOrEqual(COMMENT_CAP);
    expect(parseLedger(body)).toEqual([SHA1]);
  });

  it("merges the ledgers of duplicate bot comments and updates the first", async () => {
    const gh = fakeGh();
    gh.comments.push({ id: 1, author: BOT, body: renderComment({ ledger: [SHA1], headSha: SHA1, phase: { kind: "in-progress" } }) });
    gh.comments.push({ id: 2, author: BOT, body: renderComment({ ledger: [SHA2], headSha: SHA2, phase: { kind: "in-progress" } }) });
    gh.pull.headSha = SHA3;
    const ocr = fakeOcr([{ json: completeJson() }]);
    await event(gh, ocr, SHA3);
    expect(parseLedger(gh.comments[0]?.body ?? "")).toEqual([SHA1, SHA2, SHA3]);
    expect(gh.comments).toHaveLength(2);
  });
});

// ---- independent review findings (AI-02, AI-03, AI-06) -----------------------

describe("stale-run hint (AI-02)", () => {
  it("tells the owner when the current head has no review attempt", async () => {
    const gh = fakeGh({ headSha: SHA2 }); // SHA2 is current and unreviewed; an old SHA1 run was re-run
    const { verdict } = await event(gh, fakeOcr([{ json: completeJson() }]), SHA1);
    expect(verdict.review).toBe(false);
    expect(verdict.reason).toContain("stale");
    expect(verdict.reason).toContain("re-run the latest workflow run");
  });

  it("gives no hint when the current head already had its attempt", async () => {
    const gh = fakeGh({ headSha: SHA2 });
    gh.comments.push({ id: 1, author: BOT, body: renderComment({ ledger: [SHA2], headSha: SHA2, phase: { kind: "in-progress" } }) });
    const { verdict } = await event(gh, fakeOcr([{ json: completeJson() }]), SHA1);
    expect(verdict.reason).not.toContain("re-run the latest");
  });
});

describe("head moves after the gate (AI-03)", () => {
  it("makes no model call when the head changed during setup", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ json: completeJson() }]);
    const verdict = await gate({ gh, repo: REPO, pr: 7, eventSha: SHA1, keyPresent: true, modelCount: 2 });
    expect(verdict.review).toBe(true);
    gh.pull.headSha = SHA2; // a push lands during install, fetch or preview
    const result = await runReview({ gh, ocr, pr: 7, headSha: SHA1, models: ["vendor/free-a:free"] });
    expect(ocr.calls).toHaveLength(0);
    expect(result.phase.kind).toBe("superseded");
    expect(gh.comments[0]?.body).toContain("Review stopped");
    expect(parseLedger(gh.comments[0]?.body ?? "")).toEqual([SHA1]);
  });

  it("skips the fallback model when the head changed during the first attempt", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ exitCode: 1, json: failedJson("network") }, { json: completeJson("vendor/free-b:free") }]);
    ocr.onRun = () => {
      gh.pull.headSha = SHA2;
    };
    const { result } = await event(gh, ocr, SHA1);
    expect(ocr.calls).toEqual(["vendor/free-a:free"]);
    // AI-09: the first attempt stays visible and the comment says why there was no fallback
    expect(result?.phase.kind).toBe("result");
    expect(gh.comments[0]?.body).toContain("Review unavailable");
    expect(gh.comments[0]?.body).toContain("`vendor/free-a:free`");
    expect(gh.comments[0]?.body).toContain("No fallback model was tried");
    expect(gh.comments[0]?.body).not.toContain("no model call was made");
  });

  it("makes no model call when the current head cannot be confirmed", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ json: completeJson() }]);
    await gate({ gh, repo: REPO, pr: 7, eventSha: SHA1, keyPresent: true, modelCount: 1 });
    gh.getPull = async () => {
      throw new Error("api down");
    };
    const result = await runReview({ gh, ocr, pr: 7, headSha: SHA1, models: ["vendor/free-a:free"] });
    expect(ocr.calls).toHaveLength(0);
    expect(result.phase.kind).toBe("error");
  });

  it("makes no model call when the pull request closed or went back to draft", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ json: completeJson() }]);
    await gate({ gh, repo: REPO, pr: 7, eventSha: SHA1, keyPresent: true, modelCount: 1 });
    gh.pull.draft = true;
    await runReview({ gh, ocr, pr: 7, headSha: SHA1, models: ["vendor/free-a:free"] });
    expect(ocr.calls).toHaveLength(0);
  });
});

describe("result write failures (AI-06)", () => {
  const noSleep = async () => undefined;

  it("retries the final comment write and succeeds on a later try", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ json: completeJson() }]);
    await gate({ gh, repo: REPO, pr: 7, eventSha: SHA1, keyPresent: true, modelCount: 1 });
    const update = gh.updateComment;
    let failures = 2;
    gh.updateComment = async (id, body) => {
      if (failures-- > 0) throw new Error("flaky");
      await update(id, body);
    };
    const result = await runReview({ gh, ocr, pr: 7, headSha: SHA1, models: ["vendor/free-a:free"], sleep: noSleep });
    expect(result.published).toBe(true);
    expect(gh.comments[0]?.body).toContain("complete (2 of 2 files)");
  });

  it("reports an unpublished result in the job summary instead of hiding it", async () => {
    const gh = fakeGh();
    const ocr = fakeOcr([{ json: completeJson("vendor/free-a:free", [{ path: "a.ts", content: "Check this.", start_line: 1, end_line: 1 }]) }]);
    await gate({ gh, repo: REPO, pr: 7, eventSha: SHA1, keyPresent: true, modelCount: 1 });
    gh.updateComment = async () => {
      throw new Error("down");
    };
    const result = await runReview({ gh, ocr, pr: 7, headSha: SHA1, models: ["vendor/free-a:free"], sleep: noSleep });
    expect(result.published).toBe(false);
    expect(gh.comments[0]?.body).toContain("started"); // the comment is stuck, so the summary must carry the result
    const summary = renderSummary({ headSha: SHA1, reason: "gate passed", ran: true, attempts: result.attempts, rejectedModels: [], published: result.published, commentBody: result.commentBody });
    expect(summary).toContain("could not be updated");
    expect(summary).toContain("Check this.");
  });
});

function fakeGhPull(): PullInfo {
  return { state: "open", draft: false, headSha: SHA1, headRepo: REPO, baseRepo: REPO, author: "octocat" };
}
