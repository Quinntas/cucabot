import { CodeGraph, emptyContext, renderContext } from "@cucabot/code-graph";
import type { RepoConfig, SummaryLevel } from "@cucabot/config";
import { BRAND } from "@cucabot/contract";
import { truncate } from "@cucabot/core";
import { type ChangedFile, withMarker } from "@cucabot/github";
import type { Llm, LlmError } from "@cucabot/llm";
import { Effect, Schema } from "effect";
import { fileRiskScore, isGeneratedFile } from "./plan.ts";
import { reviewSize } from "./policy.ts";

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

const basicFields = {
  overview: Schema.String.annotate({
    description: "One or two punchy sentences summarizing the PR intent",
  }),
  bullets: Bullets.pipe(withDefault<typeof Bullets>([])).annotate({
    description: "3-5 crisp high-level bullets grouped by Adds / Updates / Fixes / Removes",
  }),
  envVars: Strings.pipe(withDefault<typeof Strings>([])).annotate({
    description: "Names of any new environment variables introduced or read by this PR, else []",
  }),
  risks: Schema.Array(Schema.String).annotate({
    description: "Risk areas reviewers should look at",
  }),
  architecturalImpact: Schema.String.annotate({ description: "Impact on architecture, or 'None'" }),
};
const BasicSummary = Schema.Struct(basicFields);
export const PullRequestSummary = Schema.Struct({
  ...basicFields,
  changes: Schema.Array(
    Schema.Struct({ area: Schema.String, description: Schema.String }),
  ).annotate({ description: "Grouped walkthrough of the changes for reviewers" }),
  testing: Schema.String.annotate({ description: "How the change is (or should be) tested" }),
  diagram: Schema.String.pipe(withDefault("")).annotate({
    description:
      "Optional Mermaid flowchart/sequenceDiagram (no code fences) when multi-file flow changed, else empty string",
  }),
});
export type PullRequestSummary = typeof PullRequestSummary.Type;

const SYSTEM = `Summarize intent and impact for reviewers in one sentence and short action bullets. Files and patches may be excerpted. Only describe behaviour supported by the diff.`;

const DETAILED_SYSTEM = `${SYSTEM}
Only include a short Mermaid diagram (flowchart LR or sequenceDiagram, without fences) when the PR changes a multi-component workflow or data flow; otherwise return "".`;

export interface SummaryInput {
  readonly level?: SummaryLevel;
  readonly title: string;
  readonly description: string;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly context: string;
}

/** Summaries need the impact and test links, without reloading source excerpts for a second review. */
export const summaryImpact = (
  repoId: number | undefined,
  files: ReadonlyArray<ChangedFile>,
  settings: RepoConfig["codeGraph"],
) =>
  Effect.gen(function* () {
    const paths = files.filter((file) => file.hunks.length > 0).map((file) => file.path);
    if (repoId === undefined || !settings.enabled || paths.length === 0) return emptyContext;
    const graph = yield* CodeGraph;
    if (!(yield* graph.isIndexed(repoId))) return emptyContext;
    const [dependents, tests] = yield* Effect.all([
      graph.dependents(repoId, paths, settings.depth),
      graph.relatedTests(repoId, paths),
    ]);
    return { ...emptyContext, dependents, tests };
  }).pipe(
    Effect.map((impact) => ({
      context: renderContext(impact),
      tests: impact.tests,
    })),
  );

// A basic summary reads a typical pull request (about 500 changed lines) in full.
// Larger ones share the budget across files, so every file still contributes its first edits.
const SUMMARY_DIFF_CHARS = { basic: 20_000, detailed: 40_000 } as const;

const summaryHeader = (file: ChangedFile): string =>
  `${file.status} ${file.path}${file.previousPath === undefined ? "" : ` (from ${file.previousPath})`} +${file.additions} -${file.deletions}`;

const summaryPriority = (file: ChangedFile) =>
  !file.patch || isGeneratedFile(file.path) ? -1 : fileRiskScore(file.path);

// The posted summary lists every file. Reserve about half the basic prompt
// for patches even when a large PR's file list would exhaust the entire budget.
const basicSample = (files: ReadonlyArray<ChangedFile>): ReadonlyArray<ChangedFile> => {
  const limit = SUMMARY_DIFF_CHARS.basic / 2;
  if (files.map(summaryHeader).join("\n").length <= limit) return files;
  const ordered = files
    .map((file) => ({ file, score: summaryPriority(file) }))
    .toSorted((a, b) => b.score - a.score);
  let remaining = limit;
  const sample: Array<ChangedFile> = [];
  for (const { file } of ordered) {
    const cost = summaryHeader(file).length + 1;
    if (cost > remaining) continue;
    sample.push(file);
    remaining -= cost;
  }
  return sample;
};

/** Reserve space for file names first, then share the remaining space among raw patches.
 * Short patches release their unused share to larger ones, regardless of GitHub file order. */
export const summaryDiff = (
  changed: ReadonlyArray<ChangedFile>,
  level: SummaryLevel = "detailed",
): string => {
  const budget = SUMMARY_DIFF_CHARS[level];
  const files = level === "basic" ? basicSample(changed) : changed;
  const sections = files.map(summaryHeader);
  if (files.length < changed.length)
    sections.push(`… ${changed.length - files.length} other files`);
  const headers = sections.join("\n");
  let remaining = budget - headers.length;
  if (remaining <= 0) return truncate(headers, budget);
  const patches = files
    .flatMap((file, index) =>
      file.patch && !isGeneratedFile(file.path) ? [{ index, patch: file.patch }] : [],
    )
    .toSorted((a, b) => a.patch.length - b.patch.length);
  for (const [i, { index, patch }] of patches.entries()) {
    const share = Math.floor(remaining / (patches.length - i)) - 1;
    const marker = "\n…[truncated]";
    if (share <= marker.length) break;
    // With a small share a hunk header and unchanged context can crowd out the edit.
    const firstChange = level === "basic" && patch.length > share ? patch.search(/^[+-]/m) : 0;
    const excerpt = truncate(patch.slice(Math.max(0, firstChange)), share, marker);
    sections[index] += `\n${excerpt}`;
    remaining -= excerpt.length + 1;
  }
  return sections.join("\n");
};

export interface SummaryRenderMeta {
  readonly headSha?: string;
  readonly repoUrl?: string;
  readonly appSlug?: string;
  readonly relatedTests?: ReadonlyArray<string>;
}

// Only the completed review knows the findings and can assign a merge risk.
export const estimateReviewEffort = (files: ReadonlyArray<ChangedFile>): number => {
  const size = reviewSize(files);
  return Math.max(1, Math.min(45, Math.round(size.lines / 45 + size.files * 0.7)));
};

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
): Effect.Effect<PullRequestSummary, LlmError> => {
  const name = "pull_request_summary";
  const prompt = [
    `# ${input.title}`,
    truncate(input.description, 4_000),
    input.context === "" ? "" : `## Impact from the code graph\n${truncate(input.context, 3_000)}`,
    `## Diff\n${summaryDiff(input.files, input.level)}`,
  ]
    .filter((part) => part !== "")
    .join("\n\n");
  if (input.level === "basic") {
    return llm
      .generateObject({ name, schema: BasicSummary, system: SYSTEM, prompt })
      .pipe(Effect.map((summary) => ({ ...summary, changes: [], testing: "", diagram: "" })));
  }
  return llm.generateObject({ name, schema: PullRequestSummary, system: DETAILED_SYSTEM, prompt });
};

/** Pure: sticky summary comment body with effort estimate, test delta, and optional Mermaid diagram. */
export const renderSummary = (
  summary: PullRequestSummary,
  level: SummaryLevel,
  files: ReadonlyArray<ChangedFile>,
  meta: SummaryRenderMeta = {},
): string => {
  const effort = estimateReviewEffort(files);
  const totalAdd = files.reduce((sum, file) => sum + file.additions, 0);
  const totalDel = files.reduce((sum, file) => sum + file.deletions, 0);
  const effortLine = `⏱️ ~${effort} min review · ${files.length} file${files.length === 1 ? "" : "s"} (+${totalAdd} / -${totalDel})`;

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
