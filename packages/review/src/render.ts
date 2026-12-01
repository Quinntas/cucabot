import { type DraftReviewComment, withMarker } from "@cucabot/github";
import type { SecretFinding } from "@cucabot/security";
import type { PreparedFinding, Severity } from "./finding.ts";
import { isBlocking, type Verdict } from "./verdict.ts";

const SEVERITY_BADGE: Readonly<Record<Severity, string>> = {
  critical: "🔴 Critical",
  high: "🟠 High",
  medium: "🟡 Medium",
  low: "🔵 Low",
  info: "⚪ Info",
};

export interface RenderOptions {
  readonly codeSuggestions: boolean;
}

/** Pure: markdown body of an inline review comment. */
export const renderComment = (finding: PreparedFinding, options: RenderOptions): string => {
  const location =
    finding.placement === "outside-diff"
      ? `\n\n📍 Actual location: \`${finding.path}:${finding.line}\``
      : "";
  const suggestion =
    options.codeSuggestions && finding.placement === "inline" && finding.suggestion !== null
      ? `\n\n\`\`\`suggestion\n${finding.suggestion}\n\`\`\``
      : "";
  const blocking = isBlocking(finding) ? " · **Blocker**" : "";
  return withMarker(
    `finding:${finding.fingerprint}`,
    `**${SEVERITY_BADGE[finding.severity]}** · ${finding.category}${blocking}\n\n**${finding.title}**\n\n${finding.explanation}${location}${suggestion}`,
  );
};

/** Pure: inline comments GitHub will accept (anchored inline or outside-diff findings). */
export const draftComments = (
  findings: ReadonlyArray<PreparedFinding>,
  options: RenderOptions,
): ReadonlyArray<DraftReviewComment> =>
  findings.flatMap((finding): ReadonlyArray<DraftReviewComment> => {
    if (finding.placement === "suppressed" || finding.anchorLine === undefined) {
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
}

const countBy = (findings: ReadonlyArray<PreparedFinding>) =>
  (["critical", "high", "medium", "low", "info"] as const)
    .map(
      (severity) =>
        [severity, findings.filter((finding) => finding.severity === severity).length] as const,
    )
    .filter(([, count]) => count > 0)
    .map(([severity, count]) => `${SEVERITY_BADGE[severity]}: ${count}`)
    .join(" · ");

const collapsible = (summary: string, lines: ReadonlyArray<string>) =>
  lines.length === 0
    ? ""
    : `<details>\n<summary>${summary}</summary>\n\n${lines.join("\n")}\n</details>`;

/** Pure: the top-level review body with verdict, counts and footers. */
export const renderReviewBody = (input: ReviewBodyInput): string => {
  const visible = input.findings.filter((finding) => finding.placement !== "suppressed");
  const outside = input.findings.filter(
    (finding) => finding.placement === "outside-diff" && finding.anchorLine === undefined,
  );
  const suppressed = input.findings.filter((finding) => finding.placement === "suppressed");
  const headline =
    input.verdict === "ready_to_merge" ? "✅ **Ready to Merge**" : "⛔ **Needs Changes**";
  const sections = [
    `## cucabot review\n\n${headline}`,
    `Reviewed ${input.reviewedFiles} file${input.reviewedFiles === 1 ? "" : "s"}${input.incremental ? " (changes since the last review)" : ""} · ${visible.length === 0 ? "no issues found" : countBy(visible)}`,
    input.secrets.length === 0
      ? ""
      : `### 🔐 Possible secrets\n${input.secrets
          .map(
            (secret) =>
              `- \`${secret.path}:${secret.line}\` — ${secret.title} (\`${secret.preview}\`)`,
          )
          .join("\n")}`,
    collapsible(
      `Findings outside the diff (${outside.length})`,
      outside.map(
        (finding) =>
          `- \`${finding.path}:${finding.line}\` — **${finding.title}**: ${finding.explanation}`,
      ),
    ),
    collapsible(
      `Previously raised issues (${suppressed.length})`,
      suppressed.map((finding) => `- \`${finding.path}:${finding.line}\` — ${finding.title}`),
    ),
    ...input.extraSections,
    collapsible(
      "Guidelines applied",
      input.guidelineFooter.map((line) => `- ${line}`),
    ),
    `<sub>Model: ${input.model} · Reply \`#cucabot review\` to re-run · resolve a thread or react 👎 to dismiss a finding</sub>`,
  ];
  return withMarker("review", sections.filter((section) => section !== "").join("\n\n"));
};
