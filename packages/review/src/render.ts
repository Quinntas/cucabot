import { type DraftReviewComment, withMarker } from "@cucabot/github";
import type { SecretFinding } from "@cucabot/security";
import type { PreparedFinding, Severity } from "./finding.ts";
import type { OmitReason, OmittedFile } from "./plan.ts";
import { isBlocking, type Verdict } from "./verdict.ts";

const SEVERITY_LABEL: Readonly<Record<Severity, string>> = {
  critical: "🔴 Critical",
  high: "🟠 High",
  medium: "🟡 Medium",
  low: "🔵 Low",
  info: "⚪ Info",
};

const REREVIEW_CHECKBOX = "- [ ] 🔁 re-review this PR";

export interface RenderOptions {
  readonly codeSuggestions: boolean;
}

/** Pure: markdown body of an inline review comment (clean, scannable Optibot style). */
export const renderComment = (finding: PreparedFinding, options: RenderOptions): string => {
  const location =
    finding.placement === "outside-diff"
      ? `\n\n📍 Location: \`${finding.path}:${finding.line}\``
      : "";
  const suggestion =
    options.codeSuggestions && finding.placement === "inline" && finding.suggestion !== null
      ? `\n\n\`\`\`suggestion\n${finding.suggestion}\n\`\`\``
      : "";
  const tags = [
    SEVERITY_LABEL[finding.severity],
    finding.category,
    ...(isBlocking(finding) ? ["**Blocker**"] : []),
  ].join(" · ");
  return withMarker(
    `finding:${finding.fingerprint}`,
    `**${finding.title}**\n\n${finding.explanation}${location}${suggestion}\n\n<sub>${tags}</sub>`,
  );
};

/** Pure: inline comments GitHub will accept (anchored inline or outside-diff findings). */
export const draftComments = (
  findings: ReadonlyArray<PreparedFinding>,
  options: RenderOptions,
): ReadonlyArray<DraftReviewComment> =>
  findings.flatMap((finding): ReadonlyArray<DraftReviewComment> => {
    if (
      finding.placement === "suppressed" ||
      finding.placement === "overflow" ||
      finding.anchorLine === undefined
    ) {
      return [];
    }
    const endLine = finding.endLine ?? finding.anchorLine;
    const multiLine = finding.placement === "inline" && endLine > finding.anchorLine;
    return [
      {
        path: finding.path,
        line: multiLine ? endLine : finding.anchorLine,
        ...(multiLine ? { startLine: finding.anchorLine } : {}),
        body: renderComment(finding, options),
      },
    ];
  });

export interface ReviewBodyInput {
  readonly verdict: Verdict;
  readonly findings: ReadonlyArray<PreparedFinding>;
  readonly secrets: ReadonlyArray<SecretFinding>;
  readonly reviewedFiles: number;
  readonly incremental: boolean;
  readonly guidelineFooter: ReadonlyArray<string>;
  readonly extraSections: ReadonlyArray<string>;
  readonly model: string;
  readonly headSha?: string;
  readonly durationMillis?: number;
  readonly resolvedTitles?: ReadonlyArray<string>;
  readonly detailsUrl?: string;
  /** Files left out by the review limits. */
  readonly omittedFiles?: ReadonlyArray<OmittedFile>;
}

const OMIT_LABEL: Readonly<Record<OmitReason, string>> = {
  "max-files": "file limit",
  "max-file-lines": "too large",
  "max-total-lines": "line budget",
};

const formatDuration = (millis: number | undefined): string => {
  if (millis === undefined || millis < 1000) {
    return "less than a second";
  }
  const seconds = Math.round(millis / 1000);
  if (seconds < 60) {
    return `${seconds} second${seconds === 1 ? "" : "s"}`;
  }
  const minutes = Math.round(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
};

const countBy = (findings: ReadonlyArray<PreparedFinding>) =>
  (["critical", "high", "medium", "low", "info"] as const)
    .map(
      (severity) =>
        [severity, findings.filter((finding) => finding.severity === severity).length] as const,
    )
    .filter(([, count]) => count > 0)
    .map(([severity, count]) => `${SEVERITY_LABEL[severity]}: ${count}`)
    .join(" · ");

const collapsible = (summary: string, lines: ReadonlyArray<string>) =>
  lines.length === 0
    ? ""
    : `<details>\n<summary>${summary}</summary>\n\n${lines.join("\n")}\n</details>`;

/** Pure: the top-level review body styled cleanly after Optibot. */
export const renderReviewBody = (input: ReviewBodyInput): string => {
  const visible = input.findings.filter((finding) => finding.placement !== "suppressed");
  const blockers = visible.filter(isBlocking);
  const outside = input.findings.filter(
    (finding) => finding.placement === "outside-diff" && finding.anchorLine === undefined,
  );
  const suppressed = input.findings.filter((finding) => finding.placement === "suppressed");
  const overflow = input.findings.filter((finding) => finding.placement === "overflow");
  const omitted = input.omittedFiles ?? [];
  const resolved = input.resolvedTitles ?? [];

  const statusLine =
    input.verdict === "ready_to_merge"
      ? "**Status:** Code Looks Good 👍"
      : "**Status:** Needs Changes ⚠️";

  const summaryLine =
    input.verdict === "ready_to_merge"
      ? visible.length === 0
        ? "No blocking issues found."
        : `No blocking issues found. (${countBy(visible)})`
      : [
          blockers.length > 0
            ? `Found ${blockers.length} blocking issue${blockers.length === 1 ? "" : "s"}.`
            : "",
          input.secrets.length > 0
            ? `Detected ${input.secrets.length} potential secret${input.secrets.length === 1 ? "" : "s"}.`
            : "",
          visible.length > 0 ? countBy(visible) : "",
        ]
          .filter((part) => part !== "")
          .join(" ");

  const shortSha = input.headSha?.slice(0, 7);
  const commitScope = input.incremental
    ? `Reviewed ${input.reviewedFiles} file${input.reviewedFiles === 1 ? "" : "s"} (changes since the last review${shortSha ? `, up to \`${shortSha}\`` : ""})`
    : shortSha !== undefined
      ? `Reviewed up to \`${shortSha}\``
      : "Reviewed up to the latest commit";
  const timing =
    input.durationMillis === undefined
      ? ""
      : ` · ⏱️ Review completed in ${formatDuration(input.durationMillis)}`;
  const detailsLink =
    input.detailsUrl === undefined ? "" : ` · 🔍 [View review details](${input.detailsUrl})`;

  const sections = [
    statusLine,
    summaryLine,
    collapsible(
      `✅ Resolved since last review (${resolved.length})`,
      resolved.map((title) => `- ${title}`),
    ),
    input.secrets.length === 0
      ? ""
      : collapsible(
          `🔐 Possible secrets (${input.secrets.length})`,
          input.secrets.map(
            (secret) =>
              `- \`${secret.path}:${secret.line}\` — ${secret.title} (\`${secret.preview}\`)`,
          ),
        ),
    collapsible(
      `Findings outside the diff (${outside.length})`,
      outside.map(
        (finding) =>
          `- \`${finding.path}:${finding.line}\` — **${finding.title}**: ${finding.explanation}`,
      ),
    ),
    collapsible(
      `More findings (${overflow.length})`,
      overflow.map(
        (finding) =>
          `- \`${finding.path}:${finding.line}\` — ${SEVERITY_LABEL[finding.severity]} **${finding.title}**: ${finding.explanation}`,
      ),
    ),
    collapsible(
      `⚠️ Not reviewed: ${omitted.length} file${omitted.length === 1 ? "" : "s"} over the review limits`,
      omitted.map(
        (file) => `- \`${file.path}\` (${file.changes} lines, ${OMIT_LABEL[file.reason]})`,
      ),
    ),
    collapsible(
      `Previously raised issues (${suppressed.length})`,
      suppressed.map((finding) => `- \`${finding.path}:${finding.line}\` — ${finding.title}`),
    ),
    ...input.extraSections,
    collapsible(
      `Guidelines applied (${input.guidelineFooter.length})`,
      input.guidelineFooter.map((line) => `- ${line}`),
    ),
    `📌 ${commitScope}${timing}${detailsLink}`,
    REREVIEW_CHECKBOX,
  ];
  return withMarker("review", sections.filter((section) => section !== "").join("\n\n"));
};
