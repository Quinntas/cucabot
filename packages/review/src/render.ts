import { type CheckRunAnnotation, type DraftReviewComment, withMarker } from "@cucabot/github";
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
  readonly reviewFixer?: boolean;
}

const escapeTableCell = (text: string): string =>
  text.replaceAll("|", "\\|").replaceAll("\n", " ").trim();

const formatLocation = (
  path: string,
  line: number,
  endLine: number | null,
  repoUrl?: string,
  headSha?: string,
): string => {
  const label =
    endLine !== null && endLine > line ? `${path}:${line}-${endLine}` : `${path}:${line}`;
  if (repoUrl === undefined || headSha === undefined) {
    return `\`${label}\``;
  }
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const anchor = endLine !== null && endLine > line ? `L${line}-L${endLine}` : `L${line}`;
  return `[\`${label}\`](${repoUrl.replace(/\/+$/, "")}/blob/${headSha}/${encodedPath}#${anchor})`;
};

/** Pure: copy-pasteable prompt for AI coding agents (Cursor, Claude Code, Codex, T3 Code). */
export const buildAgentPrompt = (finding: PreparedFinding): string => {
  const span =
    finding.endLine !== null && finding.endLine > finding.line
      ? `lines ${finding.line}-${finding.endLine}`
      : `line ${finding.line}`;
  const lines = [
    `Fix the following ${finding.severity} ${finding.category} issue in \`${finding.path}\` (${span}):`,
    "",
    `Issue: ${finding.title}`,
    `Details: ${finding.explanation}`,
    ...(finding.impact !== "" ? [`Impact: ${finding.impact}`] : []),
    ...(finding.suggestion !== null && finding.suggestion.trim() !== ""
      ? ["", "Suggested change:", "```", finding.suggestion, "```"]
      : []),
    "",
    "Keep the fix minimal, preserve existing behavior and code style, and verify with tests.",
  ];
  return lines.join("\n");
};

/** Pure: the finding as stored on a review run's `details.findings` for the dashboard. */
export const storedFindingDetail = (finding: PreparedFinding, commentId: number | null = null) => ({
  fingerprint: finding.fingerprint,
  path: finding.path,
  line: finding.line,
  endLine: finding.endLine,
  severity: finding.severity,
  category: finding.category,
  blocker: finding.blocker,
  confidence: finding.confidence,
  title: finding.title,
  explanation: finding.explanation,
  impact: finding.impact,
  suggestion: finding.suggestion,
  diffSnippet: finding.diffSnippet ?? null,
  agentPrompt: buildAgentPrompt(finding),
  placement: finding.placement,
  commentId,
});

/** Pure: markdown body of an inline review comment (scannable priority-first layout). */
export const renderComment = (finding: PreparedFinding, options: RenderOptions): string => {
  const headerTags = [
    isBlocking(finding) ? "🔴 **Blocker**" : SEVERITY_LABEL[finding.severity],
    `\`${finding.category}\``,
  ].join(" · ");
  const impact =
    finding.impact.trim() !== "" &&
    finding.impact.trim().toLowerCase() !== finding.explanation.trim().toLowerCase()
      ? `\n\n**Why it matters:** ${finding.impact.trim()}`
      : "";
  const location =
    finding.placement === "outside-diff"
      ? `\n\n📍 Location: \`${finding.path}:${finding.line}\``
      : "";
  const suggestion =
    options.codeSuggestions && finding.placement === "inline" && finding.suggestion !== null
      ? `\n\n\`\`\`suggestion\n${finding.suggestion}\n\`\`\``
      : "";
  const promptText = buildAgentPrompt(finding);
  const promptFence = "`".repeat(
    Array.from(promptText.matchAll(/`{3,}/g)).reduce(
      (max, match) => Math.max(max, match[0].length + 1),
      3,
    ),
  );
  const agentPrompt = `\n\n<details>\n<summary>🤖 Prompt for AI agent</summary>\n\n${promptFence}text\n${promptText}\n${promptFence}\n</details>`;
  const hints = [
    ...(options.reviewFixer === false ? [] : ['Reply `"fix this"` to commit a fix']),
    "👎 to dismiss",
    "reply to discuss",
  ].join(" · ");
  return withMarker(
    `finding:${finding.fingerprint}`,
    `${headerTags}\n\n**${finding.title}**\n\n${finding.explanation}${impact}${location}${suggestion}${agentPrompt}\n\n<sub>${hints}</sub>`,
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
  readonly repoUrl?: string;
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

const findingsTable = (
  items: ReadonlyArray<PreparedFinding>,
  repoUrl?: string,
  headSha?: string,
): string => {
  if (items.length === 0) {
    return "";
  }
  const rows = items.map(
    (finding) =>
      `| ${SEVERITY_LABEL[finding.severity]} | ${formatLocation(finding.path, finding.line, finding.endLine, repoUrl, headSha)} | **${escapeTableCell(finding.title)}** | \`${finding.category}\` |`,
  );
  return ["| Severity | Location | Issue | Category |", "| --- | --- | --- | --- |", ...rows].join(
    "\n",
  );
};

/** Pure: builds GitHub Check Run output (markdown summary + up to 50 annotations). */
export const buildCheckRunOutput = (input: {
  readonly verdict: Verdict;
  readonly findings: ReadonlyArray<PreparedFinding>;
  readonly secrets: ReadonlyArray<SecretFinding>;
  readonly reviewedFiles: number;
  readonly detailsUrl?: string;
}): {
  readonly title: string;
  readonly summary: string;
  readonly text: string;
  readonly annotations: ReadonlyArray<CheckRunAnnotation>;
} => {
  const visible = input.findings.filter((finding) => finding.placement !== "suppressed");
  const blockers = visible.filter(isBlocking);
  const title =
    input.verdict === "ready_to_merge"
      ? "Ready to merge"
      : blockers.length > 0
        ? `Needs changes (${blockers.length} blocker${blockers.length === 1 ? "" : "s"})`
        : `Needs changes (${input.secrets.length} secret${input.secrets.length === 1 ? "" : "s"})`;
  const summaryParts = [
    `Reviewed ${input.reviewedFiles} file${input.reviewedFiles === 1 ? "" : "s"}`,
    `${visible.length} finding${visible.length === 1 ? "" : "s"}`,
    ...(input.secrets.length > 0 ? [`${input.secrets.length} potential secret(s)`] : []),
    ...(input.detailsUrl === undefined ? [] : [`[View details](${input.detailsUrl})`]),
  ];
  const textParts = [
    blockers.length > 0 ? `### Blocking issues\n${findingsTable(blockers)}` : "",
    visible.length > blockers.length
      ? `### Other findings\n${findingsTable(visible.filter((f) => !isBlocking(f)))}`
      : "",
    input.secrets.length > 0
      ? `### Possible secrets\n${input.secrets.map((s) => `- \`${s.path}:${s.line}\` — ${s.title} (\`${s.preview}\`)`).join("\n")}`
      : "",
  ].filter((part) => part !== "");

  const secretAnnotations: ReadonlyArray<CheckRunAnnotation> = input.secrets.map((secret) => ({
    path: secret.path,
    startLine: Math.max(1, secret.line),
    endLine: Math.max(1, secret.line),
    level: "failure",
    title: `Secret detected: ${secret.title}`,
    message: `Potential credential detected (${secret.preview}). Remove and rotate immediately.`,
  }));

  const findingAnnotations: ReadonlyArray<CheckRunAnnotation> = visible.map((finding) => ({
    path: finding.path,
    startLine: Math.max(1, finding.line),
    endLine: Math.max(1, finding.line, finding.endLine ?? finding.line),
    level: isBlocking(finding)
      ? "failure"
      : finding.severity === "high" || finding.severity === "medium"
        ? "warning"
        : "notice",
    title: `${finding.category}: ${finding.title}`,
    message:
      finding.impact !== ""
        ? `${finding.explanation}\n\nWhy it matters: ${finding.impact}`
        : finding.explanation,
  }));

  return {
    title,
    summary: summaryParts.join(" · "),
    text: textParts.join("\n\n"),
    annotations: [...secretAnnotations, ...findingAnnotations].slice(0, 50),
  };
};

/** Pure: the top-level review body styled for instant scannability. */
export const renderReviewBody = (input: ReviewBodyInput): string => {
  const visible = input.findings.filter((finding) => finding.placement !== "suppressed");
  const blockers = visible.filter(isBlocking);
  const nonBlockersInline = visible.filter(
    (finding) =>
      !isBlocking(finding) && (finding.placement === "inline" || finding.anchorLine !== undefined),
  );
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

  const blockersTableSection =
    blockers.length === 0
      ? ""
      : `### 🚨 Must fix before merge (${blockers.length})\n${findingsTable(blockers, input.repoUrl, input.headSha)}`;

  const otherFindingsSection =
    nonBlockersInline.length === 0
      ? ""
      : `<details>\n<summary>💡 Findings at a glance (${nonBlockersInline.length})</summary>\n\n${findingsTable(nonBlockersInline, input.repoUrl, input.headSha)}\n</details>`;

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
    blockersTableSection,
    otherFindingsSection,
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
