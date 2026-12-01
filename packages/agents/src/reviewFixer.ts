import type { GitHubClient, RepoCoordinates } from "@cucabot/github";
import type { Llm } from "@cucabot/llm";
import { Effect, Option, Result, Schema } from "effect";
import { applyEdits, renderFiles, SearchReplace } from "./edits.ts";

export const ReviewFix = Schema.Struct({
  summary: Schema.String.annotate({
    description: "One sentence describing the fix for the commit message",
  }),
  explanation: Schema.String,
  edits: Schema.Array(SearchReplace),
});

export interface ReviewFixInput {
  readonly client: GitHubClient;
  readonly coordinates: RepoCoordinates;
  readonly number: number;
  readonly commentId: number;
  readonly instruction: string;
  readonly author: string;
  readonly llm: Llm;
  readonly context: string;
}

export type ReviewFixOutcome =
  | { readonly _tag: "Committed"; readonly sha: string }
  | { readonly _tag: "Declined"; readonly reason: string };

const SYSTEM = `You apply a reviewer's requested change to a single file with a minimal, correct edit.
Keep the existing style. Do not refactor unrelated code. Edits must use exact snippets from the file.`;

/** Human-triggered: commits a fix for a review comment ("cucabot fix this"). Never runs automatically. */
export const applyReviewFix = Effect.fn("applyReviewFix")(function* (input: ReviewFixInput) {
  const comment = yield* input.client.getReviewComment(input.coordinates, input.commentId);
  const target =
    comment.in_reply_to_id === undefined
      ? comment
      : yield* input.client.getReviewComment(input.coordinates, comment.in_reply_to_id);
  const reply = (body: string) =>
    input.client.replyToReviewComment(input.coordinates, input.number, input.commentId, body);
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
      input.context === "" ? "" : `# Related code\n${input.context}`,
      `# Current file\n${renderFiles(new Map([[target.path, original.value]]))}`,
    ]
      .filter((part) => part !== "")
      .join("\n\n"),
  });

  const updated = applyEdits(original.value, fix.edits);
  if (Result.isFailure(updated)) {
    return yield* decline(`the generated edit did not apply cleanly (${updated.failure}).`);
  }
  if (updated.success === original.value) {
    return yield* decline("the model produced no change.");
  }
  const sha = yield* input.client.commitFiles(input.coordinates, {
    branch: pull.head.ref,
    message: `fix: ${fix.summary.slice(0, 72)}\n\nApplied by cucabot for review comment ${target.html_url}\nRequested by @${input.author}`,
    changes: [{ path: target.path, content: updated.success }],
  });
  yield* reply(`✅ Applied in ${sha.slice(0, 7)}: ${fix.explanation}`);
  return { _tag: "Committed", sha } satisfies ReviewFixOutcome;
});
