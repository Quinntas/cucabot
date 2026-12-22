/** Merge risk and policy-driven approval. Pure, so the dashboard and tests can explain them. */
import type { ApprovalSettings, RiskLevel } from "@cucabot/config";
import { unreviewedFilesLabel } from "@cucabot/contract";
import { matchesGlob } from "@cucabot/core";
import type { ChangedFile } from "@cucabot/github";
import { isLockfile } from "@cucabot/security";
import { type PreparedFinding, SEVERITY_RANK } from "./finding.ts";
import { isBlocking, type Verdict } from "./verdict.ts";

/** Paths where a mistake is expensive: auth, money, data, infrastructure, CI. */
const SENSITIVE_PATH =
  /(^|\/)(auth|authn|authz|security|crypto|payments?|billing|migrations?|secrets?|permissions?|sessions?|infra|terraform|\.github\/workflows)(\/|$)|\.(sql|tf)$|(^|\/)Dockerfile$|(auth|token|password|session|crypto)[^/]*\.[a-z]+$/i;

const TEST_PATH = /(^|\/)(tests?|__tests__|spec|e2e)(\/|$)|\.(test|spec)\.[a-z]+$|_test\.(go|py)$/i;

const MANIFEST_PATH =
  /(^|\/)(package\.json|requirements[^/]*\.txt|go\.mod|Cargo\.toml|Gemfile|composer\.json|pom\.xml|build\.gradle(\.kts)?)$/;

const DOC_PATH = /\.(md|mdx|txt|rst)$|(^|\/)docs?\//i;

export const isTestPath = (path: string): boolean => TEST_PATH.test(path);
export const isSensitivePath = (path: string): boolean => SENSITIVE_PATH.test(path);
export const isLockfilePath = (path: string): boolean =>
  isLockfile(path) || /(^|\/)(bun\.lockb|go\.sum)$/.test(path);
export const isManifestPath = (path: string): boolean =>
  isLockfilePath(path) || MANIFEST_PATH.test(path);

/** Generated lockfile churn does not measure the amount of code a reviewer must read. */
export const reviewSize = (files: ReadonlyArray<ChangedFile>) => {
  const reviewable = files.filter((file) => !isLockfilePath(file.path));
  return {
    files: reviewable.length,
    lines: reviewable.reduce((sum, file) => sum + file.additions + file.deletions, 0),
  };
};

export interface RiskInput {
  readonly files: ReadonlyArray<ChangedFile>;
  readonly findings: ReadonlyArray<PreparedFinding>;
  readonly secrets: number;
  /** Dependency and supply-chain findings; `blocking` ones block the merge. */
  readonly dependencyFindings: ReadonlyArray<{ readonly blocking: boolean }>;
  /** Code that imports or calls the changed code (from the code graph). */
  readonly dependents: number;
  /** True when parsed dependencies actually changed; falls back to manifest path matching when omitted. */
  readonly dependenciesChanged?: boolean | undefined;
}

export interface MergeRisk {
  readonly level: RiskLevel;
  readonly score: number;
  /** Plain-language reasons, most important first. */
  readonly factors: ReadonlyArray<string>;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * Pure: how risky merging this change is, from what could break (sensitive paths, blast
 * radius), how hard it is to review (size, missing tests), and what the review found.
 */
export const assessMergeRisk = (input: RiskInput): MergeRisk => {
  const factors: Array<readonly [number, string]> = [];
  const visible = input.findings.filter((finding) => finding.placement !== "suppressed");
  const blockers = visible.filter(isBlocking);
  if (blockers.length > 0) {
    factors.push([4, `${plural(blockers.length, "blocking finding")} open`]);
  }
  const serious = visible.filter(
    (finding) => !isBlocking(finding) && SEVERITY_RANK[finding.severity] >= SEVERITY_RANK.high,
  );
  if (serious.length > 0) {
    factors.push([Math.min(2, serious.length), plural(serious.length, "high-severity finding")]);
  }
  if (input.secrets > 0) {
    factors.push([4, `${plural(input.secrets, "possible secret")} in the diff`]);
  }
  const dependencyBlockers = input.dependencyFindings.filter((finding) => finding.blocking).length;
  if (dependencyBlockers > 0) {
    factors.push([4, plural(dependencyBlockers, "blocking dependency issue")]);
  } else if (input.dependencyFindings.length > 0) {
    factors.push([1, plural(input.dependencyFindings.length, "dependency warning")]);
  }
  const sensitive = input.files.filter((file) => isSensitivePath(file.path));
  if (sensitive.length > 0) {
    const shown = sensitive.slice(0, 3).map((file) => `\`${file.path}\``);
    factors.push([
      2,
      `touches sensitive code: ${shown.join(", ")}${sensitive.length > 3 ? ` and ${sensitive.length - 3} more` : ""}`,
    ]);
  }
  if (input.dependents >= 20) {
    factors.push([2, `${input.dependents} places depend on the changed code`]);
  } else if (input.dependents >= 5) {
    factors.push([1, `${input.dependents} places depend on the changed code`]);
  }
  const changed = reviewSize(input.files).lines;
  if (changed > 1_000) {
    factors.push([3, `large change (${changed} lines)`]);
  } else if (changed > 400) {
    factors.push([2, `sizable change (${changed} lines)`]);
  } else if (changed > 100) {
    factors.push([1, `${changed} changed lines`]);
  }
  const source = input.files.filter(
    (file) => !isTestPath(file.path) && !DOC_PATH.test(file.path) && !isManifestPath(file.path),
  );
  const sourceLines = source.reduce((sum, file) => sum + file.additions, 0);
  if (sourceLines >= 50 && !input.files.some((file) => isTestPath(file.path))) {
    factors.push([1, "code changed without test changes"]);
  }
  if (input.dependenciesChanged === true) {
    factors.push([1, "changes dependencies"]);
  } else if (
    input.dependenciesChanged === undefined &&
    input.files.some((file) => isManifestPath(file.path))
  ) {
    factors.push([1, "touches dependency files"]);
  }
  const score = factors.reduce((sum, [points]) => sum + points, 0);
  return {
    level: score >= 6 ? "high" : score >= 3 ? "medium" : "low",
    score,
    factors: factors.toSorted((left, right) => right[0] - left[0]).map(([, text]) => text),
  };
};

const RISK_RANK: Readonly<Record<RiskLevel, number>> = { low: 0, medium: 1, high: 2 };

/** Pure: case-insensitive login match where `*` is the only wildcard (`*[bot]`). */
export const matchesLogin = (pattern: string, login: string): boolean =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((part) => part.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`))
      .join(".*")}$`,
    "i",
  ).test(login);

export interface ApprovalDecision {
  readonly mode: ApprovalSettings["mode"];
  /** True when the policy passed (in `shadow` mode: would have approved). */
  readonly eligible: boolean;
  /** True only when cucabot actually approves (`on` and eligible). */
  readonly approve: boolean;
  /** Why the policy did not pass; empty when eligible. */
  readonly reasons: ReadonlyArray<string>;
}

export interface ApprovalInput {
  readonly settings: ApprovalSettings;
  readonly verdict: Verdict;
  readonly risk: MergeRisk;
  readonly findings: ReadonlyArray<PreparedFinding>;
  /** Findings from earlier reviews that are still open after this one's fixed check. */
  readonly priorOpen: ReadonlyArray<{ readonly severity: string; readonly blocker: boolean }>;
  readonly files: ReadonlyArray<ChangedFile>;
  /** Files the review limits left out. Any at all prevents approval. */
  readonly unreviewedFiles: number;
  readonly author: string;
}

/** Severity rank of a stored finding; an unknown severity ranks highest. */
const storedRank = (severity: string): number =>
  Object.entries(SEVERITY_RANK).find(([key]) => key === severity)?.[1] ?? Number.POSITIVE_INFINITY;

/** Pure: whether the approval policy lets cucabot approve this pull request. */
export const decideApproval = (input: ApprovalInput): ApprovalDecision => {
  const { settings } = input;
  const reasons: Array<string> = [];
  if (input.verdict !== "ready_to_merge") {
    reasons.push("the review found changes to make");
  }
  if (input.unreviewedFiles > 0) {
    reasons.push(unreviewedFilesLabel(input.unreviewedFiles));
  }
  if (RISK_RANK[input.risk.level] > RISK_RANK[settings.maxRisk]) {
    reasons.push(`merge risk is ${input.risk.level} (policy allows ${settings.maxRisk})`);
  }
  const severe = input.findings.filter(
    (finding) =>
      finding.placement !== "suppressed" &&
      SEVERITY_RANK[finding.severity] >= SEVERITY_RANK[settings.minBlockingSeverity],
  );
  if (severe.length > 0) {
    reasons.push(`${plural(severe.length, "finding")} at ${settings.minBlockingSeverity} or above`);
  }
  const unresolved = input.priorOpen.filter(
    (finding) =>
      finding.blocker ||
      storedRank(finding.severity) >= SEVERITY_RANK[settings.minBlockingSeverity],
  );
  if (unresolved.length > 0) {
    reasons.push(
      `${plural(unresolved.length, "earlier finding")} at ${settings.minBlockingSeverity} or above still open`,
    );
  }
  const protectedPaths = input.files
    .map((file) => file.path)
    .filter((path) => settings.neverApprovePaths.some((glob) => matchesGlob(glob, path)));
  if (protectedPaths.length > 0) {
    reasons.push(
      `changes paths that always need a person: ${protectedPaths
        .slice(0, 3)
        .map((path) => `\`${path}\``)
        .join(", ")}`,
    );
  }
  if (settings.neverApproveAuthors.some((pattern) => matchesLogin(pattern, input.author))) {
    reasons.push(`PRs by \`${input.author}\` always need a person`);
  }
  const changed = input.files.reduce((sum, file) => sum + file.additions + file.deletions, 0);
  if (settings.maxChangedLines > 0 && changed > settings.maxChangedLines) {
    reasons.push(`${changed} changed lines (policy allows ${settings.maxChangedLines})`);
  }
  const eligible = reasons.length === 0;
  return {
    mode: settings.mode,
    eligible,
    approve: settings.mode === "on" && eligible,
    reasons,
  };
};
