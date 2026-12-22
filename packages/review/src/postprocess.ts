import type { ReviewSettings, Sensitivity } from "@cucabot/config";
import { similarity } from "@cucabot/core";
import { type ChangedFile, commentableLines } from "@cucabot/github";
import {
  type CandidateFinding,
  evidenceRank,
  findingFingerprint,
  legacyFindingFingerprint,
  matchesPriorFinding,
  type PreparedFinding,
  type PriorFindingSummary,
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
  if (finding.evidence === "speculative" && sensitivity !== "high") {
    return false;
  }
  return (
    clamp(finding.confidence) >= threshold.minConfidence &&
    (important || SEVERITY_RANK[finding.severity] >= SEVERITY_RANK[threshold.minSeverity]) &&
    (threshold.allowStyle || finding.category !== "style")
  );
};

const CANDIDATE_MIN_CONFIDENCE = 0.2;

/**
 * Pure: whether a raw finding is worth a second look. Looser than `passesThreshold`, because
 * verification can raise the confidence, evidence, or severity of a real bug the first pass
 * was unsure about. `postProcess` still applies the full threshold before anything is posted.
 */
export const worthVerifying = (finding: ReviewFinding, sensitivity: Sensitivity): boolean => {
  const threshold = THRESHOLDS[sensitivity];
  return (
    clamp(finding.confidence) >= CANDIDATE_MIN_CONFIDENCE &&
    (finding.blocker ||
      finding.category === "security" ||
      SEVERITY_RANK[finding.severity] >= SEVERITY_RANK[threshold.minSeverity] - 1) &&
    (threshold.allowStyle || finding.category !== "style")
  );
};

const isDuplicate = (left: ReviewFinding, right: ReviewFinding) =>
  left.path === right.path &&
  Math.abs(left.line - right.line) <= 3 &&
  (left.category === right.category || similarity(left.title, right.title) >= 0.45);

const score = (finding: ReviewFinding) =>
  SEVERITY_RANK[finding.severity] * 2 + (finding.blocker ? 3 : 0) + clamp(finding.confidence);

/** Pure: removes near-duplicates, keeping the highest-scoring instance. */
export const dedupe = <F extends ReviewFinding>(findings: ReadonlyArray<F>): ReadonlyArray<F> =>
  findings
    .toSorted((left, right) => score(right) - score(left))
    .reduce<ReadonlyArray<F>>(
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

/** Pure: true when every line in `start..end` exists on the new side of the SAME diff hunk. */
export const isSpanInSingleHunk = (file: ChangedFile, start: number, end: number): boolean => {
  if (end < start) {
    return false;
  }
  return file.hunks.some((hunk) => {
    const newLines = new Set(
      hunk.lines.flatMap((line) => (line.newLine === undefined ? [] : [line.newLine])),
    );
    for (let current = start; current <= end; current++) {
      if (!newLines.has(current)) {
        return false;
      }
    }
    return true;
  });
};

/** Pure: short numbered diff excerpt around `targetLine` for dashboard display. */
export const extractDiffSnippet = (file: ChangedFile, targetLine: number, radius = 3): string => {
  for (const hunk of file.hunks) {
    const index = hunk.lines.findIndex((line) => line.newLine === targetLine);
    if (index === -1) {
      continue;
    }
    const start = Math.max(0, index - radius);
    const end = Math.min(hunk.lines.length, index + radius + 1);
    return hunk.lines
      .slice(start, end)
      .map((line) => {
        const marker = line.kind === "add" ? "+" : line.kind === "delete" ? "-" : " ";
        const num = line.newLine === undefined ? "    " : String(line.newLine).padStart(4);
        return `${num} ${marker}${line.content}`;
      })
      .join("\n");
  }
  return "";
};

export interface PostProcessInput {
  readonly findings: ReadonlyArray<CandidateFinding>;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly settings: ReviewSettings;
  /** Fingerprints the team dismissed (👎 or dashboard dismiss) — never raised again. */
  readonly dismissed: ReadonlySet<string>;
  /** Fingerprints already raised on this PR; suppressed when `suppressRepeated` is on. */
  readonly previouslyRaised: ReadonlySet<string>;
  /** Optional full prior findings for semantic repeat matching despite minor title drift. */
  readonly priorFindings?: ReadonlyArray<PriorFindingSummary>;
}

const ANCHOR_RADIUS = 3;

/**
 * Pure: a blocker needs evidence at least as strong as `blockingEvidence`. Weaker ones are
 * kept as regular findings (critical becomes high) so a guess never blocks a merge.
 */
export const applyEvidenceGate = <F extends ReviewFinding>(
  finding: F,
  blockingEvidence: ReviewSettings["blockingEvidence"],
): F =>
  evidenceRank(finding.evidence) <= evidenceRank(blockingEvidence) ||
  (!finding.blocker && finding.severity !== "critical")
    ? finding
    : {
        ...finding,
        blocker: false,
        severity: finding.severity === "critical" ? "high" : finding.severity,
      };

/**
 * Pure: filters by sensitivity and muted categories (blockers, security and critical findings
 * always pass), drops dismissed issues, de-duplicates, validates
 * spans & suggestions so shifted anchors never corrupt code, anchors every finding
 * to a line GitHub accepts, and caps inline comments at `maxComments`.
 */
export const postProcess = (input: PostProcessInput): ReadonlyArray<PreparedFinding> => {
  const fileIndex = new Map(input.files.map((file) => [file.path, file]));
  const lineIndex = new Map(input.files.map((file) => [file.path, commentableLines(file)]));
  const prior = input.priorFindings ?? [];
  const prepared = dedupe(
    input.findings
      .map((finding) => applyEvidenceGate(finding, input.settings.blockingEvidence))
      .filter((finding) => lineIndex.has(finding.path))
      .filter((finding) => passesThreshold(finding, input.settings.sensitivity))
      .filter(
        (finding) =>
          finding.blocker ||
          finding.category === "security" ||
          finding.severity === "critical" ||
          !input.settings.mutedCategories.includes(finding.category),
      ),
  ).flatMap(({ repeatOf, ...finding }): ReadonlyArray<PreparedFinding> => {
    const id = findingFingerprint(finding);
    const legacyId = legacyFindingFingerprint(finding);
    if (input.dismissed.has(id) || input.dismissed.has(legacyId)) {
      return [];
    }
    const file = fileIndex.get(finding.path);
    const lines = lineIndex.get(finding.path) ?? new Set<number>();
    const exact = nearestLine(lines, finding.line, ANCHOR_RADIUS);

    // Clamp/validate endLine against a single hunk so GitHub never rejects multi-line spans with 422.
    const rawEnd = finding.endLine;
    const validMultiLine =
      file !== undefined &&
      exact !== undefined &&
      rawEnd !== null &&
      rawEnd > exact &&
      isSpanInSingleHunk(file, exact, rawEnd);
    const safeEndLine = validMultiLine ? rawEnd : null;

    // Only keep a GitHub ```suggestion block when the anchor did NOT shift off finding.line
    // and the full target span is commentable inside a single hunk (prevents corrupting lines).
    const spanEnd = safeEndLine ?? finding.line;
    const suggestionSafe =
      finding.suggestion !== null &&
      exact !== undefined &&
      exact === finding.line &&
      file !== undefined &&
      isSpanInSingleHunk(file, finding.line, spanEnd) &&
      (rawEnd === null || rawEnd === finding.line || validMultiLine);
    const safeSuggestion = suggestionSafe ? finding.suggestion : null;

    const snippet =
      file !== undefined && exact !== undefined ? extractDiffSnippet(file, exact) : "";
    const normalized: ReviewFinding = {
      ...finding,
      endLine: safeEndLine,
      suggestion: safeSuggestion,
    };

    // A repeat only the model recognised never hides a blocker: showing it twice is safer.
    const judgedRepeat =
      finding.blocker || finding.severity === "critical"
        ? undefined
        : prior.find((item) => item.fingerprint === repeatOf);
    const matchedPrior =
      prior.find(
        (item) => matchesPriorFinding(finding, item, id) || item.fingerprint === legacyId,
      ) ?? judgedRepeat;
    const repeated =
      input.settings.suppressRepeated &&
      (input.previouslyRaised.has(id) ||
        input.previouslyRaised.has(legacyId) ||
        matchedPrior !== undefined);
    if (repeated) {
      return [
        {
          ...normalized,
          fingerprint:
            matchedPrior?.fingerprint ?? (input.previouslyRaised.has(legacyId) ? legacyId : id),
          placement: "suppressed",
          anchorLine: exact,
          ...(snippet === "" ? {} : { diffSnippet: snippet }),
        },
      ];
    }
    if (exact !== undefined) {
      return [
        {
          ...normalized,
          fingerprint: id,
          placement: "inline",
          anchorLine: exact,
          ...(snippet === "" ? {} : { diffSnippet: snippet }),
        },
      ];
    }
    const fallback = input.settings.outsideDiffComments
      ? [...lines].toSorted((a, b) => a - b)[0]
      : undefined;
    return [
      {
        ...normalized,
        fingerprint: id,
        placement: "outside-diff",
        anchorLine: fallback,
        ...(snippet === "" ? {} : { diffSnippet: snippet }),
      },
    ];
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
