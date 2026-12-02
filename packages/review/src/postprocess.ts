import type { ReviewSettings, Sensitivity } from "@cucabot/config";
import { similarity } from "@cucabot/core";
import { type ChangedFile, commentableLines } from "@cucabot/github";
import {
  findingFingerprint,
  type PreparedFinding,
  type ReviewFinding,
  SEVERITY_RANK,
  type Severity,
} from "./finding.ts";

interface Threshold {
  readonly minSeverity: Severity;
  readonly minConfidence: number;
  readonly allowStyle: boolean;
}

export const THRESHOLDS: Readonly<Record<Sensitivity, Threshold>> = {
  low: { minSeverity: "high", minConfidence: 0.7, allowStyle: false },
  medium: { minSeverity: "medium", minConfidence: 0.5, allowStyle: false },
  high: { minSeverity: "info", minConfidence: 0.35, allowStyle: true },
};

const clamp = (value: number) => Math.min(1, Math.max(0, value));

export const passesThreshold = (finding: ReviewFinding, sensitivity: Sensitivity): boolean => {
  const threshold = THRESHOLDS[sensitivity];
  const important = finding.blocker || finding.category === "security";
  return (
    clamp(finding.confidence) >= threshold.minConfidence &&
    (important || SEVERITY_RANK[finding.severity] >= SEVERITY_RANK[threshold.minSeverity]) &&
    (threshold.allowStyle || finding.category !== "style")
  );
};

const isDuplicate = (left: ReviewFinding, right: ReviewFinding) =>
  left.path === right.path &&
  Math.abs(left.line - right.line) <= 2 &&
  (left.category === right.category || similarity(left.title, right.title) >= 0.5);

const score = (finding: ReviewFinding) =>
  SEVERITY_RANK[finding.severity] * 2 + (finding.blocker ? 3 : 0) + clamp(finding.confidence);

/** Pure: removes near-duplicates, keeping the highest-scoring instance. */
export const dedupe = (findings: ReadonlyArray<ReviewFinding>): ReadonlyArray<ReviewFinding> =>
  findings
    .toSorted((left, right) => score(right) - score(left))
    .reduce<ReadonlyArray<ReviewFinding>>(
      (kept, finding) =>
        kept.some((other) => isDuplicate(other, finding)) ? kept : kept.concat(finding),
      [],
    );

/** Nearest commentable line within `radius`, preferring the exact line. */
export const nearestLine = (
  lines: ReadonlySet<number>,
  line: number,
  radius: number,
): number | undefined =>
  Array.from(
    { length: radius * 2 + 1 },
    (_, index) => line + (index % 2 === 0 ? index / 2 : -(index + 1) / 2),
  ).find((candidate) => lines.has(candidate));

export interface PostProcessInput {
  readonly findings: ReadonlyArray<ReviewFinding>;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly settings: ReviewSettings;
  /** Fingerprints the team dismissed (resolved thread or 👎) — never raised again. */
  readonly dismissed: ReadonlySet<string>;
  /** Fingerprints already raised on this PR; suppressed when `suppressRepeated` is on. */
  readonly previouslyRaised: ReadonlySet<string>;
}

const ANCHOR_RADIUS = 3;

/**
 * Pure: filters by sensitivity, drops dismissed issues, de-duplicates, anchors
 * every finding to a line GitHub accepts and caps inline comments at
 * `maxComments` (highest priority first; the rest become `overflow`).
 */
export const postProcess = (input: PostProcessInput): ReadonlyArray<PreparedFinding> => {
  const lineIndex = new Map(input.files.map((file) => [file.path, commentableLines(file)]));
  const prepared = dedupe(
    input.findings
      .filter((finding) => lineIndex.has(finding.path))
      .filter((finding) => passesThreshold(finding, input.settings.sensitivity)),
  ).flatMap((finding): ReadonlyArray<PreparedFinding> => {
    const id = findingFingerprint(finding);
    if (input.dismissed.has(id)) {
      return [];
    }
    const lines = lineIndex.get(finding.path) ?? new Set<number>();
    const exact = nearestLine(lines, finding.line, ANCHOR_RADIUS);
    const repeated = input.settings.suppressRepeated && input.previouslyRaised.has(id);
    if (repeated) {
      return [{ ...finding, fingerprint: id, placement: "suppressed", anchorLine: exact }];
    }
    if (exact !== undefined) {
      return [{ ...finding, fingerprint: id, placement: "inline", anchorLine: exact }];
    }
    const fallback = input.settings.outsideDiffComments
      ? [...lines].toSorted((a, b) => a - b)[0]
      : undefined;
    return [{ ...finding, fingerprint: id, placement: "outside-diff", anchorLine: fallback }];
  });
  const inline = prepared
    .filter((finding) => finding.placement === "inline")
    .toSorted((left, right) => score(right) - score(left));
  const cap = input.settings.maxComments === 0 ? inline.length : input.settings.maxComments;
  const overflow = inline
    .slice(cap)
    .map((finding): PreparedFinding => ({ ...finding, placement: "overflow" }));
  return [
    ...inline.slice(0, cap),
    ...overflow,
    ...prepared.filter((finding) => finding.placement !== "inline"),
  ];
};
