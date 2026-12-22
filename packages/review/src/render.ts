import type { Evidence } from "@cucabot/config";
import {
  isPartlyReviewed,
  onlyMissingDiffs,
  reviewStatusLabel,
  unreviewedFilesLabel,
} from "@cucabot/contract";
import { type CheckRunAnnotation, type DraftReviewComment, withMarker } from "@cucabot/github";
import type { DependencyFinding, SecretFinding } from "@cucabot/security";
import type { PreparedFinding, Severity } from "./finding.ts";
import type { OmitReason, OmittedFile } from "./plan.ts";
import type { ApprovalDecision, MergeRisk } from "./policy.ts";
import { isBlocking, type Verdict } from "./verdict.ts";

const SEVERITY_LABEL: Readonly<Record<Severity, string>> = {
  critical: "🔴 Critical",
  high: "🟠 High",
  medium: "🟡 Medium",
  low: "🔵 Low",
  info: "⚪ Info",
};

const REREVIEW_CHECKBOX = "- [ ] 🔁 re-review this PR";

const EVIDENCE_LABEL: Readonly<Record<Evidence, string>> = {
  reproduced: "🧪 reproduced",
  traced: "🔎 traced",
  likely: "likely",
  possible: "possible",
  speculative: "speculative",
};

const RISK_LABEL = { low: "🟢 Low", medium: "🟡 Medium", high: "🔴 High" } as const;

/** A tool call made to gather review context (MCP tool or web search). */
export interface ContextSource {
  readonly label: string;
  readonly ok: boolean;
}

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

/** Most findings included in one fix-all prompt. */
export const MAX_FIX_ALL_FINDINGS = 15;

export interface FixAllPromptInput {
  readonly repo: string;
  readonly number?: number;
  readonly title: string;
  readonly branch?: string;
  readonly findings: ReadonlyArray<
    Pick<
      PreparedFinding,
      "path" | "line" | "endLine" | "severity" | "category" | "title" | "explanation"
    > & {
      readonly impact?: string;
      readonly suggestion?: string | null;
      readonly blocker?: boolean;
    }
  >;
  readonly secrets?: ReadonlyArray<Pick<SecretFinding, "path" | "line" | "title">>;
  readonly dependencyFindings?: ReadonlyArray<
    Pick<DependencyFinding, "path" | "title" | "detail" | "fixedIn" | "blocking">
  >;
}

const SEVERITY_ORDER: Readonly<Record<Severity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

/**
 * Pure: one prompt that asks a coding agent (Claude Code, Codex, Cursor, …) to fix every
 * open finding on a pull request, most severe first.
 */
export const buildFixAllPrompt = (input: FixAllPromptInput): string => {
  const findings = input.findings
    .toSorted(
      (left, right) =>
        Number(right.blocker ?? false) - Number(left.blocker ?? false) ||
        SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity],
    )
    .slice(0, MAX_FIX_ALL_FINDINGS);
  const where = input.number === undefined ? input.repo : `${input.repo}#${input.number}`;
  const lines = [
    `Fix the review findings on ${where} ("${input.title}")${input.branch === undefined ? "" : ` on branch \`${input.branch}\``}.`,
    "Work through them in order. For each one, confirm the problem in the code first; if it is not real, skip it and say why.",
    "",
    ...findings.flatMap((finding, index) => {
      const span =
        finding.endLine !== null && finding.endLine > finding.line
          ? `${finding.line}-${finding.endLine}`
          : `${finding.line}`;
      return [
        `${index + 1}. [${finding.severity} ${finding.category}] \`${finding.path}:${span}\` — ${finding.title}`,
        `   ${finding.explanation.replaceAll("\n", " ")}`,
        ...(finding.impact !== undefined && finding.impact !== ""
          ? [`   Impact: ${finding.impact}`]
          : []),
        ...(finding.suggestion !== undefined &&
        finding.suggestion !== null &&
        finding.suggestion.trim() !== ""
          ? [`   Suggested change:\n   \`\`\`\n${finding.suggestion}\n   \`\`\``]
          : []),
      ];
    }),
    ...(input.findings.length > findings.length
      ? [`(${input.findings.length - findings.length} lower-severity findings left out.)`]
      : []),
    ...((input.secrets ?? []).length > 0
      ? [
          "",
          "Remove these hard-coded secrets, load them from configuration instead, and tell me which ones to rotate:",
          ...(input.secrets ?? []).map(
            (secret) => `- \`${secret.path}:${secret.line}\` — ${secret.title}`,
          ),
        ]
      : []),
    ...((input.dependencyFindings ?? []).length > 0
      ? [
          "",
          "Resolve these dependency issues (upgrade, replace, or remove the package):",
          ...(input.dependencyFindings ?? []).map(
            (finding) =>
              `- ${finding.blocking ? "[blocking] " : ""}${finding.title} (\`${finding.path}\`)${finding.fixedIn === undefined ? "" : ` — fixed in ${finding.fixedIn}`}`,
          ),
        ]
      : []),
    "",
    "Keep each fix minimal, follow the existing code style, add or update tests for behavior changes, and run the project's tests and linters before you finish.",
  ];
  return lines.join("\n");
};

/** Pure: a markdown fence long enough to wrap `text` safely. */
const fenceFor = (text: string): string =>
  "`".repeat(
    Array.from(text.matchAll(/`{3,}/g)).reduce(
      (max, match) => Math.max(max, match[0].length + 1),
      3,
    ),
  );

/** Pure: the collapsible "fix everything with your agent" block for a review body. */
export const renderFixAllSection = (prompt: string, number?: number): string => {
  const fence = fenceFor(prompt);
  const cli =
    number === undefined
      ? ""
      : `\n\nOr from your terminal: \`claude "$(cucabot pr prompt ${number})"\` · \`codex "$(cucabot pr prompt ${number})"\``;
  return `<details>\n<summary>🤖 Fix everything with your coding agent</summary>\n\nCopy this prompt into Claude Code, Codex, Cursor, or any coding agent.${cli}\n\n${fence}text\n${prompt}\n${fence}\n</details>`;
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
  evidence: finding.evidence,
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
    `evidence: ${EVIDENCE_LABEL[finding.evidence]}`,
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
  const promptFence = fenceFor(promptText);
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
  readonly risk?: MergeRisk;
  readonly approval?: ApprovalDecision;
  readonly dependencyFindings?: ReadonlyArray<DependencyFinding>;
  /** Dependency versions looked up, and any lookups that failed. */
  readonly dependencyNotes?: ReadonlyArray<string>;
  readonly contextSources?: ReadonlyArray<ContextSource>;
  readonly fixAllPrompt?: string;
  readonly number?: number;
}

const OMIT_LABEL: Readonly<Record<OmitReason, string>> = {
  "max-files": "file limit",
  "max-file-lines": "too large",
  "max-total-lines": "line budget",
  "no-diff": "no diff from GitHub",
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

const DEPENDENCY_ICON: Readonly<Record<DependencyFinding["kind"], string>> = {
  malicious: "☠️",
  vulnerability: "🛡️",
  license: "⚖️",
  "install-script": "⚙️",
  typosquat: "🎭",
};

const dependencyLines = (findings: ReadonlyArray<DependencyFinding>): ReadonlyArray<string> =>
  findings.map(
    (finding) =>
      `- ${DEPENDENCY_ICON[finding.kind]} ${finding.blocking ? "**[blocking]** " : ""}${finding.url === undefined ? finding.title : `[${finding.title}](${finding.url})`} — ${finding.detail}${finding.fixedIn === undefined ? "" : ` Fixed in \`${finding.fixedIn}\`.`} (\`${finding.path}\`)`,
  );

/** Pure: the merge risk and approval lines at the top of a review. */
export const renderPolicyLines = (
  risk: MergeRisk | undefined,
  approval: ApprovalDecision | undefined,
): ReadonlyArray<string> => {
  const riskLine =
    risk === undefined
      ? ""
      : `**Merge risk:** ${RISK_LABEL[risk.level]}${risk.factors.length === 0 ? "" : ` — ${risk.factors.slice(0, 3).join("; ")}`}`;
  const approvalLine =
    approval === undefined || approval.mode === "off"
      ? ""
      : approval.mode === "shadow"
        ? approval.eligible
          ? "🕶️ **Auto-approve (shadow mode):** the policy would approve this PR."
          : `🕶️ **Auto-approve (shadow mode):** would not approve — ${approval.reasons.join("; ")}.`
        : approval.approve
          ? "✅ **Approved by policy:** low risk, no findings at the blocking severity, and no protected paths."
          : `**Auto-approve skipped:** ${approval.reasons.join("; ")}.`;
  return [riskLine, approvalLine].filter((line) => line !== "");
};

/** Pure: builds GitHub Check Run output (markdown summary + up to 50 annotations). */
export const buildCheckRunOutput = (input: {
  readonly verdict: Verdict;
  readonly findings: ReadonlyArray<PreparedFinding>;
  readonly secrets: ReadonlyArray<SecretFinding>;
  readonly reviewedFiles: number;
  readonly detailsUrl?: string;
  readonly risk?: MergeRisk;
  readonly dependencyFindings?: ReadonlyArray<DependencyFinding>;
  /** How many files the review limits left out. */
  readonly unreviewedFiles?: number;
}): {
  readonly title: string;
  readonly summary: string;
  readonly text: string;
  readonly annotations: ReadonlyArray<CheckRunAnnotation>;
} => {
  const visible = input.findings.filter((finding) => finding.placement !== "suppressed");
  const blockers = visible.filter(isBlocking);
  const dependencies = input.dependencyFindings ?? [];
  const dependencyBlockers = dependencies.filter((finding) => finding.blocking);
  const unreviewed = input.unreviewedFiles ?? 0;
  const title =
    input.verdict === "ready_to_merge"
      ? unreviewed > 0
        ? `Partly reviewed (${unreviewedFilesLabel(unreviewed)})`
        : "Ready to merge"
      : blockers.length > 0
        ? `Needs changes (${blockers.length} blocker${blockers.length === 1 ? "" : "s"})`
        : input.secrets.length > 0
          ? `Needs changes (${input.secrets.length} secret${input.secrets.length === 1 ? "" : "s"})`
          : `Needs changes (${dependencyBlockers.length} dependency issue${dependencyBlockers.length === 1 ? "" : "s"})`;
  const summaryParts = [
    `Reviewed ${input.reviewedFiles} file${input.reviewedFiles === 1 ? "" : "s"}`,
    ...(unreviewed > 0 ? [unreviewedFilesLabel(unreviewed)] : []),
    `${visible.length} finding${visible.length === 1 ? "" : "s"}`,
    ...(input.risk === undefined ? [] : [`merge risk ${input.risk.level}`]),
    ...(input.secrets.length > 0 ? [`${input.secrets.length} potential secret(s)`] : []),
    ...(dependencies.length > 0 ? [`${dependencies.length} dependency issue(s)`] : []),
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
    dependencies.length > 0 ? `### Dependencies\n${dependencyLines(dependencies).join("\n")}` : "",
    input.risk === undefined || input.risk.factors.length === 0
      ? ""
      : `### Merge risk: ${input.risk.level}\n${input.risk.factors.map((factor) => `- ${factor}`).join("\n")}`,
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

  const dependencyAnnotations: ReadonlyArray<CheckRunAnnotation> = dependencies.map((finding) => ({
    path: finding.path,
    startLine: 1,
    endLine: 1,
    level: finding.blocking ? "failure" : "warning",
    title: finding.title,
    message: finding.detail,
  }));

  return {
    title,
    summary: summaryParts.join(" · "),
    text: textParts.join("\n\n"),
    annotations: [...secretAnnotations, ...dependencyAnnotations, ...findingAnnotations].slice(
      0,
      50,
    ),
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

  const partial = isPartlyReviewed(input.verdict, omitted.length);
  const statusLine = `**Status:** ${reviewStatusLabel(input.verdict, omitted.length)} ${
    input.verdict === "ready_to_merge" && !partial ? "👍" : "⚠️"
  }`;
  const unreviewedLine =
    omitted.length === 0
      ? ""
      : onlyMissingDiffs(omitted)
        ? `**${unreviewedFilesLabel(omitted.length)}** because GitHub didn't send a diff. Check ${omitted.length === 1 ? "it" : "them"} by hand.`
        : `**${unreviewedFilesLabel(omitted.length)}** because this pull request is over the review limits. Split it into smaller ones, or raise the limits in **Settings** and re-review.`;
  const dependencies = input.dependencyFindings ?? [];
  const dependencyBlockers = dependencies.filter((finding) => finding.blocking);
  const contextSources = input.contextSources ?? [];

  const noBlockers = partial
    ? `No blocking issues found in the ${input.reviewedFiles === 1 ? "one file" : `${input.reviewedFiles} files`} this review covered.`
    : "No blocking issues found.";
  const summaryLine =
    input.verdict === "ready_to_merge"
      ? visible.length === 0
        ? noBlockers
        : `${noBlockers} (${countBy(visible)})`
      : [
          blockers.length > 0
            ? `Found ${blockers.length} blocking issue${blockers.length === 1 ? "" : "s"}.`
            : "",
          input.secrets.length > 0
            ? `Detected ${input.secrets.length} potential secret${input.secrets.length === 1 ? "" : "s"}.`
            : "",
          dependencyBlockers.length > 0
            ? `Found ${dependencyBlockers.length} blocking dependency issue${dependencyBlockers.length === 1 ? "" : "s"}.`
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

  const dependencySection =
    dependencies.length === 0
      ? ""
      : dependencyBlockers.length > 0
        ? `### 📦 Dependency check (${dependencies.length})\n${dependencyLines(dependencies).join("\n")}`
        : collapsible(
            `📦 Dependency check (${dependencies.length})`,
            dependencyLines(dependencies),
          );

  const sections = [
    statusLine,
    summaryLine,
    unreviewedLine,
    ...renderPolicyLines(input.risk, input.approval),
    blockersTableSection,
    dependencySection,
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
      `⚠️ Not reviewed: ${omitted.length} file${omitted.length === 1 ? "" : "s"}`,
      omitted.map(
        (file) =>
          `- \`${file.path}\` (${file.changes} line${file.changes === 1 ? "" : "s"}, ${OMIT_LABEL[file.reason]})`,
      ),
    ),
    collapsible(
      `Previously raised issues (${suppressed.length})`,
      suppressed.map((finding) => `- \`${finding.path}:${finding.line}\` — ${finding.title}`),
    ),
    collapsible(
      `ℹ️ Dependency lookups`,
      (input.dependencyNotes ?? []).map((note) => `- ${note}`),
    ),
    collapsible(
      `🔌 External context used (${contextSources.length})`,
      contextSources.map((source) => `- ${source.ok ? "✅" : "⚠️"} ${source.label}`),
    ),
    ...input.extraSections,
    input.fixAllPrompt === undefined || input.fixAllPrompt === ""
      ? ""
      : renderFixAllSection(input.fixAllPrompt, input.number),
    collapsible(
      `Guidelines applied (${input.guidelineFooter.length})`,
      input.guidelineFooter.map((line) => `- ${line}`),
    ),
    `📌 ${commitScope}${timing}${detailsLink}`,
    REREVIEW_CHECKBOX,
  ];
  return withMarker("review", sections.filter((section) => section !== "").join("\n\n"));
};
