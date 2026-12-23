import { describe, expect, test } from "bun:test";
import { CodeGraph } from "@cucabot/code-graph";
import { defaultRepoConfig, type ReviewSettings } from "@cucabot/config";
import {
  type CheckRunInput,
  type GitHubClient,
  GitHubError,
  makeGitHubClient,
  type PullRequest,
  type ReviewComment,
  toChangedFile,
} from "@cucabot/github";
import { deletionsNear, verifyCandidates } from "../src/reviewer/verify.ts";
import { emptyBundle, Guidelines, selectPatternRules } from "@cucabot/guidelines";
import { scriptedLlm } from "@cucabot/llm";
import { Memories } from "@cucabot/memory";
import { Cause, Deferred, Effect, Exit, Fiber, Layer, Option } from "effect";
import {
  applyReviewLimits,
  batchFiles,
  buildAgentPrompt,
  buildCheckRunOutput,
  decideVerdict,
  dedupe,
  draftComments,
  exclusionReason,
  type FindingRow,
  type OmittedFile,
  findingFingerprint,
  legacyFindingFingerprint,
  nearestLine,
  postProcess,
  Reviewer,
  type ReviewFinding,
  verificationPrompt,
  ReviewStore,
  renderReviewBody,
  renderSummary,
  filesWithoutDiff,
  reviewableFiles,
  reviewEvent,
  sanitizedFailureSummary,
} from "../src/index.ts";

const file = toChangedFile({
  filename: "src/user.ts",
  status: "modified",
  additions: 3,
  deletions: 0,
  patch: [
    "@@ -10,2 +10,5 @@",
    " const a = 1;",
    "+const b = user.name;",
    "+const c = 3;",
    "+const d = 4;",
    " export {};",
  ].join("\n"),
});

const finding = (overrides: Partial<ReviewFinding>): ReviewFinding => ({
  path: "src/user.ts",
  line: 11,
  endLine: null,
  severity: "high",
  category: "bug",
  blocker: false,
  confidence: 0.9,
  title: "Possible null dereference of user",
  explanation: "user may be undefined",
  impact: "Throws a TypeError at runtime when user is missing.",
  suggestion: "const b = user?.name;",
  evidence: "traced",
  ...overrides,
});

const settings = (overrides: Partial<ReviewSettings> = {}): ReviewSettings => ({
  ...defaultRepoConfig.reviews,
  ...overrides,
});

/** One finding per run: nearby findings in one category would be deduplicated. */
const keptWhenMuted = (overrides: Partial<ReviewFinding>) =>
  postProcess({
    findings: [finding(overrides)],
    files: [file],
    settings: settings({ mutedCategories: ["performance", "security"] }),
    dismissed: new Set(),
    previouslyRaised: new Set(),
  }).length === 1;

describe("postProcess", () => {
  test("keeps valid findings inline and anchors near lines", () => {
    const prepared = postProcess({
      findings: [
        finding({}),
        finding({ line: 16, title: "Off by one in loop", category: "performance" }),
      ],
      files: [file],
      settings: settings(),
      dismissed: new Set(),
      previouslyRaised: new Set(),
    });
    expect(prepared.map((item) => [item.placement, item.anchorLine])).toEqual([
      ["inline", 11],
      ["inline", 14],
    ]);
  });

  test("lines far from the diff become outside-diff findings", () => {
    const [prepared] = postProcess({
      findings: [finding({ line: 200 })],
      files: [file],
      settings: settings(),
      dismissed: new Set(),
      previouslyRaised: new Set(),
    });
    expect(prepared?.placement).toBe("outside-diff");
    expect(prepared?.anchorLine).toBeUndefined();
  });

  test("outside-diff comments anchor to the first changed line when enabled", () => {
    const [prepared] = postProcess({
      findings: [finding({ line: 200 })],
      files: [file],
      settings: settings({ outsideDiffComments: true }),
      dismissed: new Set(),
      previouslyRaised: new Set(),
    });
    expect(prepared?.anchorLine).toBe(10);
  });

  test("muted categories drop findings, except blockers, security and critical ones", () => {
    expect(keptWhenMuted({ category: "performance" })).toBe(false);
    expect(keptWhenMuted({ category: "performance", blocker: true })).toBe(true);
    expect(keptWhenMuted({ category: "performance", severity: "critical" })).toBe(true);
    expect(keptWhenMuted({ category: "security" })).toBe(true);
    expect(keptWhenMuted({ category: "bug" })).toBe(true);
  });

  test("drops dismissed fingerprints, low-confidence and style findings at medium", () => {
    const dismissedFinding = finding({ title: "Dismissed issue" });
    const prepared = postProcess({
      findings: [
        dismissedFinding,
        finding({ title: "Weak", confidence: 0.2 }),
        finding({ title: "Style nit", category: "style", severity: "low" }),
      ],
      files: [file],
      settings: settings(),
      dismissed: new Set([findingFingerprint(dismissedFinding)]),
      previouslyRaised: new Set(),
    });
    expect(prepared).toEqual([]);
  });

  test("suppressRepeated moves previously raised issues to a collapsed section", () => {
    const [prepared] = postProcess({
      findings: [finding({})],
      files: [file],
      settings: settings({ suppressRepeated: true }),
      dismissed: new Set(),
      previouslyRaised: new Set([findingFingerprint(finding({}))]),
    });
    expect(prepared?.placement).toBe("suppressed");
  });

  test("semantic repeat suppression reuses the matched prior fingerprint", () => {
    const priorFingerprint = "1111222233334444";
    const [prepared] = postProcess({
      findings: [
        finding({
          line: 12,
          title: "Unchecked null access on user name",
        }),
      ],
      files: [file],
      settings: settings({ suppressRepeated: true }),
      dismissed: new Set(),
      previouslyRaised: new Set([priorFingerprint]),
      priorFindings: [
        {
          fingerprint: priorFingerprint,
          path: "src/user.ts",
          line: 11,
          category: "bug",
          title: "Null dereference on user name",
        },
      ],
    });
    expect(prepared?.placement).toBe("suppressed");
    expect(prepared?.fingerprint).toBe(priorFingerprint);
  });

  test("a repeat verification found in another file is collapsed, but never a blocker", () => {
    const prior = {
      fingerprint: "1111222233334444",
      path: "src/other.ts",
      line: 40,
      category: "security",
      title: "Caller address comes from the request body",
    };
    const place = (
      overrides: Partial<ReviewFinding>,
      repeatOf: string,
      reviews: Partial<ReviewSettings> = {},
    ) =>
      postProcess({
        findings: [{ ...finding(overrides), repeatOf }],
        files: [file],
        settings: settings(reviews),
        dismissed: new Set(),
        previouslyRaised: new Set([prior.fingerprint]),
        priorFindings: [prior],
      })[0];
    const repeat = place({}, prior.fingerprint);
    expect(repeat?.placement).toBe("suppressed");
    expect(repeat?.fingerprint).toBe(prior.fingerprint);
    expect(repeat).not.toHaveProperty("repeatOf");
    expect(place({ blocker: true }, prior.fingerprint)?.placement).toBe("inline");
    expect(place({ severity: "critical" }, prior.fingerprint)?.placement).toBe("inline");
    expect(place({}, "unknown")?.placement).toBe("inline");
    expect(place({}, prior.fingerprint, { suppressRepeated: false })?.placement).toBe("inline");
  });

  test("dismissal checks still honor persisted legacy fingerprints", () => {
    const issue = finding({ title: "Possible null dereference of user" });
    expect(legacyFindingFingerprint(issue)).not.toBe(findingFingerprint(issue));
    const prepared = postProcess({
      findings: [issue],
      files: [file],
      settings: settings(),
      dismissed: new Set([legacyFindingFingerprint(issue)]),
      previouslyRaised: new Set(),
    });
    expect(prepared).toEqual([]);
  });

  test("maxComments keeps the highest-priority inline findings and overflows the rest", () => {
    const prepared = postProcess({
      findings: [
        finding({ title: "Low one", severity: "low", line: 11, category: "performance" }),
        finding({ title: "Critical one", severity: "critical", line: 12, category: "security" }),
        finding({ title: "Blocking medium", severity: "medium", blocker: true, line: 14 }),
      ],
      files: [file],
      settings: settings({ sensitivity: "high", maxComments: 2 }),
      dismissed: new Set(),
      previouslyRaised: new Set(),
    });
    expect(prepared.map((item) => [item.title, item.placement])).toEqual([
      ["Critical one", "inline"],
      ["Blocking medium", "inline"],
      ["Low one", "overflow"],
    ]);
    expect(draftComments(prepared, { codeSuggestions: true })).toHaveLength(2);
    const body = renderReviewBody({
      verdict: "needs_changes",
      findings: prepared,
      secrets: [],
      reviewedFiles: 1,
      incremental: false,
      guidelineFooter: [],
      extraSections: [],
      model: "m",
      omittedFiles: [{ path: "gen/huge.ts", changes: 9000, reason: "max-file-lines" }],
    });
    expect(body).toContain("More findings (1)");
    expect(body).toContain("Low one");
    expect(body).toContain("Not reviewed: 1 file");
    expect(body).toContain("`gen/huge.ts` (9000 lines, too large)");
  });

  test("defaults restore the review limits", () => {
    expect(settings()).toMatchObject({
      maxFileLines: 5_000,
      maxTotalLines: 50_000,
      maxComments: 10,
      suppressRepeated: true,
    });
  });

  test("strips suggestion when anchorLine shifts off finding.line or multi-line span is invalid", () => {
    const shifted = postProcess({
      findings: [
        finding({ line: 16, suggestion: "const safe = true;", title: "Shifted line issue" }),
        finding({
          line: 11,
          endLine: 50,
          suggestion: "const broken = true;",
          title: "Out of hunk span",
        }),
      ],
      files: [file],
      settings: settings(),
      dismissed: new Set(),
      previouslyRaised: new Set(),
    });
    expect(shifted.find((item) => item.title === "Shifted line issue")?.anchorLine).toBe(14);
    expect(shifted.find((item) => item.title === "Shifted line issue")?.suggestion).toBeNull();
    expect(shifted.find((item) => item.title === "Out of hunk span")?.endLine).toBeNull();
    expect(shifted.find((item) => item.title === "Out of hunk span")?.suggestion).toBeNull();
  });

  test("normalized fingerprinting matches minor wording variations", () => {
    const first = finding({ title: "Possible null dereference of user" });
    const reworded = finding({ title: "Potential null dereference user" });
    expect(findingFingerprint(first)).toBe(findingFingerprint(reworded));
  });

  test("dedupe keeps the strongest duplicate", () => {
    const kept = dedupe([
      finding({ severity: "medium" }),
      finding({ line: 12, severity: "critical" }),
    ]);
    expect(kept.map((item) => item.severity)).toEqual(["critical"]);
  });

  test("nearestLine searches outward", () => {
    expect(nearestLine(new Set([5, 9]), 7, 2)).toBe(5);
    expect(nearestLine(new Set([9]), 1, 2)).toBeUndefined();
  });
});

describe("verdict and rendering", () => {
  const prepared = postProcess({
    findings: [finding({ blocker: true })],
    files: [file],
    settings: settings(),
    dismissed: new Set(),
    previouslyRaised: new Set(),
  });

  test("blockers mean needs changes", () => {
    expect(decideVerdict(prepared)).toBe("needs_changes");
    expect(decideVerdict([])).toBe("ready_to_merge");
  });

  test("review events respect approval settings", () => {
    expect(reviewEvent("ready_to_merge", settings())).toBe("COMMENT");
    expect(reviewEvent("ready_to_merge", settings({ allowApprove: true }))).toBe("APPROVE");
    expect(
      reviewEvent("needs_changes", settings({ allowApprove: true, requestChanges: true })),
    ).toBe("REQUEST_CHANGES");
    // Files left out by the limits mean nobody can vouch for the whole pull request.
    expect(reviewEvent("ready_to_merge", settings({ allowApprove: true }), undefined, 1)).toBe(
      "COMMENT",
    );
    expect(reviewEvent("ready_to_merge", settings(), { mode: "on", approve: true }, 1)).toBe(
      "COMMENT",
    );
  });

  test("comments include priority header, impact, suggestions, AI prompt, and markers", () => {
    const [comment] = draftComments(prepared, { codeSuggestions: true, reviewFixer: true });
    expect(comment?.line).toBe(11);
    expect(comment?.body).toContain("🔴 **Blocker**");
    expect(comment?.body).toContain("**Why it matters:**");
    expect(comment?.body).toContain("```suggestion");
    expect(comment?.body).toContain("Prompt for AI agent");
    expect(comment?.body).toContain("````text\n");
    expect(comment?.body).toContain('Reply `"fix this"`');
    expect(comment?.body).toContain("<!-- cucabot:finding:");
    const first = prepared[0];
    expect(first).toBeDefined();
    expect(buildAgentPrompt(first!)).toContain("src/user.ts");
  });

  test("review body shows verdict, findings-at-a-glance table with permalinks, and check run annotations", () => {
    const body = renderReviewBody({
      verdict: "needs_changes",
      findings: prepared,
      secrets: [],
      reviewedFiles: 1,
      incremental: true,
      guidelineFooter: ["REVIEW.md — Auto-detected"],
      extraSections: [],
      model: "m",
      omittedFiles: [{ path: "tiny.ts", changes: 1, reason: "max-files" }],
      headSha: "abcdef1234567",
      repoUrl: "https://github.com/acme/app",
      detailsUrl: "https://cucabot.example.com/1/reviews/rev-123",
    });
    expect(body).toContain("(1 line, file limit)");
    expect(body).toContain("Needs Changes");
    expect(body).toContain("Must fix before merge (1)");
    expect(body).toContain("https://github.com/acme/app/blob/abcdef1234567/src/user.ts#L11");
    expect(body).toContain("changes since the last review");
    expect(body).toContain("Guidelines applied");
    expect(body).toContain("[View review details](https://cucabot.example.com/1/reviews/rev-123)");

    const checkOut = buildCheckRunOutput({
      verdict: "needs_changes",
      findings: prepared,
      secrets: [],
      reviewedFiles: 1,
      detailsUrl: "https://cucabot.example.com/1/reviews/rev-123",
    });
    expect(checkOut.title).toContain("1 blocker");
    expect(checkOut.annotations).toHaveLength(1);
    expect(checkOut.annotations[0]?.level).toBe("failure");

    const anchoredOutside = postProcess({
      findings: [finding({ line: 200, endLine: 0, blocker: false, title: "Anchored outside" })],
      files: [file],
      settings: settings({ outsideDiffComments: true }),
      dismissed: new Set(),
      previouslyRaised: new Set(),
    });
    const anchoredBody = renderReviewBody({
      verdict: "ready_to_merge",
      findings: anchoredOutside,
      secrets: [],
      reviewedFiles: 1,
      incremental: false,
      guidelineFooter: [],
      extraSections: [],
      model: "m",
    });
    expect(anchoredBody).toContain("Anchored outside");
    const clampedCheck = buildCheckRunOutput({
      verdict: "ready_to_merge",
      findings: anchoredOutside,
      secrets: [],
      reviewedFiles: 1,
    });
    expect(clampedCheck.annotations[0]?.startLine).toBe(200);
    expect(clampedCheck.annotations[0]?.endLine).toBe(200);
  });

  test("summary estimates effort without lockfile churn and leaves the risk rating to the review", () => {
    const body = renderSummary(
      {
        overview: "Adds user validation.",
        bullets: [{ kind: "Adds", text: "Validation helper" }],
        envVars: [],
        changes: [],
        risks: [],
        architecturalImpact: "None",
        testing: "",
        diagram: "flowchart LR\n  A --> B",
      },
      "detailed",
      [
        file,
        toChangedFile({ filename: "bun.lock", status: "added", additions: 15000, deletions: 0 }),
      ],
      {
        headSha: "abcdef1234567",
        repoUrl: "https://github.com/acme/app",
        appSlug: "cucabot",
        relatedTests: ["src/user.test.ts"],
      },
    );
    expect(body).toContain("~1 min review");
    expect(body).toContain("2 files (+15003 / -0)");
    expect(body).not.toMatch(/(Low|Medium|High) risk/);
    expect(body).toContain("Related tests not updated");
    expect(body).toContain("```mermaid");
    expect(body).toContain("`@cucabot help`");
    expect(body).not.toContain("`#cucabot help`");
  });
});

const sized = (name: string, additions: number) =>
  toChangedFile({
    filename: name,
    status: "modified",
    additions,
    deletions: 0,
    patch: "@@ -1 +1 @@\n+export const x = 1;",
  });

describe("planning", () => {
  test("skips lockfiles, removed files and configured globs", () => {
    const lock = toChangedFile({
      filename: "bun.lock",
      status: "modified",
      additions: 1,
      deletions: 0,
      patch: "@@ -1 +1 @@\n+x",
    });
    const docs = toChangedFile({
      filename: "docs/a.md",
      status: "modified",
      additions: 1,
      deletions: 0,
      patch: "@@ -1 +1 @@\n+x",
    });
    expect(
      reviewableFiles([file, lock, docs], settings({ skipFiles: ["docs/**"] })).map(
        (item) => item.path,
      ),
    ).toEqual(["src/user.ts"]);
  });

  test("default limits go by diff size, not by how many files changed", () => {
    const small = Array.from({ length: 600 }, (_, index) => sized(`src/file-${index}.ts`, 10));
    expect(applyReviewLimits(small, settings()).omitted).toHaveLength(0);
    const large = Array.from({ length: 11 }, (_, index) => sized(`src/file-${index}.ts`, 5_000));
    const limited = applyReviewLimits(large, settings());
    expect(limited.files).toHaveLength(10);
    expect(limited.omitted).toEqual([
      { path: "src/file-10.ts", changes: 5_000, reason: "max-total-lines" },
    ]);
  });

  test("lists files GitHub sends no diff for, but not binaries, renames or generated files", () => {
    const withoutPatch = (path: string, lines: number) => ({
      ...sized(path, lines),
      patch: undefined,
      hunks: [],
    });
    expect(
      filesWithoutDiff(
        [
          sized("src/a.ts", 5),
          withoutPatch("src/huge.ts", 40_000),
          withoutPatch("logo.png", 0),
          withoutPatch("bun.lock", 9_000),
          { ...withoutPatch("src/old.ts", 9_000), status: "removed" },
        ],
        settings(),
      ),
    ).toEqual([{ path: "src/huge.ts", changes: 40_000, reason: "no-diff" }]);
  });

  test("skips oversized files and stops at the total line budget", () => {
    const limited = applyReviewLimits(
      [sized("a.ts", 50), sized("huge.ts", 500), sized("b.ts", 80), sized("c.ts", 30)],
      settings({ maxFileLines: 100, maxTotalLines: 100 }),
    );
    expect(limited.files.map((item) => item.path)).toEqual(["a.ts", "c.ts"]);
    expect(limited.omitted.map((item) => [item.path, item.reason])).toEqual([
      ["huge.ts", "max-file-lines"],
      ["b.ts", "max-total-lines"],
    ]);
  });

  test("a limit of 0 turns it off", () => {
    const many = Array.from({ length: 200 }, (_, index) => sized(`src/file-${index}.ts`, 5_000));
    const limited = applyReviewLimits(many, settings({ maxFileLines: 0, maxTotalLines: 0 }));
    expect(limited.files).toHaveLength(200);
    expect(limited.omitted).toHaveLength(0);
  });

  test("batches by token budget and clusters implementation with matching test", () => {
    expect(batchFiles([file, file, file], 10)).toHaveLength(3);
    expect(batchFiles([file, file, file], 100_000)).toHaveLength(1);
    const clustered = batchFiles(
      [
        sized("packages/a/src/foo.ts", 2),
        sized("packages/z/src/bar.ts", 2),
        sized("packages/a/test/foo.test.ts", 2),
      ],
      100_000,
    );
    expect(clustered[0]?.map((item) => item.path)).toEqual([
      "packages/a/src/foo.ts",
      "packages/a/test/foo.test.ts",
      "packages/z/src/bar.ts",
    ]);
  });

  test("prioritizes high-risk source files ahead of docs when the line limit is reached", () => {
    const limited = applyReviewLimits(
      [sized("docs/guide.md", 10), sized("src/auth/token.ts", 10), sized("src/foo.test.ts", 10)],
      settings({ maxTotalLines: 10 }),
    );
    expect(limited.files.map((item) => item.path)).toEqual(["src/auth/token.ts"]);
    expect(limited.omitted.map((item) => item.path)).toEqual(["src/foo.test.ts", "docs/guide.md"]);
  });

  test("exclusion rules", () => {
    const pull: PullRequest = {
      number: 1,
      title: "Bump deps",
      body: null,
      state: "open",
      draft: true,
      merged: false,
      merged_at: null,
      closed_at: null,
      created_at: "2026-12-01T00:00:00Z",
      html_url: "https://github.com/acme/app/pull/1",
      user: { login: "dependabot[bot]", id: 1, type: "Bot" },
      labels: [{ name: "wontfix" }],
      head: { sha: "a", ref: "deps", repo: null },
      base: { sha: "b", ref: "main", repo: { id: 1, full_name: "acme/app" } },
      additions: 0,
      deletions: 0,
      changed_files: 0,
    };
    expect(Option.getOrNull(exclusionReason(pull, settings(), false))).toBe(
      "draft pull requests are skipped",
    );
    expect(
      Option.getOrNull(
        exclusionReason(pull, settings({ onDraft: true, excludedLabels: ["wontfix"] }), false),
      ),
    ).toBe('excluded label "wontfix"');
    expect(Option.getOrNull(exclusionReason(pull, settings(), true))).toBe(
      "draft pull requests are skipped",
    );
    expect(
      Option.isNone(
        exclusionReason(pull, settings({ onDraft: true, excludedLabels: ["wontfix"] }), true),
      ),
    ).toBe(true);
  });

  test("sanitizedFailureSummary hides internal DB/provider details in check runs", () => {
    const dbFailure = sanitizedFailureSummary(
      Cause.fail({ _tag: "DbError", message: "connect ECONNREFUSED 10.0.1.92:5432" }),
    );
    expect(dbFailure).not.toContain("10.0.1.92");
    expect(dbFailure).toContain("internal error");
    expect(
      sanitizedFailureSummary(Cause.fail({ _tag: "LlmError", message: "secret token" })),
    ).toContain("LLM provider error");
    expect(
      sanitizedFailureSummary(Cause.fail({ _tag: "GitHubError", message: "rate limit" })),
    ).toContain("GitHub API error");
    expect(sanitizedFailureSummary(Cause.interrupt(1))).toContain("interrupted");
  });
});

const makePull = (sha: string): PullRequest => ({
  number: 42,
  title: "Refactor auth",
  body: null,
  state: "open",
  draft: false,
  merged: false,
  merged_at: null,
  closed_at: null,
  created_at: "2026-12-01T00:00:00Z",
  html_url: "https://github.com/acme/app/pull/42",
  user: { login: "ada", id: 1, type: "User" },
  labels: [],
  head: { sha, ref: "feat/auth", repo: { id: 10, full_name: "acme/app" } },
  base: { sha: "base000", ref: "main", repo: { id: 10, full_name: "acme/app" } },
  additions: 3,
  deletions: 0,
  changed_files: 1,
});

const unexpectedRequest = () => Effect.die("Unexpected GitHub request");

const makeHarness = (
  pullSequence: ReadonlyArray<PullRequest>,
  {
    hasFiles = true,
    pullFiles,
    failFileContent = false,
    initialReviewedSha = null,
    comparisonFiles,
    rejectInlineReview = false,
    rejectMultiLineReview = false,
    rejectStartCheck = false,
    onDraft = false,
    reviews = {},
    earlierOmitted = [],
    concurrentReviewedSha,
    previousFindings = [],
    reviewComments = [],
    dependentsOf,
    llmResponder,
  }: {
    readonly hasFiles?: boolean;
    readonly pullFiles?: ReadonlyArray<{
      readonly filename: string;
      readonly previous_filename?: string;
      readonly status: "added" | "modified" | "removed" | "renamed";
      readonly additions: number;
      readonly deletions: number;
      readonly changes: number;
      readonly patch?: string;
    }>;
    readonly failFileContent?: boolean;
    readonly initialReviewedSha?: string | null;
    readonly comparisonFiles?: ReadonlyArray<{
      readonly filename: string;
      readonly status: "added" | "modified" | "removed" | "renamed";
      readonly additions: number;
      readonly deletions: number;
      readonly changes: number;
      readonly patch?: string;
    }>;
    readonly rejectInlineReview?: boolean;
    readonly rejectMultiLineReview?: boolean;
    readonly rejectStartCheck?: boolean;
    readonly onDraft?: boolean;
    readonly reviews?: Partial<ReviewSettings>;
    readonly earlierOmitted?: ReadonlyArray<OmittedFile>;
    readonly concurrentReviewedSha?: string;
    readonly previousFindings?: ReadonlyArray<FindingRow>;
    /** Review comments on the pull request; `"fail"` makes GitHub unavailable. */
    readonly reviewComments?: ReadonlyArray<ReviewComment> | "fail";
    /** Files importing each path, once the repository is indexed. */
    readonly dependentsOf?: Readonly<Record<string, number>>;
    readonly llmResponder?: (name: string, prompt: string) => unknown;
  } = {},
) => {
  let pullCalls = 0;
  let createReviewCalls = 0;
  let listPullFilesCalls = 0;
  let llmCalls = 0;
  let saveFindingsCalls = 0;
  let markReviewedCalls = 0;
  let recordRunCalls = 0;
  let afterCreateReview: Effect.Effect<void> = Effect.void;
  const createdChecks: Array<CheckRunInput> = [];
  const updatedChecks: Array<{ readonly id: number; readonly input: CheckRunInput }> = [];
  const reviewPayloads: Array<Parameters<GitHubClient["createReview"]>[2]> = [];
  const resolvedCommentIds: Array<number> = [];
  const statusUpdates: Array<{ readonly ids: ReadonlyArray<string>; readonly status: string }> = [];
  const reinforced: Array<string> = [];

  const client: GitHubClient = {
    ...makeGitHubClient({
      request: unexpectedRequest,
      json: unexpectedRequest,
      text: unexpectedRequest,
      noContent: unexpectedRequest,
      paginate: unexpectedRequest,
    }),
    getPull: () =>
      Effect.sync(() => {
        const next = pullSequence[pullCalls];
        if (next === undefined) {
          throw new Error("Unexpected getPull call");
        }
        pullCalls += 1;
        return next;
      }),
    listPullFiles: () =>
      Effect.sync(() => {
        listPullFilesCalls += 1;
        if (pullFiles !== undefined) {
          return pullFiles;
        }
        if (!hasFiles) {
          return [];
        }
        return [
          {
            filename: "src/user.ts",
            status: "modified" as const,
            additions: 3,
            deletions: 0,
            changes: 3,
            patch:
              "@@ -10,2 +10,5 @@\n const a = 1;\n+const b = user.name;\n+const c = 3;\n+const d = 4;\n export {};",
          },
        ];
      }),
    getFileContent: () =>
      failFileContent
        ? Effect.fail(
            new GitHubError({
              method: "GET",
              path: "/repos/acme/app/contents/src/user.ts",
              status: 503,
              message: "Service unavailable",
            }),
          )
        : Effect.succeed(
            Option.some(
              Array.from({ length: 20 }, (_, i) => `const line${i + 1} = ${i + 1};`).join("\n"),
            ),
          ),
    compare: () =>
      Effect.succeed({
        status: "ahead",
        ahead_by: 1,
        behind_by: 0,
        files: comparisonFiles ?? [],
      }),
    createCheckRun: (_coords, input: CheckRunInput) =>
      Effect.gen(function* () {
        createdChecks.push(input);
        if (rejectStartCheck && input.status === "in_progress") {
          return yield* new GitHubError({
            method: "POST",
            path: "/repos/acme/app/check-runs",
            status: 503,
            message: "Temporarily unavailable",
          });
        }
        return 777;
      }),
    updateCheckRun: (_coords, id: number, input: CheckRunInput) =>
      Effect.sync(() => {
        updatedChecks.push({ id, input });
      }),
    createReview: (_coords, _number, input) =>
      Effect.gen(function* () {
        createReviewCalls += 1;
        reviewPayloads.push(input);
        if (rejectInlineReview && input.comments.length > 0) {
          return yield* new GitHubError({
            method: "POST",
            path: "/repos/acme/app/pulls/42/reviews",
            status: 422,
            message: "Inline location unavailable",
          });
        }
        if (rejectMultiLineReview && input.comments.some((c) => c.startLine !== undefined)) {
          return yield* new GitHubError({
            method: "POST",
            path: "/repos/acme/app/pulls/42/reviews",
            status: 422,
            message: "Multi-line range rejected",
          });
        }
        yield* afterCreateReview;
        return 999;
      }),
    replyToReviewComment: () =>
      Effect.succeed({ id: 1, html_url: "https://github.com/acme/app/pull/42#discussion_r1" }),
    resolveReviewThreadByCommentId: (_coords, _number, commentId) =>
      Effect.sync(() => {
        resolvedCommentIds.push(commentId);
        return true;
      }),
    resolveReviewThreadsByCommentIds: (_coords, _number, commentIds) =>
      Effect.sync(() => {
        resolvedCommentIds.push(...commentIds);
        return [...commentIds];
      }),
    listReviewCommentsForReview: () => Effect.succeed([]),
    listReviewComments: () =>
      reviewComments === "fail"
        ? Effect.fail(
            new GitHubError({
              method: "GET",
              path: "/repos/acme/app/pulls/42/comments",
              status: 503,
              message: "Service unavailable",
            }),
          )
        : Effect.succeed(reviewComments),
    listReactions: () => Effect.succeed([]),
  };

  const llm = scriptedLlm((name, prompt) => {
    llmCalls += 1;
    if (llmResponder !== undefined) {
      return llmResponder(name, prompt);
    }
    return { findings: [finding({})] };
  });

  const now = new Date("2026-12-01T00:00:00Z");
  const makeRow = (repoId: number, pull: PullRequest, lastReviewedSha: string | null) => ({
    installationId: 1,
    repoId,
    number: pull.number,
    title: pull.title,
    author: pull.user.login,
    state: pull.state,
    headSha: pull.head.sha,
    draft: pull.draft,
    headRef: pull.head.ref,
    baseRef: pull.base.ref,
    lastReviewedSha,
    summaryCommentId: null,
    jiraKey: null,
    additions: pull.additions,
    deletions: pull.deletions,
    openedAt: now,
    firstReviewAt: null,
    mergedAt: null,
    closedAt: null,
    updatedAt: now,
  });
  const storeLayer = Layer.mock(ReviewStore, {
    upsertPull: (_installationId, repoId, pull) =>
      Effect.succeed(makeRow(repoId, pull, initialReviewedSha)),
    getPull: () => {
      const tracked = pullSequence[0];
      return Effect.succeed(
        tracked === undefined
          ? Option.none()
          : Option.some(makeRow(10, tracked, concurrentReviewedSha ?? null)),
      );
    },
    markReviewed: (_key, _sha, previousSha) =>
      Effect.sync(() => {
        markReviewedCalls += 1;
        return concurrentReviewedSha === undefined || previousSha === concurrentReviewedSha;
      }),
    saveFindings: () =>
      Effect.sync(() => {
        saveFindingsCalls += 1;
      }),
    lastOmittedFiles: () => Effect.succeed(earlierOmitted),
    findingsFor: () => Effect.succeed(previousFindings),
    setStatusByComments: () => Effect.void,
    markFixed: (ids) =>
      Effect.sync(() => {
        if (ids.length > 0) {
          statusUpdates.push({ ids, status: "fixed" });
        }
        return previousFindings.filter((row) => ids.includes(row.id));
      }),
    dismissedFingerprints: () => Effect.succeed(new Set()),
    recordRun: () =>
      Effect.sync(() => {
        recordRunCalls += 1;
        return "run-1";
      }),
  });

  const layer = Reviewer.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        storeLayer,
        Layer.mock(CodeGraph, {
          isIndexed: () => Effect.succeed(dependentsOf !== undefined),
          parseSource: () => Effect.succeed(Option.none()),
          symbolsInRanges: () => Effect.succeed([]),
          callsWithin: () => Effect.succeed([]),
          callers: () => Effect.succeed([]),
          definitionsFor: () => Effect.succeed([]),
          relatedTests: () => Effect.succeed([]),
          dependents: (_repoId, paths) =>
            Effect.succeed(
              paths.flatMap((path) =>
                Array.from({ length: dependentsOf?.[path] ?? 0 }, (_, index) => ({
                  path: `${path}-user${index}.ts`,
                  depth: 1,
                })),
              ),
            ),
        }),
        Layer.mock(Guidelines, {
          load: () => Effect.succeed(emptyBundle),
        }),
        Layer.mock(Memories, {
          relevant: () => Effect.succeed([]),
          markApplied: () => Effect.void,
          reinforce: (_installationId, _repoId, fixed) => {
            reinforced.push(...fixed.map((item) => item.title));
            return Effect.succeed(fixed.length);
          },
        }),
      ),
    ),
  );

  const review = (expectedHeadSha?: string, manual = false) =>
    Effect.gen(function* () {
      const reviewer = yield* Reviewer;
      return yield* reviewer.review({
        installationId: 1,
        repoId: 10,
        coordinates: { owner: "acme", repo: "app" },
        number: 42,
        mode: manual ? "full" : "auto",
        manual,
        client,
        config: {
          ...defaultRepoConfig,
          reviews: { ...defaultRepoConfig.reviews, ...reviews, onDraft },
        },
        llm,
        ...(expectedHeadSha === undefined ? {} : { expectedHeadSha }),
      });
    });

  return {
    run: (expectedHeadSha?: string, manual = false) =>
      Effect.runPromise(review(expectedHeadSha, manual).pipe(Effect.provide(layer))),
    /** Interrupts the review the moment GitHub accepts it, as a newer push does. */
    runInterruptedAfterPublish: () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const posted = yield* Deferred.make<void>();
          afterCreateReview = Deferred.succeed(posted, undefined).pipe(
            Effect.andThen(Effect.sleep("10 millis")),
          );
          const fiber = yield* Effect.forkChild(review());
          yield* Deferred.await(posted);
          yield* Fiber.interrupt(fiber);
          return yield* Fiber.await(fiber);
        }).pipe(Effect.provide(layer)),
      ),
    counts: () => ({
      pullCalls,
      listPullFilesCalls,
      llmCalls,
      createReviewCalls,
      saveFindingsCalls,
      markReviewedCalls,
      recordRunCalls,
    }),
    createdChecks,
    updatedChecks,
    reviewPayloads,
    resolvedCommentIds,
    statusUpdates,
    reinforced,
  };
};

describe("Review token usage", () => {
  test("verification sends only the rules for candidate files", async () => {
    let prompt = "";
    await Effect.runPromise(
      verifyCandidates({
        title: "Example",
        memories: "",
        sensitivity: "medium",
        files: [file, { ...file, path: "docs.md" }],
        candidates: [finding({})],
        guidelines: selectPatternRules(
          [file.path, "docs.md"],
          [
            { pattern: "*.ts", instructions: "Typescript rule" },
            { pattern: "*.md", instructions: "Documentation rule" },
          ],
        ),
        readFile: () => Effect.succeed(Option.some("const b = user.name;")),
        llm: scriptedLlm((_, text) => {
          prompt = text;
          return { findings: [] };
        }),
      }),
    );
    expect(prompt).toContain("Typescript rule");
    expect(prompt).not.toContain("Documentation rule");
  });

  test("shares overlapping verification evidence per file without dropping candidates", () => {
    const prompt = verificationPrompt({
      title: "Example",
      guidelines: "",
      memories: "",
      candidates: [
        { finding: finding({ line: 12, title: "Later" }), excerpt: "11|shared\n12|end" },
        {
          finding: finding({ line: 10, title: "Earlier" }),
          excerpt: "10|start\n11|shared",
        },
        { finding: finding({ path: "other.ts" }), excerpt: "11|shared\n20|  another" },
      ],
    });
    expect(prompt).toContain("10|start\n11|shared\n12|end");
    expect(prompt.match(/11\|shared/g)).toHaveLength(2);
    expect(prompt).toContain("Title: Earlier");
    expect(prompt).toContain("Title: Later");
    expect(prompt).toContain("Evidence for other.ts");
    expect(prompt).toContain("11|shared\n…\n20|  another");
  });

  const pull = makePull("abc123");
  const files = Array.from({ length: 6 }, (_, index) => ({
    filename: index === 0 ? "src/user.ts" : `src/module${index}.ts`,
    status: "modified" as const,
    additions: 1,
    deletions: 1,
    changes: 2,
    patch: `@@ -11 +11 @@\n-const value = null;\n+const value = user.name; // ${index}`,
  }));

  test("a large review sends each file once and still verifies candidates independently", async () => {
    const calls: Array<string> = [];
    const review = makeHarness([pull, pull, pull, pull], {
      pullFiles: files,
      llmResponder: (name, prompt) => {
        calls.push(name);
        if (name === "review_verify") return { findings: [] };
        for (const item of files) expect(prompt).toContain(`File: ${item.filename}`);
        expect(prompt).toContain("-const value = null;");
        expect(prompt).toContain("11+const value = user.name;");
        return { findings: [finding({})] };
      },
    });
    expect(await review.run()).toMatchObject({ _tag: "Reviewed", files: 6, findings: 0 });
    expect(calls).toEqual(["review_unified", "review_verify"]);
  });

  test("a failed batch cannot mark a partially reviewed PR as ready", async () => {
    const review = makeHarness([pull, pull, pull, pull], {
      pullFiles: files.slice(0, 2).map((item) => ({
        ...item,
        patch: item.patch + "x".repeat(60_000),
      })),
      llmResponder: (_, prompt) => (prompt.includes("src/user.ts") ? {} : { findings: [] }),
    });
    expect(await review.run().catch((error: unknown) => error)).toMatchObject({ _tag: "LlmError" });
    expect(review.counts()).toMatchObject({ createReviewCalls: 0, markReviewedCalls: 0 });
  });
});

const changedFile = (filename: string) => ({
  filename,
  status: "modified" as const,
  additions: 1,
  deletions: 0,
  changes: 1,
  patch: "@@ -10,0 +11 @@\n+const b = user.name;",
});

const clean = () => ({ findings: [] });

const pushAfterPartialReview = async (touched: ReadonlyArray<string>) => {
  const pull = makePull("abc123");
  const review = makeHarness([pull, pull, pull, pull], {
    pullFiles: ["src/a.ts", "src/b.ts"].map(changedFile),
    initialReviewedSha: "old",
    comparisonFiles: touched.map(changedFile),
    earlierOmitted: [
      { path: "src/b.ts", changes: 9, reason: "max-files" },
      { path: "src/gone.ts", changes: 9, reason: "max-files" },
    ],
    llmResponder: clean,
  });
  await review.run();
  return review.reviewPayloads[0]?.body ?? "";
};

describe("Partly reviewed pull requests", () => {
  const pull = makePull("abc123");

  test("says so instead of looking good, stays neutral and never approves", async () => {
    const review = makeHarness([pull, pull, pull, pull], {
      pullFiles: ["src/a.ts", "src/b.ts", "src/c.ts"].map(changedFile),
      reviews: { maxTotalLines: 1, allowApprove: true },
      llmResponder: clean,
    });
    expect(await review.run()).toMatchObject({ _tag: "Reviewed", files: 1 });
    const [payload] = review.reviewPayloads;
    expect(payload?.event).toBe("COMMENT");
    expect(payload?.body).toContain("**Status:** Partly Reviewed ⚠️");
    expect(payload?.body).toContain(
      "No blocking issues found in the one file this review covered.",
    );
    expect(payload?.body).toContain("**2 files weren't reviewed** because this pull request");
    expect(payload?.body).not.toContain("Code Looks Good");
    expect(review.updatedChecks[0]?.input).toMatchObject({
      conclusion: "neutral",
      title: "Partly reviewed (2 files weren't reviewed)",
    });
  });

  test("a file GitHub sends no diff for is listed without advice to raise the limits", async () => {
    const { patch: _patch, ...withoutPatch } = changedFile("package.json");
    const review = makeHarness([pull, pull, pull, pull], {
      pullFiles: [changedFile("src/a.ts"), { ...withoutPatch, additions: 2_175 }],
      llmResponder: clean,
    });
    await review.run();
    const body = review.reviewPayloads[0]?.body;
    expect(body).toContain("Partly Reviewed");
    expect(body).toContain("**1 file wasn't reviewed** because GitHub didn't send a diff.");
    expect(body).toContain("`package.json` (2175 lines, no diff from GitHub)");
    expect(body).not.toContain("raise the limits");
  });

  test("a later push keeps listing files left out earlier until a review covers them", async () => {
    const partial = await pushAfterPartialReview(["src/a.ts"]);
    expect(partial).toContain("Partly Reviewed");
    expect(partial).toContain("**1 file wasn't reviewed**");
    expect(partial).toContain("`src/b.ts` (1 line, file limit)");
    expect(partial).not.toContain("src/gone.ts");
    expect(await pushAfterPartialReview(["src/a.ts", "src/b.ts"])).toContain("Code Looks Good 👍");
  });
});

const blockerVerdict = (evidence: ReviewFinding["evidence"]) =>
  decideVerdict(
    postProcess({
      findings: [finding({ blocker: true, evidence })],
      files: [file],
      settings: settings(),
      dismissed: new Set(),
      previouslyRaised: new Set(),
    }),
  );

describe("Merge risk", () => {
  test("a small follow-up push still counts what depends on the whole pull request", async () => {
    const pull = makePull("abc123");
    const { patch: _patch, ...withoutDiff } = changedFile("src/huge.ts");
    const review = makeHarness([pull, pull, pull, pull], {
      pullFiles: [
        changedFile("src/core.ts"),
        changedFile("src/label.ts"),
        { ...changedFile("src/deleted.ts"), status: "removed" },
        withoutDiff,
        {
          filename: "dist/moved.js",
          previous_filename: "src/old.ts",
          status: "renamed",
          additions: 0,
          deletions: 0,
          changes: 0,
        },
      ],
      initialReviewedSha: "old",
      comparisonFiles: [changedFile("src/label.ts")],
      dependentsOf: {
        "src/core.ts": 30,
        "src/label.ts": 1,
        "src/deleted.ts": 5,
        "src/huge.ts": 7,
        "src/old.ts": 9,
      },
      llmResponder: clean,
    });
    expect(await review.run()).toMatchObject({ _tag: "Reviewed", files: 1 });
    expect(review.reviewPayloads[0]?.body).toContain("52 places depend on the changed code");
  });
});

describe("Finding filters", () => {
  const pull = makePull("abc123");
  const reviewWith = async (first: Partial<ReviewFinding>, verified: Partial<ReviewFinding>) => {
    const review = makeHarness([pull, pull, pull, pull], {
      llmResponder: (name) => ({
        findings: [finding(name === "review_verify" ? { ...first, ...verified } : first)],
      }),
    });
    const outcome = await review.run();
    return { outcome, calls: review.counts().llmCalls };
  };

  test("an unsure finding reaches verification, which can turn it into a blocker", async () => {
    const { outcome } = await reviewWith(
      { confidence: 0.3, evidence: "speculative", severity: "low" },
      { confidence: 0.85, evidence: "traced", severity: "high", blocker: true },
    );
    expect(outcome).toMatchObject({ verdict: "needs_changes", findings: 1 });
  });

  test("a finding verification leaves unsure is still not posted", async () => {
    const { outcome } = await reviewWith({ confidence: 0.3, evidence: "speculative" }, {});
    expect(outcome).toMatchObject({ verdict: "ready_to_merge", findings: 0 });
  });

  test("style and near-zero confidence never cost a verification call", async () => {
    expect((await reviewWith({ category: "style" }, {})).calls).toBe(1);
    expect((await reviewWith({ confidence: 0.1 }, {})).calls).toBe(1);
  });

  test("likely evidence blocks by default, possible does not", () => {
    expect(blockerVerdict("likely")).toBe("needs_changes");
    expect(blockerVerdict("possible")).toBe("ready_to_merge");
  });

  test("verification sees a deleted guard near the finding, not distant deletions", () => {
    const edited = toChangedFile({
      filename: "src/user.ts",
      status: "modified",
      additions: 1,
      deletions: 2,
      patch:
        "@@ -10,3 +10,3 @@\n const a = 1;\n-if (!user) return;\n+const b = user.name;\n export {};\n@@ -400,2 +400,1 @@\n-farAway();\n last();",
    });
    const near = deletionsNear(edited, 1, 51).join("\n");
    expect(near).toContain("-if (!user) return;");
    expect(near).not.toContain("farAway");
    expect(deletionsNear(edited, 200, 250)).toEqual([]);
  });
});

describe("Reviewer superseded commits", () => {
  const oldSha = "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

  test("cancels a manual full review when its PR merges without changing head SHA", async () => {
    const open = makePull(oldSha);
    const merged = { ...open, state: "closed", merged: true } as const;
    const running = makeHarness([open, open, merged]);
    expect((await running.run(undefined, true))._tag).toBe("Cancelled");
    expect(running.counts()).toMatchObject({ createReviewCalls: 0, saveFindingsCalls: 0 });
    expect(running.updatedChecks).toMatchObject([
      { id: 777, input: { status: "completed", conclusion: "cancelled" } },
    ]);

    const beforeCheck = makeHarness([open, merged]);
    expect((await beforeCheck.run(undefined, true))._tag).toBe("Cancelled");
    expect(beforeCheck.createdChecks).toEqual([]);
    expect(beforeCheck.counts().llmCalls).toBe(0);

    const reclaimed = makeHarness([merged]);
    expect((await reclaimed.run(undefined, true))._tag).toBe("Cancelled");
    expect(reclaimed.counts()).toMatchObject({ llmCalls: 0, createReviewCalls: 0 });
    expect(reclaimed.createdChecks).toEqual([]);
  });

  test("applies open and draft eligibility to manual re-reviews", async () => {
    const open = makePull(oldSha);
    const closed = makeHarness([{ ...open, state: "closed" }]);
    expect((await closed.run(undefined, true))._tag).toBe("Cancelled");
    expect(closed.counts()).toMatchObject({
      listPullFilesCalls: 0,
      llmCalls: 0,
      createReviewCalls: 0,
    });

    const draft = { ...open, draft: true };
    const disabled = makeHarness([draft]);
    expect((await disabled.run(undefined, true))._tag).toBe("Cancelled");
    expect(disabled.createdChecks).toEqual([]);

    const enabled = makeHarness([draft, draft, draft, draft], { onDraft: true });
    expect((await enabled.run(undefined, true))._tag).toBe("Reviewed");
    expect(enabled.counts().createReviewCalls).toBe(1);

    const converted = makeHarness([open, open, draft]);
    expect((await converted.run(undefined, true))._tag).toBe("Cancelled");
    expect(converted.counts().createReviewCalls).toBe(0);
    expect(converted.updatedChecks[0]?.input.conclusion).toBe("cancelled");
  });

  test("a review interrupted after GitHub accepts it still saves and records it", async () => {
    const harness = makeHarness([
      makePull(oldSha),
      makePull(oldSha),
      makePull(oldSha),
      makePull(oldSha),
    ]);
    const exit = await harness.runInterruptedAfterPublish();
    expect(Exit.hasInterrupts(exit)).toBe(true);
    expect(harness.counts()).toMatchObject({
      createReviewCalls: 1,
      saveFindingsCalls: 1,
      markReviewedCalls: 1,
      recordRunCalls: 1,
    });
  });

  test("rechecks eligibility immediately before a fallback completed check POST", async () => {
    const open = makePull(oldSha);
    const closed = { ...open, state: "closed" } as const;
    const harness = makeHarness([open, open, open, open, closed], { rejectStartCheck: true });
    // The review was already posted when the PR closed, so it is still recorded.
    expect((await harness.run())._tag).toBe("Reviewed");
    expect(harness.counts()).toMatchObject({ createReviewCalls: 1, recordRunCalls: 1 });
    expect(harness.createdChecks.map((check) => check.status)).toEqual(["in_progress"]);
  });
  const newSha = "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

  test("aborts publishing and finalizes check run neutrally when head SHA moves mid-review", async () => {
    const harness = makeHarness([makePull(oldSha), makePull(oldSha), makePull(newSha)]);

    expect(await harness.run()).toEqual({
      _tag: "Superseded",
      reviewedSha: oldSha,
      latestSha: newSha,
      reason: "superseded by newer commit",
    });
    expect(harness.counts()).toEqual({
      pullCalls: 3,
      listPullFilesCalls: 1,
      llmCalls: 2,
      createReviewCalls: 0,
      saveFindingsCalls: 0,
      markReviewedCalls: 0,
      recordRunCalls: 0,
    });
    expect(harness.createdChecks).toHaveLength(1);
    expect(harness.createdChecks[0]?.status).toBe("in_progress");
    expect(harness.createdChecks[0]?.headSha).toBe(oldSha);
    expect(harness.updatedChecks).toHaveLength(1);
    expect(harness.updatedChecks[0]?.id).toBe(777);
    expect(harness.updatedChecks[0]?.input).toMatchObject({
      headSha: oldSha,
      status: "completed",
      conclusion: "neutral",
      title: "Review superseded",
    });
    expect(harness.updatedChecks[0]?.input.summary).toContain("2222222");
  });

  test("exits early before LLM or check run when expectedHeadSha is already stale", async () => {
    const harness = makeHarness([makePull(newSha)]);

    expect((await harness.run(oldSha))._tag).toBe("Superseded");
    expect(harness.counts()).toEqual({
      pullCalls: 1,
      listPullFilesCalls: 0,
      llmCalls: 0,
      createReviewCalls: 0,
      saveFindingsCalls: 0,
      markReviewedCalls: 0,
      recordRunCalls: 0,
    });
    expect(harness.createdChecks).toHaveLength(0);
    expect(harness.updatedChecks).toHaveLength(0);
  });

  test("does not mark an older head reviewed when no files were reviewable", async () => {
    const harness = makeHarness([makePull(oldSha), makePull(newSha)], { hasFiles: false });

    expect((await harness.run())._tag).toBe("Superseded");
    expect(harness.counts().markReviewedCalls).toBe(0);
    expect(harness.createdChecks).toHaveLength(0);
  });

  test("does not retry a rejected inline review after the head changes", async () => {
    const harness = makeHarness(
      [makePull(oldSha), makePull(oldSha), makePull(oldSha), makePull(newSha)],
      {
        rejectInlineReview: true,
      },
    );

    expect((await harness.run())._tag).toBe("Superseded");
    expect(harness.counts()).toMatchObject({
      pullCalls: 4,
      createReviewCalls: 1,
      saveFindingsCalls: 0,
      markReviewedCalls: 0,
    });
    expect(harness.updatedChecks.map(({ input }) => input.conclusion)).toEqual(["neutral"]);
  });

  test("retries a concurrent review-state update only if the reviewed head is still current", async () => {
    const old = makePull(oldSha);
    const current = makeHarness([old, old, old, old, old], { concurrentReviewedSha: "prior-sha" });
    expect((await current.run())._tag).toBe("Reviewed");
    expect(current.counts().markReviewedCalls).toBe(2);

    const moved = makeHarness([old, old, old, old, makePull(newSha)], {
      concurrentReviewedSha: newSha,
    });
    expect((await moved.run())._tag).toBe("Reviewed");
    expect(moved.counts().markReviewedCalls).toBe(1);
  });

  test("only auto-resolves prior open findings explicitly confirmed fixed by verification", async () => {
    const timestamp = new Date("2026-12-01T00:00:00Z");
    const priorUnfixed: FindingRow = {
      id: "f-101",
      repoId: 10,
      prNumber: 42,
      fingerprint: "aaaa1111aaaa1111",
      path: "src/user.ts",
      line: 11,
      severity: "high",
      category: "bug",
      blocker: true,
      confidence: 0.9,
      title: "Still broken issue",
      body: "Still exists in file",
      status: "open",
      commentId: 501,
      reviewSha: oldSha,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const priorFixed: FindingRow = {
      id: "f-102",
      repoId: 10,
      prNumber: 42,
      fingerprint: "bbbb2222bbbb2222",
      path: "src/user.ts",
      line: 12,
      severity: "medium",
      category: "bug",
      blocker: false,
      confidence: 0.9,
      title: "Fixed issue",
      body: "Resolved in new head",
      status: "open",
      commentId: 502,
      reviewSha: oldSha,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const pull = makePull(newSha);
    const harness = makeHarness([pull, pull, pull, pull, pull], {
      previousFindings: [priorUnfixed, priorFixed],
      llmResponder: (name, prompt) => {
        if (name === "review_verify_fixed") {
          expect(prompt.match(/\x60\x60\x60diff/g)).toHaveLength(1);
          expect(prompt.match(/Current head excerpts/g)).toHaveLength(1);
          return {
            results: [
              { fingerprint: priorUnfixed.fingerprint, fixed: false },
              { fingerprint: priorFixed.fingerprint, fixed: true },
            ],
          };
        }
        return { findings: [] };
      },
    });
    expect((await harness.run())._tag).toBe("Reviewed");
    expect(harness.statusUpdates).toEqual([{ ids: ["f-102"], status: "fixed" }]);
    expect(harness.resolvedCommentIds).toEqual([502]);
    // Only the confirmed fix is a positive signal for memory.
    expect(harness.reinforced).toEqual([priorFixed.title]);
  });

  describe("problems raised earlier in another file", () => {
    const timestamp = new Date("2026-12-01T00:00:00Z");
    const raised: FindingRow = {
      id: "f-301",
      repoId: 10,
      prNumber: 42,
      fingerprint: "dddd4444dddd4444",
      path: "src/dto.ts",
      line: 5,
      severity: "medium",
      category: "security",
      blocker: false,
      confidence: 0.9,
      title: "Caller address comes from the request body",
      body: "A client can send any address.",
      status: "open",
      commentId: 601,
      reviewSha: oldSha,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const comment = (id: number, body: string, type: string): ReviewComment => ({
      id,
      body,
      path: raised.path,
      line: 5,
      original_line: 5,
      diff_hunk: "",
      commit_id: oldSha,
      user: { id, login: "someone", type },
      in_reply_to_id: 601,
      created_at: "2026-12-01T00:00:00Z",
      html_url: "https://github.com/acme/app/pull/42",
    });
    const run = async (
      reviewComments: ReadonlyArray<ReviewComment> | "fail",
      reviews: Partial<ReviewSettings> = {},
    ) => {
      const prompts: Array<string> = [];
      const pull = makePull(newSha);
      const harness = makeHarness([pull, pull, pull, pull, pull], {
        previousFindings: [raised, { ...raised, id: "f-302", title: "Old bug", status: "fixed" }],
        reviewComments,
        reviews,
        llmResponder: (name, prompt) => {
          if (name !== "review_verify") return { findings: [finding({ category: "security" })] };
          prompts.push(prompt);
          const listed = prompt.includes("### Earlier finding #1");
          return {
            findings: [{ ...finding({ category: "security" }), repeatOf: listed ? 1 : null }],
          };
        },
      });
      expect((await harness.run())._tag).toBe("Reviewed");
      return { prompt: prompts.join("\n"), comments: harness.reviewPayloads[0]?.comments ?? [] };
    };

    test("verification sees the finding and its human replies, and the repeat is not posted", async () => {
      const { prompt, comments } = await run([
        comment(602, "The server sets it, not the client.", "User"),
        comment(603, "Automated follow-up", "Bot"),
      ]);
      expect(prompt).toContain("Title: Caller address comes from the request body");
      expect(prompt).toContain('Reply: "The server sets it, not the client."');
      expect(prompt).not.toContain("Automated follow-up");
      expect(prompt).not.toContain("Old bug");
      expect(comments).toEqual([]);
    });

    test("still recognises the repeat when GitHub cannot list the replies", async () => {
      const { prompt, comments } = await run("fail");
      expect(prompt).toContain("### Earlier finding #1");
      expect(comments).toEqual([]);
    });

    test("posts it again when repeats are not collapsed", async () => {
      const { prompt, comments } = await run([], { suppressRepeated: false });
      expect(prompt).not.toContain("Earlier finding");
      expect(comments).toHaveLength(1);
    });
  });

  test("single-line 422 retry drops multi-line suggestions while keeping single-line suggestions", async () => {
    const pull = makePull(oldSha);
    const multiLine = finding({
      line: 11,
      endLine: 13,
      title: "Multi-line bug",
      suggestion: "const safe1 = 1;\nconst safe2 = 2;\nconst safe3 = 3;",
    });
    const singleLine = finding({
      line: 14,
      endLine: null,
      category: "performance",
      title: "Single-line perf issue",
      suggestion: "const fixedSingle = 4;",
    });
    const harness = makeHarness([pull, pull, pull, pull, pull], {
      rejectMultiLineReview: true,
      llmResponder: () => ({ findings: [multiLine, singleLine] }),
    });
    expect((await harness.run())._tag).toBe("Reviewed");
    expect(harness.reviewPayloads).toHaveLength(2);
    const retryComments = harness.reviewPayloads[1]?.comments ?? [];
    expect(retryComments).toHaveLength(2);
    expect(retryComments.every((comment) => comment.startLine === undefined)).toBe(true);
    const downgraded = retryComments.find((comment) => comment.body.includes("Multi-line bug"));
    const kept = retryComments.find((comment) => comment.body.includes("Single-line perf issue"));
    expect(downgraded?.body).not.toContain("```suggestion");
    expect(kept?.body).toContain("```suggestion\nconst fixedSingle = 4;\n```");
  });

  test("deletion-only update verifies and resolves prior findings in removed files before marking reviewed", async () => {
    const timestamp = new Date("2026-12-01T00:00:00Z");
    const removedFinding: FindingRow = {
      id: "f-201",
      repoId: 10,
      prNumber: 42,
      fingerprint: "cccc3333cccc3333",
      path: "src/obsolete.ts",
      line: 5,
      severity: "high",
      category: "bug",
      blocker: true,
      confidence: 0.9,
      title: "Bug in removed file",
      body: "Broken helper",
      status: "open",
      commentId: 601,
      reviewSha: oldSha,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const pull = makePull(newSha);
    const harness = makeHarness([pull, pull, pull], {
      pullFiles: [
        {
          filename: "src/obsolete.ts",
          status: "removed",
          additions: 0,
          deletions: 10,
          changes: 10,
          patch: "@@ -1,3 +0,0 @@\n-export const broken = () => null;\n",
        },
      ],
      previousFindings: [removedFinding],
      llmResponder: (name) => {
        if (name === "review_verify_fixed") {
          return {
            results: [{ fingerprint: removedFinding.fingerprint, fixed: true }],
          };
        }
        return { findings: [] };
      },
    });
    expect(await harness.run()).toEqual({
      _tag: "Skipped",
      reason: "no reviewable changes",
    });
    expect(harness.statusUpdates).toEqual([{ ids: ["f-201"], status: "fixed" }]);
    expect(harness.resolvedCommentIds).toEqual([601]);
    expect(harness.reinforced).toHaveLength(1);
    expect(harness.counts().markReviewedCalls).toBe(1);
  });

  test("failed file content lookup does not mark a finding as deleted or auto-resolve it", async () => {
    const timestamp = new Date("2026-12-01T00:00:00Z");
    const openFinding: FindingRow = {
      id: "f-202",
      repoId: 10,
      prNumber: 42,
      fingerprint: "dddd4444dddd4444",
      path: "src/reverted.ts",
      line: 5,
      severity: "high",
      category: "bug",
      blocker: true,
      confidence: 0.9,
      title: "Unverified open bug",
      body: "Still open",
      status: "open",
      commentId: 602,
      reviewSha: oldSha,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const pull = makePull(newSha);
    let verifyCalled = false;
    const harness = makeHarness([pull, pull], {
      initialReviewedSha: oldSha,
      pullFiles: [],
      comparisonFiles: [
        {
          filename: "src/reverted.ts",
          status: "modified",
          additions: 1,
          deletions: 1,
          changes: 2,
        },
      ],
      failFileContent: true,
      previousFindings: [openFinding],
      llmResponder: (name) => {
        if (name === "review_verify_fixed") {
          verifyCalled = true;
          return { results: [{ fingerprint: openFinding.fingerprint, fixed: true }] };
        }
        return { findings: [] };
      },
    });
    expect(await harness.run()).toEqual({
      _tag: "Skipped",
      reason: "no reviewable changes",
    });
    expect(verifyCalled).toBe(false);
    expect(harness.statusUpdates).toEqual([]);
    expect(harness.resolvedCommentIds).toEqual([]);
  });
});
