import type { GitHubClient, RepoCoordinates } from "@cucabot/github";
import type { Llm } from "@cucabot/llm";
import { Effect, Option, Result, Schema } from "effect";
import { applyEdits, applyFileEdits, FileEdit, renderFiles, SearchReplace } from "./edits.ts";

const withDefault =
  <S extends Schema.Top>(value: S["Encoded"]) =>
  (self: S) =>
    self.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

const FileEdits = Schema.Array(FileEdit);

export const ReviewFix = Schema.Struct({
  summary: Schema.String.annotate({
    description: "One sentence describing the fix for the commit message",
  }),
  explanation: Schema.String,
  edits: Schema.Array(SearchReplace),
  additionalFiles: FileEdits.pipe(withDefault<typeof FileEdits>([])).annotate({
    description:
      "Optional edits to other files shown in the related context if the fix requires updating callers/types",
  }),
});

export interface ReviewFixContext {
  readonly context: string;
  readonly allowedAdditionalPaths: ReadonlySet<string>;
}

export interface ReviewFixInput {
  readonly client: GitHubClient;
  readonly coordinates: RepoCoordinates;
  readonly number: number;
  readonly commentId: number;
  readonly instruction: string;
  readonly author: string;
  readonly llm: Llm;
  readonly context: string;
  /** Optional explicit allowlist of context file paths that `additionalFiles` may edit. */
  readonly allowedAdditionalPaths?: ReadonlySet<string>;
  /** Optional target-scoped context loader invoked after resolving the commented file. */
  readonly loadContext?: (targetPath: string, headSha: string) => Effect.Effect<ReviewFixContext>;
  /** Optional syntax validator (returns false when an edited file has syntax errors). */
  readonly checkSyntax?: (path: string, content: string) => Effect.Effect<boolean>;
}

const SENSITIVE_EXTRA_PATH =
  /(?:^|\/)(?:\.git|\.github|\.cucabot\.ya?ml|\.env(?:\.[^/]+)?|package\.json|bun\.lock|package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i;

/** Pure: true when an LLM-proposed additional file path is safe and explicitly allowlisted. */
export const isAllowedAdditionalFixPath = (
  path: string,
  allowedPaths: ReadonlySet<string>,
): boolean => {
  if (!allowedPaths.has(path) || path === "" || path.startsWith("/") || path.includes("\\")) {
    return false;
  }
  const segments = path.split("/");
  if (
    segments.some(
      (segment) =>
        segment === "" || segment === "." || segment === ".." || segment.toLowerCase() === ".git",
    )
  ) {
    return false;
  }
  if (segments[0]?.toLowerCase() === ".github" || SENSITIVE_EXTRA_PATH.test(path)) {
    return false;
  }
  return true;
};

export type ReviewFixOutcome =
  | { readonly _tag: "Committed"; readonly sha: string }
  | { readonly _tag: "Declined"; readonly reason: string };

const SYSTEM = `You apply a reviewer's requested change with a minimal, correct edit.
Keep the existing style. Do not refactor unrelated code. Edits must use exact snippets from the file(s).
Put edits to the commented file in \`edits\`, and only use \`additionalFiles\` when a caller/type in another provided file also needs updating.`;

/** Human-triggered: commits a fix for a review comment ("cucabot fix this"). Never runs automatically. */
export const applyReviewFix = Effect.fn("applyReviewFix")(function* (input: ReviewFixInput) {
  const comment = yield* input.client.getReviewComment(input.coordinates, input.commentId);
  const target =
    comment.in_reply_to_id === undefined
      ? comment
      : yield* input.client.getReviewComment(input.coordinates, comment.in_reply_to_id);
  const reply = (body: string) =>
    input.client.replyToReviewComment(input.coordinates, input.number, target.id, body);
  const decline = (reason: string) =>
    reply(`@${input.author} I couldn't apply a fix: ${reason}`).pipe(
      Effect.as({ _tag: "Declined", reason } satisfies ReviewFixOutcome),
    );

  const pull = yield* input.client.getPull(input.coordinates, input.number);
  if (pull.head.repo === null || pull.head.repo.id !== pull.base.repo.id) {
    return yield* decline("the branch lives in a fork, which cucabot cannot push to.");
  }
  const original = yield* input.client.getFileContent(
    input.coordinates,
    target.path,
    pull.head.sha,
  );
  if (Option.isNone(original)) {
    return yield* decline(`\`${target.path}\` no longer exists on the branch.`);
  }

  const scopedContext =
    input.loadContext !== undefined
      ? yield* input.loadContext(target.path, pull.head.sha)
      : {
          context: input.context,
          allowedAdditionalPaths: input.allowedAdditionalPaths ?? new Set<string>(),
        };

  const fix = yield* input.llm.generateObject({
    name: "review_fix",
    schema: ReviewFix,
    system: SYSTEM,
    prompt: [
      `# Review comment on ${target.path}${target.line === null ? "" : `:${target.line}`}`,
      target.body,
      input.instruction === ""
        ? ""
        : `# Extra instruction from @${input.author}\n${input.instruction}`,
      `# Diff hunk\n\`\`\`diff\n${target.diff_hunk}\n\`\`\``,
      scopedContext.context === "" ? "" : `# Related code\n${scopedContext.context}`,
      `# Current file\n${renderFiles(new Map([[target.path, original.value]]))}`,
    ]
      .filter((part) => part !== "")
      .join("\n\n"),
  });

  const editsByPath = new Map<string, Array<(typeof fix.edits)[number]>>();
  const addEdits = (path: string, edits: ReadonlyArray<(typeof fix.edits)[number]>) => {
    if (edits.length === 0) {
      return;
    }
    const existing = editsByPath.get(path);
    if (existing !== undefined) {
      existing.push(...edits);
    } else {
      editsByPath.set(path, [...edits]);
    }
  };
  addEdits(target.path, fix.edits);
  for (const file of fix.additionalFiles) {
    addEdits(file.path, file.edits);
  }

  const changes: Array<{ readonly path: string; readonly content: string }> = [];
  const targetEdits = editsByPath.get(target.path) ?? [];
  if (targetEdits.length > 0) {
    const updated = applyEdits(original.value, targetEdits);
    if (Result.isFailure(updated)) {
      return yield* decline(`the generated edit did not apply cleanly (${updated.failure}).`);
    }
    if (updated.success !== original.value) {
      changes.push({ path: target.path, content: updated.success });
    }
  }

  const extraFiles = [...editsByPath.entries()]
    .filter(([path]) => path !== target.path)
    .map(([path, edits]) => ({ path, edits }));
  if (extraFiles.length > 4) {
    return yield* decline(
      `the fix touched too many additional files (${extraFiles.length}; limit is 4).`,
    );
  }
  const disallowed = extraFiles.find(
    (file) => !isAllowedAdditionalFixPath(file.path, scopedContext.allowedAdditionalPaths),
  );
  if (disallowed !== undefined) {
    return yield* decline(
      `the fix attempted to modify \`${disallowed.path}\`, which is not an allowed context file.`,
    );
  }
  if (extraFiles.length > 0) {
    const extraOriginals = new Map<string, string>();
    for (const file of extraFiles) {
      const content = yield* input.client.getFileContent(
        input.coordinates,
        file.path,
        pull.head.sha,
      );
      if (Option.isSome(content)) {
        extraOriginals.set(file.path, content.value);
      }
    }
    const appliedExtra = applyFileEdits(extraOriginals, extraFiles);
    if (Result.isFailure(appliedExtra)) {
      return yield* decline(
        `an additional file edit did not apply cleanly (${appliedExtra.failure.join("; ")}).`,
      );
    }
    changes.push(...appliedExtra.success);
  }

  if (changes.length === 0) {
    return yield* decline("the model produced no change.");
  }

  if (input.checkSyntax !== undefined) {
    for (const change of changes) {
      const valid = yield* input.checkSyntax(change.path, change.content);
      if (!valid) {
        return yield* decline(
          `the generated edit introduced a syntax error in \`${change.path}\`.`,
        );
      }
    }
  }

  const sha = yield* input.client.commitFiles(input.coordinates, {
    branch: pull.head.ref,
    message: `fix: ${fix.summary.slice(0, 72)}\n\nApplied by cucabot for review comment ${target.html_url}\nRequested by @${input.author}`,
    changes,
  });
  yield* reply(`✅ Applied in ${sha.slice(0, 7)}: ${fix.explanation}`);
  return { _tag: "Committed", sha } satisfies ReviewFixOutcome;
});
