import type { SummaryLevel } from "@cucabot/config";
import { truncate } from "@cucabot/core";
import { type ChangedFile, renderNumberedDiff, withMarker } from "@cucabot/github";
import type { Llm, LlmError } from "@cucabot/llm";
import { type Effect, Schema } from "effect";

export const PullRequestSummary = Schema.Struct({
  overview: Schema.String.annotate({ description: "Two or three sentences: what changed and why" }),
  changes: Schema.Array(
    Schema.Struct({ area: Schema.String, description: Schema.String }),
  ).annotate({ description: "Grouped walkthrough of the changes" }),
  risks: Schema.Array(Schema.String).annotate({
    description: "Risk areas reviewers should look at",
  }),
  architecturalImpact: Schema.String.annotate({ description: "Impact on architecture, or 'None'" }),
  testing: Schema.String.annotate({ description: "How the change is (or should be) tested" }),
});
export type PullRequestSummary = typeof PullRequestSummary.Type;

const SYSTEM = `You write concise, accurate pull request summaries for reviewers.
Explain intent and impact, not line-by-line edits. Never invent behaviour that is not in the diff.`;

export interface SummaryInput {
  readonly title: string;
  readonly description: string;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly context: string;
}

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

/** Pure: sticky summary comment body. */
export const renderSummary = (
  summary: PullRequestSummary,
  level: SummaryLevel,
  files: ReadonlyArray<ChangedFile>,
): string => {
  const walkthrough =
    level === "basic"
      ? ""
      : `### Walkthrough\n| Area | Change |\n| --- | --- |\n${summary.changes
          .map((change) => `| ${change.area} | ${change.description.replaceAll("\n", " ")} |`)
          .join("\n")}`;
  const changedFiles =
    level === "basic"
      ? ""
      : `<details>\n<summary>Changed files (${files.length})</summary>\n\n${files
          .map((file) => `- \`${file.path}\` (+${file.additions} / -${file.deletions})`)
          .join("\n")}\n</details>`;
  return withMarker(
    "summary",
    [
      "## Summary",
      summary.overview,
      walkthrough,
      summary.risks.length === 0
        ? ""
        : `### Risk areas\n${summary.risks.map((risk) => `- ${risk}`).join("\n")}`,
      `### Architectural impact\n${summary.architecturalImpact}`,
      level === "basic" ? "" : `### Testing\n${summary.testing}`,
      changedFiles,
    ]
      .filter((section) => section !== "")
      .join("\n\n"),
  );
};
