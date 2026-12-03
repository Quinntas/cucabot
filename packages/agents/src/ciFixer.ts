import type { GitHubClient, GitHubError, RepoCoordinates } from "@cucabot/github";
import type { Llm, LlmError } from "@cucabot/llm";
import { Effect, Option, Result, Schema } from "effect";
import { applyFileEdits, FileEdit, renderFiles } from "./edits.ts";
import { extractFailure, implicatedPaths } from "./logs.ts";

export const CiFix = Schema.Struct({
  fixable: Schema.Boolean.annotate({
    description:
      "False when the failure is flaky, infrastructure-related or needs a human decision",
  }),
  rootCause: Schema.String,
  explanation: Schema.String.annotate({ description: "What broke and what the patch changes" }),
  files: Schema.Array(FileEdit),
});
export type CiFix = typeof CiFix.Type;

export interface CiFixInput {
  readonly client: GitHubClient;
  readonly coordinates: RepoCoordinates;
  readonly runId: number;
  readonly prNumber: number;
  readonly headBranch: string;
  readonly headSha: string;
  readonly changedPaths: ReadonlyArray<string>;
  readonly llm: Llm;
  /** Optional PR diff so the fixer understands the PR's intent before patching. */
  readonly diff?: string;
  /** Optional syntax validator (returns false when an edited file has syntax errors). */
  readonly checkSyntax?: (path: string, content: string) => Effect.Effect<boolean>;
}

export type CiFixOutcome =
  | { readonly _tag: "NoFailures" }
  | { readonly _tag: "Unfixable"; readonly rootCause: string }
  | {
      readonly _tag: "Committed";
      readonly sha: string;
      readonly rootCause: string;
      readonly files: number;
    };

const SYSTEM = `You fix failing CI builds with the smallest correct change.
Read the failure, identify the root cause, and patch only the implicated files.
Never disable tests, skip checks, or weaken assertions to make CI pass. If the failure is flaky,
caused by infrastructure, secrets or the environment, or needs a product decision, set fixable to false.`;

const MAX_JOBS = 3;
const MAX_FILES = 8;

export const fixCi = Effect.fn("fixCi")(function* (input: CiFixInput) {
  const jobs = yield* input.client.listWorkflowRunJobs(input.coordinates, input.runId);
  const failed = jobs.filter((job) => job.conclusion === "failure").slice(0, MAX_JOBS);
  if (failed.length === 0) {
    return { _tag: "NoFailures" } satisfies CiFixOutcome;
  }
  const logs = yield* Effect.forEach(failed, (job) =>
    input.client.getJobLogs(input.coordinates, job.id).pipe(
      Effect.map((log) => {
        const failedSteps = job.steps
          .filter((step) => step.conclusion === "failure")
          .map((step) => step.name);
        return `## Job: ${job.name}${failedSteps.length === 0 ? "" : ` (failed steps: ${failedSteps.join(", ")})`}\n${extractFailure(log)}`;
      }),
      Effect.orElseSucceed(() => `## Job: ${job.name}\n(logs unavailable)`),
    ),
  );
  const logText = logs.join("\n\n");
  const tree = yield* input.client.getTree(input.coordinates, input.headSha);
  const known = new Set(
    tree.tree.filter((entry) => entry.type === "blob").map((entry) => entry.path),
  );
  const candidates = [...new Set([...implicatedPaths(logText, known), ...input.changedPaths])]
    .filter((path) => known.has(path))
    .slice(0, MAX_FILES);
  const contents = yield* Effect.forEach(
    candidates,
    (path) =>
      input.client
        .getFileContent(input.coordinates, path, input.headSha)
        .pipe(Effect.map((content) => Option.map(content, (text) => [path, text] as const))),
    { concurrency: 4 },
  );
  const originals = new Map(contents.flatMap((entry) => Option.toArray(entry)));

  const fix = yield* input.llm.generateObject({
    name: "ci_fix",
    schema: CiFix,
    system: SYSTEM,
    prompt: [
      `# Failing CI on pull request #${input.prNumber}`,
      logText,
      input.diff === undefined || input.diff.trim() === ""
        ? ""
        : `# PR diff (preserve this PR's intent)\n${input.diff.slice(0, 40_000)}`,
      `# Implicated files (current content)\n${renderFiles(originals)}`,
    ]
      .filter((section) => section !== "")
      .join("\n\n"),
  });

  if (!fix.fixable || fix.files.length === 0) {
    yield* input.client.createIssueComment(
      input.coordinates,
      input.prNumber,
      `### 🔧 CI analysis\n**Root cause:** ${fix.rootCause}\n\n${fix.explanation}\n\n_cucabot did not push a fix because this failure needs a human decision._`,
    );
    return { _tag: "Unfixable", rootCause: fix.rootCause } satisfies CiFixOutcome;
  }

  const applied = applyFileEdits(originals, fix.files);
  if (Result.isFailure(applied) || applied.success.length === 0) {
    const reason = Result.isFailure(applied)
      ? applied.failure.join("; ")
      : "the patch did not change any file";
    yield* input.client.createIssueComment(
      input.coordinates,
      input.prNumber,
      `### 🔧 CI analysis\n**Root cause:** ${fix.rootCause}\n\n${fix.explanation}\n\n_The generated patch could not be applied safely (${reason})._`,
    );
    return { _tag: "Unfixable", rootCause: fix.rootCause } satisfies CiFixOutcome;
  }

  if (input.checkSyntax !== undefined) {
    for (const change of applied.success) {
      const valid = yield* input.checkSyntax(change.path, change.content);
      if (!valid) {
        yield* input.client.createIssueComment(
          input.coordinates,
          input.prNumber,
          `### 🔧 CI analysis\n**Root cause:** ${fix.rootCause}\n\n${fix.explanation}\n\n_The generated patch introduced a syntax error in \`${change.path}\` and was not committed._`,
        );
        return { _tag: "Unfixable", rootCause: fix.rootCause } satisfies CiFixOutcome;
      }
    }
  }

  const sha = yield* input.client.commitFiles(input.coordinates, {
    branch: input.headBranch,
    message: `fix(ci): ${fix.rootCause.split("\n")[0]?.slice(0, 72) ?? "repair failing build"}\n\nGenerated by cucabot from workflow run ${input.runId}.`,
    changes: applied.success,
  });
  yield* input.client.createIssueComment(
    input.coordinates,
    input.prNumber,
    `### 🔧 CI fix pushed (${sha.slice(0, 7)})\n**What broke:** ${fix.rootCause}\n\n**What changed:** ${fix.explanation}\n\nFiles: ${applied.success.map((change) => `\`${change.path}\``).join(", ")}\n\nCI will re-run on the new commit.`,
  );
  return {
    _tag: "Committed",
    sha,
    rootCause: fix.rootCause,
    files: applied.success.length,
  } satisfies CiFixOutcome;
});

export type CiFixError = GitHubError | LlmError;
