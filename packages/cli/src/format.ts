import type { CliReviewResponse, CliSecretView } from "@cucabot/contract";

const SEVERITY_ICON: Readonly<Record<string, string>> = {
  critical: "[CRITICAL]",
  high: "[HIGH]",
  medium: "[MEDIUM]",
  low: "[LOW]",
  info: "[INFO]",
};

/** Pure: human-readable terminal summary of a CLI review result. */
export const formatReviewOutput = (result: CliReviewResponse): string => {
  const status =
    result.verdict === "ready_to_merge" ? "Status: Code Looks Good" : "Status: Needs Changes";
  const seconds = Math.max(1, Math.round(result.durationMillis / 1000));
  const lines: Array<string> = [
    status,
    `Reviewed ${result.reviewedFiles} file${result.reviewedFiles === 1 ? "" : "s"} · ${result.findings.length} finding(s) · ${result.secrets.length} secret(s) · ${result.model} (${seconds}s)`,
  ];

  if (result.secrets.length > 0) {
    lines.push("", "Possible secrets:");
    for (const secret of result.secrets) {
      lines.push(formatSecretLine(secret));
    }
  }

  if (result.findings.length === 0 && result.secrets.length === 0) {
    lines.push("", "No blocking issues found.");
  } else {
    for (const finding of result.findings) {
      const badge = SEVERITY_ICON[finding.severity] ?? `[${finding.severity.toUpperCase()}]`;
      const blocker = finding.blocker ? " BLOCKER" : "";
      const loc =
        finding.endLine !== null && finding.endLine > finding.line
          ? `${finding.path}:${finding.line}-${finding.endLine}`
          : `${finding.path}:${finding.line}`;
      lines.push("", `${badge}${blocker} ${loc} — ${finding.title}`, `  ${finding.explanation}`);
      if (finding.impact !== undefined && finding.impact.trim() !== "") {
        lines.push(`  Why it matters: ${finding.impact.trim()}`);
      }
      if (finding.suggestion !== null && finding.suggestion.trim() !== "") {
        lines.push("  Suggested fix:");
        for (const row of finding.suggestion.split("\n")) {
          lines.push(`    ${row}`);
        }
      }
    }
  }

  const omitted = result.omittedFiles ?? [];
  if (omitted.length > 0) {
    lines.push("", `Not reviewed (over the review limits): ${omitted.length} file(s)`);
    for (const file of omitted) {
      lines.push(`  - ${file.path} (${file.changes} lines, ${file.reason})`);
    }
  }

  if (result.guidelinesApplied.length > 0) {
    lines.push("", `Guidelines applied: ${result.guidelinesApplied.join(", ")}`);
  }

  if (result.reportUrl !== undefined) {
    lines.push("", `Details: ${result.reportUrl}`);
  }

  return lines.join("\n");
};

export const formatSecretLine = (secret: CliSecretView): string =>
  `  - ${secret.path}:${secret.line} — ${secret.title} (${secret.preview})`;
