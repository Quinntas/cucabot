import { describe, expect, test } from "bun:test";
import { defaultRepoConfig } from "@cucabot/config";
import {
  type ChangedFile,
  type Comparison,
  type GitHubClient,
  GitHubError,
  toChangedFile,
} from "@cucabot/github";
import { scriptedLlm } from "@cucabot/llm";
import { Effect, Option } from "effect";
import {
  applyEvidenceGate,
  assessMergeRisk,
  buildFixAllPrompt,
  decideApproval,
  type FindingRow,
  matchesLogin,
  openBySha,
  type PreparedFinding,
  type ReviewFinding,
  settleAtMerge,
} from "../src/index.ts";

const changed = (path: string, additions = 10, deletions = 0): ChangedFile =>
  toChangedFile({
    filename: path,
    status: "modified",
    additions,
    deletions,
    patch: "@@ -1 +1 @@\n+x",
  });

const prepared = (overrides: Partial<PreparedFinding> = {}): PreparedFinding => ({
  path: "src/app.ts",
  line: 3,
  endLine: null,
  severity: "medium",
  category: "bug",
  blocker: false,
  confidence: 0.9,
  title: "Off by one",
  explanation: "The loop skips the last item.",
  impact: "The last order is never shipped.",
  suggestion: null,
  evidence: "traced",
  fingerprint: "fp-1",
  placement: "inline",
  anchorLine: 3,
  ...overrides,
});

const noRisk = { files: [], findings: [], secrets: 0, dependencyFindings: [], dependents: 0 };

type MergeClient = Pick<GitHubClient, "compare" | "getFileContent">;

describe("assessMergeRisk", () => {
  test("a small tested change is low risk", () => {
    const risk = assessMergeRisk({
      ...noRisk,
      files: [changed("src/app.ts", 20), changed("src/app.test.ts", 10)],
    });
    expect(risk.level).toBe("low");
  });

  test("blockers, secrets and sensitive paths add up to high risk", () => {
    const risk = assessMergeRisk({
      ...noRisk,
      files: [changed("src/auth/session.ts", 300)],
      findings: [prepared({ blocker: true, severity: "high" })],
      secrets: 1,
    });
    expect(risk.level).toBe("high");
    expect(risk.factors[0]).toContain("blocking finding");
    expect(risk.factors.join(" ")).toContain("secret");
  });

  test("a blocking dependency issue counts like a blocker", () => {
    const risk = assessMergeRisk({
      ...noRisk,
      files: [changed("package.json", 2), changed("src/x.test.ts", 1)],
      dependencyFindings: [{ blocking: true }],
    });
    expect(risk.score).toBeGreaterThanOrEqual(4);
  });

  test("excludes lockfile churn from change size and skips dependency risk when only scripts changed", () => {
    const risk = assessMergeRisk({
      ...noRisk,
      files: [
        changed("apps/frontend/package.json", 2),
        changed("bun.lock", 12_000, 10_000),
        changed("src/app.ts", 20),
        changed("src/app.test.ts", 10),
      ],
      dependenciesChanged: false,
    });
    expect(risk.level).toBe("low");
    expect(risk.factors).toEqual([]);
  });
});

const decideWithPrior = (priorOpen: ReadonlyArray<{ severity: string; blocker: boolean }>) =>
  decideApproval({
    settings: { ...defaultRepoConfig.approval, mode: "on" },
    verdict: "ready_to_merge",
    risk: { level: "low", score: 0, factors: [] },
    findings: [],
    priorOpen,
    files: [changed("src/app.ts", 10)],
    unreviewedFiles: 0,
    author: "dev",
  });

describe("decideApproval", () => {
  const approval = { ...defaultRepoConfig.approval, mode: "on" as const };
  const low = { level: "low" as const, score: 0, factors: [] };

  test("approves a clean low-risk pull request when on", () => {
    const decision = decideApproval({
      settings: approval,
      verdict: "ready_to_merge",
      risk: low,
      findings: [],
      priorOpen: [],
      files: [changed("src/app.ts", 10)],
      unreviewedFiles: 0,
      author: "dev",
    });
    expect(decision).toEqual({ mode: "on", eligible: true, approve: true, reasons: [] });
  });

  test("never approves a pull request it only partly reviewed", () => {
    const decision = decideApproval({
      settings: approval,
      verdict: "ready_to_merge",
      risk: low,
      findings: [],
      priorOpen: [],
      files: [changed("src/app.ts", 10)],
      unreviewedFiles: 3,
      author: "dev",
    });
    expect(decision.approve).toBe(false);
    expect(decision.reasons).toEqual(["3 files weren't reviewed"]);
  });

  test("shadow mode reports eligibility without approving", () => {
    const decision = decideApproval({
      settings: { ...approval, mode: "shadow" },
      verdict: "ready_to_merge",
      risk: low,
      findings: [],
      priorOpen: [],
      files: [changed("src/app.ts", 10)],
      unreviewedFiles: 0,
      author: "dev",
    });
    expect(decision.eligible).toBe(true);
    expect(decision.approve).toBe(false);
  });

  test("never approves bots, protected paths, big diffs or serious findings", () => {
    const decision = decideApproval({
      settings: approval,
      verdict: "ready_to_merge",
      risk: low,
      findings: [prepared({ severity: "high" })],
      priorOpen: [],
      files: [changed(".github/workflows/ci.yml", 500)],
      unreviewedFiles: 0,
      author: "renovate[bot]",
    });
    expect(decision.approve).toBe(false);
    expect(decision.reasons).toHaveLength(4);
  });

  test("earlier findings that are still open block approval on later pushes", () => {
    expect(decideWithPrior([{ severity: "high", blocker: false }]).approve).toBe(false);
    expect(decideWithPrior([{ severity: "low", blocker: true }]).approve).toBe(false);
    expect(decideWithPrior([{ severity: "low", blocker: false }]).approve).toBe(true);
  });

  test("matchesLogin only treats * as a wildcard", () => {
    expect(matchesLogin("*[bot]", "Dependabot[bot]")).toBe(true);
    expect(matchesLogin("*[bot]", "botman")).toBe(false);
    expect(matchesLogin("alice", "ALICE")).toBe(true);
  });
});

describe("applyEvidenceGate", () => {
  const blocker: ReviewFinding = { ...prepared(), blocker: true, severity: "critical" };

  test("keeps blockers backed by enough evidence", () => {
    expect(applyEvidenceGate({ ...blocker, evidence: "reproduced" }, "traced")).toMatchObject({
      blocker: true,
      severity: "critical",
    });
  });

  test("demotes blockers with weaker evidence to warnings", () => {
    expect(applyEvidenceGate({ ...blocker, evidence: "likely" }, "traced")).toMatchObject({
      blocker: false,
      severity: "high",
    });
  });
});

describe("buildFixAllPrompt", () => {
  test("puts blockers first and lists secrets and dependency issues", () => {
    const prompt = buildFixAllPrompt({
      repo: "acme/shop",
      number: 7,
      title: "Checkout",
      branch: "feat/checkout",
      findings: [
        prepared({ title: "Minor naming", severity: "low" }),
        prepared({ title: "Charges twice", severity: "high", blocker: true, line: 9 }),
      ],
      secrets: [{ path: ".env", line: 1, title: "Stripe key" }],
      dependencyFindings: [
        {
          path: "package.json",
          title: "left-pad 1.0.0 is malicious",
          detail: "",
          blocking: true,
        },
      ],
    });
    expect(prompt).toContain("acme/shop#7");
    expect(prompt.indexOf("Charges twice")).toBeLessThan(prompt.indexOf("Minor naming"));
    expect(prompt).toContain("`.env:1` — Stripe key");
    expect(prompt).toContain("[blocking] left-pad 1.0.0 is malicious");
  });
});

const row = (overrides: Partial<FindingRow>): FindingRow => ({
  id: "id-1",
  repoId: 1,
  prNumber: 7,
  fingerprint: "fp-1",
  path: "src/app.ts",
  line: 3,
  severity: "high",
  category: "bug",
  blocker: false,
  confidence: 0.9,
  title: "Off by one",
  body: "The loop skips the last item.",
  status: "open",
  commentId: null,
  reviewSha: "aaa",
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...overrides,
});

describe("settleAtMerge", () => {
  test("groups open findings by review commit", () => {
    const groups = openBySha([
      row({ id: "1", reviewSha: "a" }),
      row({ id: "2", reviewSha: "a", status: "fixed" }),
      row({ id: "3", reviewSha: "b" }),
    ]);
    expect([...groups.keys()]).toEqual(["a", "b"]);
    expect(groups.get("a")).toHaveLength(1);
  });

  test("re-checks findings on files touched after review; the rest shipped unaddressed", async () => {
    const comparison: Comparison = {
      status: "ahead",
      files: [
        {
          filename: "src/app.ts",
          status: "modified",
          additions: 1,
          deletions: 1,
          changes: 2,
          patch: "@@ -3 +3 @@\n-for (i < n - 1)\n+for (i < n)",
        },
      ],
    };
    const client: MergeClient = {
      compare: () => Effect.succeed(comparison),
      getFileContent: () =>
        Effect.succeed(Option.some("const a = 1;\nconst b = 2;\nfor (i < n)\n")),
    };
    const llm = scriptedLlm(() => ({ results: [{ fingerprint: "fp-fixed", fixed: true }] }));
    const settled = await Effect.runPromise(
      settleAtMerge({
        client,
        coordinates: { owner: "acme", repo: "shop" },
        llm,
        title: "Checkout",
        headSha: "head",
        findings: [
          row({ id: "fixed", fingerprint: "fp-fixed", reviewSha: "old" }),
          row({ id: "untouched", fingerprint: "fp-other", path: "src/other.ts", reviewSha: "old" }),
          row({ id: "at-head", fingerprint: "fp-head", reviewSha: "head" }),
        ],
      }),
    );
    expect(settled.fixed.map((finding) => finding.id)).toEqual(["fixed"]);
    expect(settled.unaddressed.map((finding) => finding.id).toSorted()).toEqual([
      "at-head",
      "untouched",
    ]);
  });

  test("leaves findings open when the compare fails", async () => {
    const client: MergeClient = {
      compare: () =>
        Effect.fail(new GitHubError({ method: "GET", path: "/compare", message: "boom" })),
      getFileContent: () => Effect.succeed(Option.none()),
    };
    const settled = await Effect.runPromise(
      settleAtMerge({
        client,
        coordinates: { owner: "acme", repo: "shop" },
        llm: scriptedLlm(() => ({ results: [] })),
        title: "Checkout",
        headSha: "head",
        findings: [row({ reviewSha: "old" })],
      }),
    );
    expect(settled).toEqual({ fixed: [], unaddressed: [] });
  });
});
