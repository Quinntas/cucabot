import type { SummaryLevel } from "@cucabot/config";
import { BRAND } from "@cucabot/contract";
import { truncate } from "@cucabot/core";
import { type ChangedFile, renderNumberedDiff, withMarker } from "@cucabot/github";
import type { Llm, LlmError } from "@cucabot/llm";
import { Effect, Schema } from "effect";
import { fileRiskScore } from "./plan.ts";

const withDefault =
  <S extends Schema.Top>(value: S["Encoded"]) =>
  (self: S) =>
    self.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

const Bullet = Schema.Struct({
  kind: Schema.Literals(["Adds", "Updates", "Fixes", "Removes"]),
  text: Schema.String,
});

const Bullets = Schema.Array(Bullet);
const Strings = Schema.Array(Schema.String);
const RiskLevel = Schema.Literals(["low", "medium", "high"]);

export const PullRequestSummary = Schema.Struct({
  overview: Schema.String.annotate({
    description: "One or two punchy sentences summarizing the PR intent",
  }),
  bullets: Bullets.pipe(withDefault<typeof Bullets>([])).annotate({
    description: "3-5 crisp high-level bullets grouped by Adds / Updates / Fixes / Removes",
  }),
  envVars: Strings.pipe(withDefault<typeof Strings>([])).annotate({
    description: "Names of any new environment variables introduced or read by this PR, else []",
  }),
  changes: Schema.Array(
    Schema.Struct({ area: Schema.String, description: Schema.String }),
  ).annotate({ description: "Grouped walkthrough of the changes for reviewers" }),
  risks: Schema.Array(Schema.String).annotate({
    description: "Risk areas reviewers should look at",
  }),
  riskLevel: RiskLevel.pipe(withDefault<typeof RiskLevel>("low")).annotate({
    description: "Overall merge risk: low, medium, or high",
  }),
  architecturalImpact: Schema.String.annotate({ description: "Impact on architecture, or 'None'" }),
  testing: Schema.String.annotate({ description: "How the change is (or should be) tested" }),
  diagram: Schema.String.pipe(withDefault("")).annotate({
    description:
      "Optional Mermaid flowchart/sequenceDiagram (no code fences) when multi-file flow changed, else empty string",
  }),
});
export type PullRequestSummary = typeof PullRequestSummary.Type;

const SYSTEM = `You write concise, high-signal pull request summaries for reviewers.
Lead with a single crisp overview sentence, followed by short action bullets (Adds / Updates / Fixes / Removes).
Explain intent and impact, not line-by-line edits. Never invent behaviour that is not in the diff.
Only include a short Mermaid diagram (flowchart LR or sequenceDiagram, without fences) when the PR changes a multi-component workflow or data flow; otherwise return "".`;

export interface SummaryInput {
  readonly title: string;
  readonly description: string;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly context: string;
}

export interface SummaryRenderMeta {
  readonly headSha?: string;
  readonly repoUrl?: string;
  readonly appSlug?: string;
  readonly relatedTests?: ReadonlyArray<string>;
}

/** Pure: estimates reviewer effort (minutes) and merge risk badge from diff stats + LLM risk. */
export const estimateReviewEffort = (
  files: ReadonlyArray<ChangedFile>,
  llmRisk: "low" | "medium" | "high" = "low",
): { readonly risk: "low" | "medium" | "high"; readonly minutes: number } => {
  const totalLines = files.reduce((sum, file) => sum + file.additions + file.deletions, 0);
  const highRiskCount = files.filter((file) => fileRiskScore(file.path) >= 3).length;
  const minutes = Math.max(1, Math.min(45, Math.round(totalLines / 45 + files.length * 0.7)));
  const riskRank = { low: 0, medium: 1, high: 2 } as const;
  const heuristicRisk: "low" | "medium" | "high" =
    highRiskCount >= 2 || totalLines >= 600 || files.length >= 20
      ? "high"
      : highRiskCount >= 1 || totalLines >= 180 || files.length >= 7
        ? "medium"
        : "low";
  const risk = riskRank[llmRisk] >= riskRank[heuristicRisk] ? llmRisk : heuristicRisk;
  return { risk, minutes };
};

const RISK_BADGE = {
  low: "🟢 Low risk",
  medium: "🟡 Medium risk",
  high: "🔴 High risk",
} as const;

const linkFile = (path: string, repoUrl?: string, headSha?: string): string => {
  if (repoUrl === undefined || headSha === undefined) {
    return `\`${path}\``;
  }
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return `[\`${path}\`](${repoUrl.replace(/\/+$/, "")}/blob/${headSha}/${encoded})`;
};

export const generateSummary = (
  llm: Llm,
  input: SummaryInput,
): Effect.Effect<PullRequestSummary, LlmError> =>
  llm.generateObject({
    name: "pull_request_summary",
    schema: PullRequestSummary,
    system: SYSTEM,
    prompt: [
      `# ${input.title}`,
      input.description,
      input.context === "" ? "" : `## Impact from the code graph\n${input.context}`,
      `## Diff\n${truncate(input.files.map(renderNumberedDiff).join("\n\n"), 120_000)}`,
    ]
      .filter((part) => part !== "")
      .join("\n\n"),
  });

/** Pure: sticky summary comment body with effort/risk estimate, test delta, and optional Mermaid diagram. */
export const renderSummary = (
  summary: PullRequestSummary,
  level: SummaryLevel,
  files: ReadonlyArray<ChangedFile>,
  meta: SummaryRenderMeta = {},
): string => {
  const effort = estimateReviewEffort(files, summary.riskLevel);
  const totalAdd = files.reduce((sum, file) => sum + file.additions, 0);
  const totalDel = files.reduce((sum, file) => sum + file.deletions, 0);
  const effortLine = `${RISK_BADGE[effort.risk]} · ⏱️ ~${effort.minutes} min review · ${files.length} file${files.length === 1 ? "" : "s"} (+${totalAdd} / -${totalDel})`;

  const bullets =
    summary.bullets.length > 0
      ? summary.bullets.map((bullet) => `- **${bullet.kind}:** ${bullet.text}`).join("\n")
      : summary.changes
          .slice(0, 5)
          .map((change) => `- **${change.area}:** ${change.description.replaceAll("\n", " ")}`)
          .join("\n");

  const envLine =
    summary.envVars.length === 0
      ? ""
      : `**New environment variables read:** ${summary.envVars.map((name) => `\`${name}\``).join(", ")}`;

  const changedSet = new Set(files.map((file) => file.path));
  const relatedTests = meta.relatedTests ?? [];
  const untouchedTests = relatedTests.filter((testPath) => !changedSet.has(testPath));
  const touchedTests = relatedTests.filter((testPath) => changedSet.has(testPath));
  const testDeltaLine =
    relatedTests.length === 0
      ? ""
      : untouchedTests.length > 0 && touchedTests.length === 0
        ? `⚠️ **Related tests not updated:** ${untouchedTests
            .slice(0, 5)
            .map((path) => linkFile(path, meta.repoUrl, meta.headSha))
            .join(", ")}`
        : touchedTests.length > 0
          ? `✅ **Related tests updated:** ${touchedTests
              .slice(0, 5)
              .map((path) => linkFile(path, meta.repoUrl, meta.headSha))
              .join(", ")}`
          : "";

  const cleanDiagram = summary.diagram.replace(/^```(?:mermaid)?\s*|\s*```$/g, "").trim();

  const detailBlocks = [
    level === "detailed" && cleanDiagram !== ""
      ? `#### Flow overview\n\`\`\`mermaid\n${cleanDiagram}\n\`\`\``
      : "",
    level === "basic" || summary.changes.length === 0
      ? ""
      : `#### Walkthrough\n| Area | Change |\n| --- | --- |\n${summary.changes
          .map(
            (change) =>
              `| ${change.area.replaceAll("|", "\\|")} | ${change.description.replaceAll("|", "\\|").replaceAll("\n", " ")} |`,
          )
          .join("\n")}`,
    summary.risks.length === 0
      ? ""
      : `#### Risk areas\n${summary.risks.map((risk) => `- ${risk}`).join("\n")}`,
    summary.architecturalImpact === "" || summary.architecturalImpact.toLowerCase() === "none"
      ? ""
      : `#### Architectural impact\n${summary.architecturalImpact}`,
    level === "basic" || summary.testing === "" ? "" : `#### Testing\n${summary.testing}`,
    files.length === 0
      ? ""
      : `#### Changed files (${files.length})\n${files
          .map(
            (file) =>
              `- ${linkFile(file.path, meta.repoUrl, meta.headSha)} (+${file.additions} / -${file.deletions})`,
          )
          .join("\n")}`,
  ].filter((block) => block !== "");

  const details =
    detailBlocks.length === 0
      ? ""
      : `<details>\n<summary>Details for reviewers</summary>\n\n${detailBlocks.join("\n\n")}\n</details>`;

  const shortSha = meta.headSha?.slice(0, 7);
  const slug = meta.appSlug ?? BRAND.botAlias;
  const footerParts = [
    shortSha === undefined ? "Summary" : `Summary of \`${shortSha}\``,
    "React 👍 or 👎 on my comments to tune what I raise",
    `\`@${slug} help\``,
  ];
  const footer = `---\n<sub>${footerParts.join(" · ")}</sub>`;

  return withMarker(
    "summary",
    ["## Summary", effortLine, summary.overview, bullets, envLine, testDeltaLine, details, footer]
      .filter((section) => section !== "")
      .join("\n\n"),
  );
};
