import type { Llm, LlmError } from "@cucabot/llm";
import { Effect, Schema } from "effect";

export const Soc2Control = Schema.Literals([
  "CC6.1 Logical access",
  "CC6.6 Boundary protection",
  "CC6.7 Data transmission",
  "CC7.2 Monitoring",
  "CC8.1 Change management",
  "C1.1 Confidentiality",
  "PI1.2 Processing integrity",
]);

export const ComplianceFinding = Schema.Struct({
  path: Schema.String,
  line: Schema.Int,
  control: Soc2Control,
  title: Schema.String,
  explanation: Schema.String,
  fix: Schema.String.annotate({ description: "Concrete code-level fix" }),
  severity: Schema.Literals(["critical", "high", "medium", "low"]),
});
export type ComplianceFinding = typeof ComplianceFinding.Type;

export const ComplianceReport = Schema.Struct({
  summary: Schema.String,
  findings: Schema.Array(ComplianceFinding),
});
export type ComplianceReport = typeof ComplianceReport.Type;

const SYSTEM = `You are a security and compliance reviewer mapping code changes to SOC 2 trust services criteria.
Flag exposed credentials, insecure permissions or access checks, unencrypted transmission of sensitive data,
personal data exposure in logs or responses, missing audit logging for privileged actions, and unsafe change practices.
Only report issues introduced or touched by this diff, cite the exact new-side line number, and propose a concrete fix.`;

export const runComplianceScan = (
  llm: Llm,
  diff: string,
  context: string,
): Effect.Effect<ComplianceReport, LlmError> =>
  llm.generateObject({
    name: "soc2_compliance_report",
    schema: ComplianceReport,
    system: SYSTEM,
    prompt: `${context === "" ? "" : `Repository context:\n${context}\n\n`}Diff (new-side line numbers on the left):\n${diff}`,
  });

/** Pure: renders the compliance report as a PR comment. */
export const renderComplianceReport = (report: ComplianceReport): string => {
  const rows = report.findings.map(
    (finding) =>
      `| ${finding.severity} | ${finding.control} | \`${finding.path}:${finding.line}\` | ${finding.title} | ${finding.fix.replaceAll("\n", " ")} |`,
  );
  return [
    "## SOC 2 compliance scan",
    report.summary,
    rows.length === 0
      ? "No compliance issues found in this change. ✅"
      : [
          "| Severity | Control | Location | Issue | Suggested fix |",
          "| --- | --- | --- | --- | --- |",
          ...rows,
        ].join("\n"),
  ].join("\n\n");
};
