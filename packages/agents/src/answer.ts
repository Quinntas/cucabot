import { truncate } from "@cucabot/core";
import {
  type ChangedFile,
  type CommentKind,
  type GitHubClient,
  type RepoCoordinates,
  renderNumberedDiff,
} from "@cucabot/github";
import type { Llm } from "@cucabot/llm";
import { Effect } from "effect";

export interface AnswerInput {
  readonly client: GitHubClient;
  readonly coordinates: RepoCoordinates;
  readonly number: number;
  readonly commentId: number;
  readonly commentKind: CommentKind;
  readonly question: string;
  readonly author: string;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly context: string;
  readonly memories: string;
  readonly llm: Llm;
}

const SYSTEM = `You are cucabot, answering a developer's question inside a pull request.
Answer directly and concisely using the diff, the conversation and the codebase context.
Cite files as path:line. If the information is not available, say so instead of guessing.`;

/** Answers a free-form question asked in a PR thread. */
export const answerQuestion = Effect.fn("answerQuestion")(function* (input: AnswerInput) {
  const pull = yield* input.client.getPull(input.coordinates, input.number);
  const thread =
    input.commentKind === "review"
      ? (yield* input.client.getReviewComment(input.coordinates, input.commentId)).diff_hunk
      : (yield* input.client.listIssueComments(input.coordinates, input.number))
          .slice(-10)
          .map((comment) => `@${comment.user?.login ?? "unknown"}: ${truncate(comment.body, 1500)}`)
          .join("\n\n");
  const answer = yield* input.llm.generateText({
    system: SYSTEM,
    prompt: [
      `# PR: ${pull.title}\n${truncate(pull.body ?? "", 3000)}`,
      thread === "" ? "" : `# Conversation\n${thread}`,
      input.memories === "" ? "" : `# Team knowledge\n${input.memories}`,
      input.context === "" ? "" : `# Codebase context\n${input.context}`,
      `# Diff\n${truncate(input.files.map(renderNumberedDiff).join("\n\n"), 60_000)}`,
      `# Question from @${input.author}\n${input.question}`,
    ]
      .filter((part) => part !== "")
      .join("\n\n"),
  });
  const body = `@${input.author} ${answer}`;
  yield* input.commentKind === "review"
    ? input.client.replyToReviewComment(input.coordinates, input.number, input.commentId, body)
    : input.client.createIssueComment(input.coordinates, input.number, body);
  return answer;
});
