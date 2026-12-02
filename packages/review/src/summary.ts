import type { SummaryLevel } from "@cucabot/config";
import { BRAND } from "@cucabot/contract";
import { truncate } from "@cucabot/core";
import { type ChangedFile, renderNumberedDiff, withMarker } from "@cucabot/github";
import type { Llm, LlmError } from "@cucabot/llm";
import { Effect, Schema } from "effect";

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
  architecturalImpact: Schema.String.annotate({ description: "Impact on architecture, or 'None'" }),
  testing: Schema.String.annotate({ description: "How the change is (or should be) tested" }),
});
export type PullRequestSummary = typeof PullRequestSummary.Type;

const SYSTEM = `You write concise, high-signal pull request summaries for reviewers.
Lead with a single crisp overview sentence, followed by short action bullets (Adds / Updates / Fixes / Removes).
Explain intent and impact, not line-by-line edits. Never invent behaviour that is not in the diff.`;

export interface SummaryInput {
  readonly title: string;
  readonly description: string;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly context: string;
}

export interface SummaryRenderMeta {
  readonly headSha?: string;
  readonly appSlug?: string;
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

/** Pure: sticky summary comment body styled cleanly after Optibot. */
export const renderSummary = (
  summary: PullRequestSummary,
  level: SummaryLevel,
  files: ReadonlyArray<ChangedFile>,
  meta: SummaryRenderMeta = {},
): string => {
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

  const detailBlocks = [
    level === "basic" || summary.changes.length === 0
      ? ""
      : `#### Walkthrough\n| Area | Change |\n| --- | --- |\n${summary.changes
          .map((change) => `| ${change.area} | ${change.description.replaceAll("\n", " ")} |`)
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
          .map((file) => `- \`${file.path}\` (+${file.additions} / -${file.deletions})`)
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
    ["## Summary", summary.overview, bullets, envLine, details, footer]
      .filter((section) => section !== "")
      .join("\n\n"),
  );
};
