import { describe, expect, test } from "bun:test";
import { defaultRepoConfig, type ReviewSettings } from "@cucabot/config";
import { type PullRequest, toChangedFile } from "@cucabot/github";
import { Cause, Option } from "effect";
import {
  applyReviewLimits,
  batchFiles,
  decideVerdict,
  dedupe,
  draftComments,
  exclusionReason,
  findingFingerprint,
  nearestLine,
  postProcess,
  type ReviewFinding,
  renderReviewBody,
  renderSummary,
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
  suggestion: "const b = user?.name;",
  ...overrides,
});

const settings = (overrides: Partial<ReviewSettings> = {}): ReviewSettings => ({
  ...defaultRepoConfig.reviews,
  ...overrides,
});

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
    expect(body).toContain("Not reviewed: 1 file over the review limits");
    expect(body).toContain("`gen/huge.ts` (9000 lines, too large)");
  });

  test("defaults restore the review limits", () => {
    expect(settings()).toMatchObject({
      maxFiles: 150,
      maxFileLines: 2_000,
      maxTotalLines: 15_000,
      maxComments: 30,
    });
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
  });

  test("comments include suggestions and markers", () => {
    const [comment] = draftComments(prepared, { codeSuggestions: true });
    expect(comment?.line).toBe(11);
    expect(comment?.body).toContain("```suggestion");
    expect(comment?.body).toContain("<!-- cucabot:finding:");
  });

  test("review body shows the verdict and counts", () => {
    const body = renderReviewBody({
      verdict: "needs_changes",
      findings: prepared,
      secrets: [],
      reviewedFiles: 1,
      incremental: true,
      guidelineFooter: ["REVIEW.md — Auto-detected"],
      extraSections: [],
      model: "m",
      detailsUrl: "https://cucabot.example.com/1/reviews/rev-123",
    });
    expect(body).toContain("Needs Changes");
    expect(body).toContain("changes since the last review");
    expect(body).toContain("Guidelines applied");
    expect(body).toContain("[View review details](https://cucabot.example.com/1/reviews/rev-123)");
  });

  test("summary footer references @ mention for help", () => {
    const body = renderSummary(
      {
        overview: "Adds user validation.",
        bullets: [{ kind: "Adds", text: "Validation helper" }],
        envVars: [],
        changes: [],
        risks: [],
        architecturalImpact: "None",
        testing: "",
      },
      "basic",
      [file],
      { headSha: "abcdef1234567", appSlug: "cucabot" },
    );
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

  test("default limits cap large pull requests at 150 files", () => {
    const many = Array.from({ length: 200 }, (_, index) => sized(`src/file-${index}.ts`, 1));
    const limited = applyReviewLimits(reviewableFiles(many, settings()), settings());
    expect(limited.files).toHaveLength(150);
    expect(limited.omitted).toHaveLength(50);
    expect(limited.omitted[0]).toEqual({
      path: "src/file-150.ts",
      changes: 1,
      reason: "max-files",
    });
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
    const limited = applyReviewLimits(
      many,
      settings({ maxFiles: 0, maxFileLines: 0, maxTotalLines: 0 }),
    );
    expect(limited.files).toHaveLength(200);
    expect(limited.omitted).toHaveLength(0);
  });

  test("batches by token budget", () => {
    expect(batchFiles([file, file, file], 10)).toHaveLength(3);
    expect(batchFiles([file, file, file], 100_000)).toHaveLength(1);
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
    expect(Option.isNone(exclusionReason(pull, settings(), true))).toBe(true);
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
