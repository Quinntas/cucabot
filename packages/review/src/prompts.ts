import type { Sensitivity } from "@cucabot/config";
import { type ChangedFile, renderNumberedDiff } from "@cucabot/github";

export interface ReviewPass {
  readonly id: "correctness" | "security" | "design";
  readonly focus: string;
}

export const reviewPasses = (sensitivity: Sensitivity): ReadonlyArray<ReviewPass> => [
  {
    id: "correctness",
    focus:
      "logic bugs, incorrect edge-case handling, null/undefined access, race conditions, broken error handling, resource leaks and incorrect API usage",
  },
  {
    id: "security",
    focus:
      "injection (SQL, command, template), authn/authz flaws, insecure defaults, sensitive data exposure, unsafe deserialization, SSRF, path traversal and vulnerable dependency usage",
  },
  {
    id: "design",
    focus: `performance problems (N+1 queries, unbounded work, blocking calls), architectural inconsistencies with the surrounding code, missing tests for risky logic${
      sensitivity === "high" ? ", naming, readability and style issues" : ""
    }`,
  },
];

const SYSTEM_BASE = `You are cucabot, a senior engineer performing a focused code review.
Review only the lines changed in the diff (lines marked "+"), using the surrounding code and context to judge impact.
Report real, actionable problems with concrete evidence from the code. Do not praise, do not restate the diff and do not speculate.
Prefer fewer high-confidence findings over many weak ones. Never report the same issue twice.
Use the new-side line numbers shown at the left of the diff. When proposing a suggestion, it must be a drop-in replacement for lines line..endLine.
Mark a finding as blocker only when merging it would very likely cause a bug, outage, data loss or vulnerability.`;

export const systemPrompt = (pass: ReviewPass): string =>
  `${SYSTEM_BASE}\n\nThis pass focuses exclusively on: ${pass.focus}. Ignore other categories; other passes cover them.`;

export interface PromptInput {
  readonly title: string;
  readonly description: string;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly context: string;
  readonly guidelines: string;
  readonly memories: string;
}

/** Pure: assembles the user prompt for one batch of files. */
export const reviewPrompt = (input: PromptInput): string =>
  [
    `# Pull request: ${input.title}`,
    input.description.trim() === ""
      ? ""
      : `## Description\n${input.description.trim().slice(0, 4000)}`,
    input.guidelines === ""
      ? ""
      : `## Team guidelines (more specific guidelines override general ones)\n${input.guidelines}`,
    input.memories === ""
      ? ""
      : `## Lessons this team learned from past reviews\n${input.memories}`,
    input.context === "" ? "" : `## Codebase context from the code graph\n${input.context}`,
    `## Diff\n${input.files.map(renderNumberedDiff).join("\n\n")}`,
  ]
    .filter((section) => section !== "")
    .join("\n\n");
