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

const SYSTEM = `You are cucabot, replying to a developer inside a pull request review or comment thread.
Answer directly and concisely using the thread conversation, the diff, team knowledge and codebase context.
Cite files as path:line. If the developer states a team convention or nuance, acknowledge it concisely. If information is missing, say so instead of guessing.`;

/** Answers a question or follow-up comment in a PR thread, replying in the same thread for review comments. */
export const answerQuestion = Effect.fn("answerQuestion")(function* (input: AnswerInput) {
  const pull = yield* input.client.getPull(input.coordinates, input.number);
  let replyTargetId = input.commentId;
  let thread = "";

  if (input.commentKind === "review") {
    const allReviewComments = yield* input.client.listReviewComments(
      input.coordinates,
      input.number,
    );
    const current =
      allReviewComments.find((item) => item.id === input.commentId) ??
      (yield* input.client.getReviewComment(input.coordinates, input.commentId));
    const rootId = current.in_reply_to_id ?? current.id;
    replyTargetId = rootId;
    const threadComments = allReviewComments
      .filter((item) => item.id === rootId || item.in_reply_to_id === rootId)
      .toSorted((left, right) => left.id - right.id);
    const messages = threadComments
      .map((item) => `@${item.user?.login ?? "unknown"}: ${truncate(item.body, 1500)}`)
      .join("\n\n");
    const hunk = current.diff_hunk.trim();
    thread = [
      `File: ${current.path}${current.line === null ? "" : `:${current.line}`}`,
      hunk === "" ? "" : `\`\`\`diff\n${hunk}\n\`\`\``,
      messages,
    ]
      .filter((part) => part !== "")
      .join("\n\n");
  } else {
    thread = (yield* input.client.listIssueComments(input.coordinates, input.number))
      .slice(-10)
      .map((comment) => `@${comment.user?.login ?? "unknown"}: ${truncate(comment.body, 1500)}`)
      .join("\n\n");
  }

  const answer = yield* input.llm.generateText({
    system: SYSTEM,
    prompt: [
      `# PR: ${pull.title}\n${truncate(pull.body ?? "", 3000)}`,
      thread === "" ? "" : `# Conversation\n${thread}`,
      input.memories === "" ? "" : `# Team knowledge\n${input.memories}`,
      input.context === "" ? "" : `# Codebase context\n${input.context}`,
      `# Diff\n${truncate(input.files.map(renderNumberedDiff).join("\n\n"), 60_000)}`,
      `# Latest message from @${input.author}\n${input.question}`,
    ]
      .filter((part) => part !== "")
      .join("\n\n"),
  });
  const body = `@${input.author} ${answer}`;
  yield* input.commentKind === "review"
    ? input.client.replyToReviewComment(input.coordinates, input.number, replyTargetId, body)
    : input.client.createIssueComment(input.coordinates, input.number, body);
  return answer;
});
