import type { RepoConfig } from "@cucabot/config";
import { BRAND } from "@cucabot/contract";
import {
  type GitHubClient,
  hasMarker,
  type PullRequest,
  type RepoCoordinates,
  withMarker,
} from "@cucabot/github";
import { exclusionReason } from "@cucabot/review";
import { Effect, Option } from "effect";

export const STATUS_MARKER = "status";

export type WorkingStatusKind =
  | "pr_open"
  | "pr_sync"
  | "review"
  | "summary"
  | "release_notes"
  | "compliance"
  | "answer"
  | "review_fix";

export type AutoPullTrigger = "opened" | "reopened" | "ready_for_review" | "synchronize";

export const isAutoPullTrigger = (value: string): value is AutoPullTrigger =>
  value === "opened" ||
  value === "reopened" ||
  value === "ready_for_review" ||
  value === "synchronize";

export interface WorkingStatusInput {
  readonly kind: WorkingStatusKind;
  readonly headSha?: string;
  readonly author?: string;
}

export interface PrStatusPlan {
  readonly willReview: boolean;
  readonly willSummarize: boolean;
  /** Which job owns clearing the PR status comment (never both, never neither when active). */
  readonly owner: "review" | "summary" | "none";
  readonly workingBody: Option.Option<string>;
}

/** Pure: whether a review trigger should run under the repository settings. */
export const shouldAutoReview = (trigger: string, config: RepoConfig): boolean => {
  const { auto, onPush, afterWorkflow } = config.reviews;
  if (trigger === "command") {
    return true;
  }
  if (trigger === "workflow") {
    return afterWorkflow;
  }
  if (!auto || afterWorkflow) {
    return false;
  }
  return trigger !== "synchronize" || onPush;
};

const shortSha = (sha: string | undefined): string =>
  sha === undefined || sha === "" ? "" : ` \`${sha.slice(0, 7)}\``;

const forAuthor = (author: string | undefined): string =>
  author === undefined || author === "" ? "" : ` for @${author}`;

/** Pure: immediate PR comment body letting the user know the bot is working. */
export const renderWorkingStatus = (input: WorkingStatusInput): string => {
  const name = `**${BRAND.displayName}**`;
  let line: string;
  switch (input.kind) {
    case "pr_open":
      line = `⏳ ${name} is reviewing${shortSha(input.headSha)} and generating a summary...`;
      break;
    case "pr_sync":
      line = `⏳ ${name} is reviewing the latest changes${shortSha(input.headSha)}...`;
      break;
    case "review":
      line = `⏳ ${name} is reviewing this pull request${shortSha(input.headSha)}${forAuthor(input.author)}...`;
      break;
    case "summary":
      line = `⏳ ${name} is generating a summary${shortSha(input.headSha)}${forAuthor(input.author)}...`;
      break;
    case "release_notes":
      line = `⏳ ${name} is drafting release notes${forAuthor(input.author)}...`;
      break;
    case "compliance":
      line = `⏳ ${name} is running a compliance scan${forAuthor(input.author)}...`;
      break;
    case "answer":
      line = `⏳ ${name} is looking into your question${forAuthor(input.author)}...`;
      break;
    case "review_fix":
      line = `⏳ ${name} is preparing a fix${forAuthor(input.author)}...`;
      break;
  }
  return withMarker(STATUS_MARKER, line);
};

/** Pure: replaces the working status with a concise notice (e.g. skip or configuration error). */
export const renderStatusNotice = (message: string): string => withMarker(STATUS_MARKER, message);

/**
 * Pure: single source of truth for automatic PR status-comment eligibility,
 * message text, and which job owns clearing the sticky status comment.
 */
export const planPrStatus = (
  pull: PullRequest,
  trigger: AutoPullTrigger,
  config: RepoConfig,
): PrStatusPlan => {
  const willReview =
    shouldAutoReview(trigger, config) &&
    Option.isNone(exclusionReason(pull, config.reviews, false));
  const willSummarize = trigger !== "synchronize" && config.summary.auto;
  if (!willReview && !willSummarize) {
    return { willReview, willSummarize, owner: "none", workingBody: Option.none() };
  }
  const owner = willReview ? "review" : "summary";
  const kind: WorkingStatusKind =
    willReview && willSummarize
      ? "pr_open"
      : willReview
        ? trigger === "synchronize"
          ? "pr_sync"
          : "review"
        : "summary";
  return {
    willReview,
    willSummarize,
    owner,
    workingBody: Option.some(renderWorkingStatus({ kind, headSha: pull.head.sha })),
  };
};

export type StatusClient = Pick<
  GitHubClient,
  "listIssueComments" | "createIssueComment" | "updateIssueComment" | "deleteIssueComment"
>;

const isOwnBotComment = (
  user: { readonly login: string; readonly type: string } | null,
  ownerBotLogin: string,
): boolean => user !== null && user.type === "Bot" && user.login === ownerBotLogin;

const findStatusComments = (
  client: StatusClient,
  coordinates: RepoCoordinates,
  number: number,
  ownerBotLogin: string,
) =>
  client
    .listIssueComments(coordinates, number)
    .pipe(
      Effect.map((comments) =>
        comments.filter(
          (comment) =>
            isOwnBotComment(comment.user, ownerBotLogin) && hasMarker(STATUS_MARKER, comment.body),
        ),
      ),
    );

/**
 * Posts (or updates) a single sticky status comment authored by this bot on a PR
 * so the user sees immediate feedback without accumulating duplicates.
 */
export const upsertStatusComment = (
  client: StatusClient,
  coordinates: RepoCoordinates,
  number: number,
  body: string,
  ownerBotLogin: string,
) =>
  Effect.gen(function* () {
    const existing = yield* findStatusComments(client, coordinates, number, ownerBotLogin).pipe(
      Effect.orElseSucceed(() => []),
    );
    const latest = existing.at(-1);
    if (latest !== undefined) {
      return yield* client.updateIssueComment(coordinates, latest.id, body).pipe(
        Effect.catchIf(
          (error) => error.status === 404,
          () => client.createIssueComment(coordinates, number, body),
        ),
      );
    }
    return yield* client.createIssueComment(coordinates, number, body);
  });

/** Best-effort removal of this bot's active status comments once the real response is posted. */
export const clearStatusComment = (
  client: StatusClient,
  coordinates: RepoCoordinates,
  number: number,
  ownerBotLogin: string,
): Effect.Effect<void> =>
  findStatusComments(client, coordinates, number, ownerBotLogin).pipe(
    Effect.flatMap((comments) =>
      Effect.forEach(
        comments,
        (comment) => client.deleteIssueComment(coordinates, comment.id).pipe(Effect.ignore),
        { discard: true },
      ),
    ),
    Effect.ignore,
  );
