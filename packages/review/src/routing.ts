/** Pure routing helpers: size and risk labels, split suggestions, reviewer ranking. */
import { matchesGlob } from "@cucabot/core";
import type { RiskLevel } from "@cucabot/config";
import type { ChangedFile } from "@cucabot/github";
import { isLockfilePath } from "./policy.ts";

export interface RoutingLabel {
  readonly name: string;
  readonly color: string;
  readonly description: string;
}

const LARGEST: readonly [number, string, string] = [Number.POSITIVE_INFINITY, "XL", "e99695"];

const SIZES: ReadonlyArray<readonly [number, string, string]> = [
  [9, "XS", "c2e0c6"],
  [49, "S", "a2eeef"],
  [249, "M", "fef2c0"],
  [999, "L", "f9d0c4"],
  LARGEST,
];

/** Pure: `size/XS` … `size/XL` by changed lines. */
export const sizeLabel = (changedLines: number): RoutingLabel => {
  const [, size, color] = SIZES.find(([max]) => changedLines <= max) ?? LARGEST;
  return { name: `size/${size}`, color, description: "Pull request size (changed lines)" };
};

const RISK_COLORS: Readonly<Record<RiskLevel, string>> = {
  low: "0e8a16",
  medium: "fbca04",
  high: "d93f0b",
};

export const riskLabel = (level: RiskLevel): RoutingLabel => ({
  name: `risk/${level}`,
  color: RISK_COLORS[level],
  description: "Merge risk assessed by cucabot",
});

const isManagedLabel = (name: string) => /^(size|risk)\//.test(name);

/** Pure: labels to add and remove so a PR carries exactly the wanted `size/*` and `risk/*`. */
export const labelChanges = (
  current: ReadonlyArray<string>,
  wanted: ReadonlyArray<RoutingLabel>,
): { readonly add: ReadonlyArray<RoutingLabel>; readonly remove: ReadonlyArray<string> } => {
  const wantedNames = new Set(wanted.map((label) => label.name));
  return {
    add: wanted.filter((label) => !current.includes(label.name)),
    remove: current.filter((name) => isManagedLabel(name) && !wantedNames.has(name)),
  };
};

export interface SplitGroup {
  readonly area: string;
  readonly files: number;
  readonly lines: number;
}

const areaOf = (path: string): string => {
  const parts = path.split("/");
  if (parts.length === 1) {
    return "(root)";
  }
  // Monorepo packages are the natural unit: packages/api, apps/web, services/billing.
  return /^(packages|apps|services|libs|modules|crates|cmd|internal)$/.test(parts[0] ?? "") &&
    parts.length > 2
    ? `${parts[0]}/${parts[1]}`
    : (parts[0] ?? path);
};

/** Pure: the line count above which a split is suggested; `0` when the suggestion is off. */
export const splitThreshold = (settings: {
  readonly splitNudge: boolean;
  readonly splitNudgeLines: number;
}): number => (settings.splitNudge ? settings.splitNudgeLines : 0);

/**
 * Pure: how a large PR could be split, by package or top-level directory, largest first.
 * Empty when the PR is under `thresholdLines` or touches a single area.
 */
export const splitSuggestion = (
  files: ReadonlyArray<ChangedFile>,
  thresholdLines: number,
): ReadonlyArray<SplitGroup> => {
  const reviewable = files.filter((file) => !isLockfilePath(file.path));
  const total = reviewable.reduce((sum, file) => sum + file.additions + file.deletions, 0);
  if (thresholdLines === 0 || total <= thresholdLines) {
    return [];
  }
  const groups = new Map<string, { files: number; lines: number }>();
  for (const file of reviewable) {
    const area = areaOf(file.path);
    const group = groups.get(area) ?? { files: 0, lines: 0 };
    groups.set(area, {
      files: group.files + 1,
      lines: group.lines + file.additions + file.deletions,
    });
  }
  if (groups.size < 2) {
    return [];
  }
  return [...groups.entries()]
    .map(([area, group]) => ({ area, ...group }))
    .toSorted((left, right) => right.lines - left.lines);
};

export interface ReviewerSignal {
  readonly login: string;
  /** Why this person knows the code; summed into their score. */
  readonly weight: number;
  readonly reason: string;
}

export interface RankedReviewer {
  readonly login: string;
  readonly score: number;
  readonly reasons: ReadonlyArray<string>;
}

/**
 * Pure: reviewers ranked by how much they know the changed code, without the author,
 * bots, or anyone excluded.
 */
export const rankReviewers = (
  signals: ReadonlyArray<ReviewerSignal>,
  author: string,
  limit: number,
  exclude: ReadonlyArray<string> = [],
): ReadonlyArray<RankedReviewer> => {
  const skip = new Set([author, ...exclude].map((login) => login.toLowerCase()));
  const byLogin = new Map<string, { login: string; score: number; reasons: Array<string> }>();
  for (const signal of signals) {
    const key = signal.login.toLowerCase();
    if (skip.has(key) || key.endsWith("[bot]") || key === "") {
      continue;
    }
    const entry = byLogin.get(key) ?? { login: signal.login, score: 0, reasons: [] };
    entry.score += signal.weight;
    if (!entry.reasons.includes(signal.reason)) {
      entry.reasons.push(signal.reason);
    }
    byLogin.set(key, entry);
  }
  return [...byLogin.values()]
    .toSorted((left, right) => right.score - left.score || left.login.localeCompare(right.login))
    .slice(0, limit)
    .map((entry) => ({ login: entry.login, score: entry.score, reasons: entry.reasons }));
};

/** Pure: commit recency weight: a commit today counts 1, one a year ago about 0.25. */
export const recencyWeight = (commitDate: string, now: number): number => {
  const days = Math.max(0, (now - Date.parse(commitDate)) / 86_400_000);
  return Number.isFinite(days) ? 1 / (1 + days / 120) : 0;
};

export interface CodeOwnersRule {
  readonly pattern: string;
  readonly owners: ReadonlyArray<string>;
}

/** Pure: parses a CODEOWNERS file (`pattern @user @org/team email`). */
export const parseCodeOwners = (content: string): ReadonlyArray<CodeOwnersRule> =>
  content.split(/\r?\n/).flatMap((raw) => {
    const line = raw.replace(/\s#.*$/, "").trim();
    if (line === "" || line.startsWith("#")) {
      return [];
    }
    const [pattern, ...owners] = line.split(/\s+/);
    return pattern === undefined ? [] : [{ pattern, owners }];
  });

/** Pure: a CODEOWNERS pattern as a glob understood by `matchesGlob`. */
export const codeOwnersGlob = (pattern: string): string => {
  const anchored = pattern.startsWith("/");
  const body = anchored ? pattern.slice(1) : pattern;
  const directory = body.endsWith("/") ? `${body}**` : body;
  if (directory === "*") {
    return "**";
  }
  return anchored || directory.includes("/") ? directory.replace(/^\*\*\//, "**/") : directory;
};

/**
 * Pure: the owners of a path. The last matching rule wins, like on GitHub. Only user
 * handles (`@login`) are returned; teams and emails cannot be checked without more calls.
 */
export const ownersOf = (
  rules: ReadonlyArray<CodeOwnersRule>,
  path: string,
  matches: (glob: string, path: string) => boolean = matchesGlob,
): ReadonlyArray<string> => {
  const rule = rules.findLast(
    (candidate) =>
      matches(codeOwnersGlob(candidate.pattern), path) ||
      matches(`${codeOwnersGlob(candidate.pattern)}/**`, path),
  );
  return (rule?.owners ?? [])
    .filter((owner) => owner.startsWith("@") && !owner.includes("/"))
    .map((owner) => owner.slice(1));
};

export const CODEOWNERS_PATHS = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"] as const;

export interface RoutingCommentInput {
  readonly reviewers: ReadonlyArray<RankedReviewer>;
  /** Reviewers GitHub accepted as requested reviewers (assign mode). */
  readonly assigned: ReadonlyArray<string>;
  readonly split: ReadonlyArray<SplitGroup>;
  readonly changedLines: number;
}

/**
 * Pure: the routing comment. Suggested reviewers are written as code so the comment
 * does not ping them; assigned reviewers already got a review request from GitHub.
 */
export const renderRoutingComment = (input: RoutingCommentInput): string | null => {
  const sections: Array<string> = [];
  if (input.reviewers.length > 0) {
    const assigned = new Set(input.assigned.map((login) => login.toLowerCase()));
    sections.push(
      [
        input.assigned.length > 0 ? "### 👥 Reviewers requested" : "### 👥 Suggested reviewers",
        ...input.reviewers.map(
          (reviewer) =>
            `- \`@${reviewer.login}\`${assigned.has(reviewer.login.toLowerCase()) ? " (requested)" : ""} — ${reviewer.reasons.slice(0, 3).join("; ")}`,
        ),
      ].join("\n"),
    );
  }
  if (input.split.length > 1) {
    sections.push(
      [
        `### ✂️ Consider splitting this pull request (${input.changedLines.toLocaleString("en-US")} changed lines)`,
        "Smaller pull requests get faster, more careful reviews. These areas could ship separately:",
        ...input.split.map(
          (group) =>
            `- \`${group.area}\` — ${group.files} file${group.files === 1 ? "" : "s"}, ${group.lines.toLocaleString("en-US")} lines`,
        ),
      ].join("\n"),
    );
  }
  return sections.length === 0 ? null : sections.join("\n\n");
};
