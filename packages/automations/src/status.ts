import type { RepoConfig } from "@cucabot/config";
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
const REVIEW_STATUS_MARKER = "review-status";
const reviewStatusMarker = (key: string) => `${REVIEW_STATUS_MARKER}:${encodeURIComponent(key)}`;

export type WorkingStatusKind =
  | "pr_open"
  | "review"
  | "rereview"
  | "rereview_full"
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

const WORKING_STATUS: Readonly<Record<WorkingStatusKind, string>> = {
  pr_open:
    "🔍 Reviewing your pull request and generating a summary — usually done in a couple of minutes.",
  review: "🔍 Reviewing your pull request — usually done in a couple of minutes.",
  rereview: "🔄 Re-reviewing your latest changes — usually done in a couple of minutes.",
  rereview_full: "🔄 Re-reviewing this pull request — usually done in a couple of minutes.",
  summary: "📝 Generating a PR summary — usually done in under a minute.",
  release_notes: "📝 Drafting release notes — usually done in under a minute.",
  compliance: "🛡️ Running a compliance scan — usually done in a couple of minutes.",
  answer: "💬 Looking into your question — back in a moment.",
  review_fix: "🔧 Preparing a fix — usually done in a minute or two.",
};

/** Pure: immediate PR comment body letting the user know the bot is working. */
export const renderWorkingStatus = (kind: WorkingStatusKind): string =>
  withMarker(STATUS_MARKER, WORKING_STATUS[kind]);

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
          ? "rereview"
          : "review"
        : "summary";
  return {
    willReview,
    willSummarize,
    owner,
    workingBody: Option.some(renderWorkingStatus(kind)),
  };
};

/**
 * Pure: whether a ReviewPullRequest job owns clearing the PR status comment.
 * Avoids wiping an active status comment when a no-op trigger (like synchronize
 * with onPush disabled) neither posted a status comment nor runs a review.
 */
export const reviewOwnsStatus = (
  pull: PullRequest,
  trigger: string,
  repoConfig: RepoConfig,
  dbConfig: RepoConfig,
): boolean => {
  if (trigger === "command") {
    return true;
  }
  if (!isAutoPullTrigger(trigger)) {
    return false;
  }
  const repoPlan = planPrStatus(pull, trigger, repoConfig);
  if (repoPlan.owner === "summary") {
    return false;
  }
  return repoPlan.owner === "review" || planPrStatus(pull, trigger, dbConfig).owner === "review";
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

const ownedStatus = (body: string, reviewKey?: string): boolean =>
  reviewKey === undefined
    ? !hasMarker(REVIEW_STATUS_MARKER, body)
    : hasMarker(reviewStatusMarker(reviewKey), body);

export const createReviewStatus = (
  client: StatusClient,
  coordinates: RepoCoordinates,
  number: number,
  body: string,
  reviewKey: string,
) =>
  client.createIssueComment(
    coordinates,
    number,
    withMarker(REVIEW_STATUS_MARKER, withMarker(reviewStatusMarker(reviewKey), body)),
    { retry: false },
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
  reviewKey?: string,
  options?: { readonly retry?: boolean },
) =>
  Effect.gen(function* () {
    const existing = yield* findStatusComments(client, coordinates, number, ownerBotLogin).pipe(
      Effect.orElseSucceed(() => []),
    );
    const latest = existing.findLast((comment) => ownedStatus(comment.body, reviewKey));
    if (reviewKey !== undefined) {
      if (latest !== undefined) {
        return latest;
      }
      // Each review owns a distinct comment ID so older jobs can safely finish
      // while a newer job is taking over the working status.
      return yield* createReviewStatus(client, coordinates, number, body, reviewKey);
    }
    if (latest !== undefined) {
      return yield* client.updateIssueComment(coordinates, latest.id, body, options).pipe(
        Effect.catchIf(
          (error) => error.status === 404,
          () => client.createIssueComment(coordinates, number, body, options),
        ),
      );
    }
    return yield* client.createIssueComment(coordinates, number, body, options);
  });

/** Best-effort removal of this bot's active status comments once the real response is posted. */
export const clearStatusComment = (
  client: StatusClient,
  coordinates: RepoCoordinates,
  number: number,
  ownerBotLogin: string,
  reviewKey?: string,
): Effect.Effect<void> =>
  findStatusComments(client, coordinates, number, ownerBotLogin).pipe(
    Effect.flatMap((comments) =>
      Effect.forEach(
        comments.filter((comment) => ownedStatus(comment.body, reviewKey)),
        (comment) => client.deleteIssueComment(coordinates, comment.id).pipe(Effect.ignore),
        { discard: true },
      ),
    ),
    Effect.ignore,
  );

/** Legacy jobs had no key and shared a comment with other automations. */
export const clearCancelledReviewStatus = (
  client: StatusClient,
  coordinates: RepoCoordinates,
  number: number,
  ownerBotLogin: string,
  reviewKeys: ReadonlySet<string | undefined>,
) =>
  findStatusComments(client, coordinates, number, ownerBotLogin).pipe(
    Effect.flatMap((comments) =>
      Effect.forEach(
        comments.filter((comment) =>
          [...reviewKeys].some(
            (key) =>
              ownedStatus(comment.body, key) &&
              (key !== undefined ||
                (["pr_open", "review", "rereview", "rereview_full"] as const).some(
                  (kind) => comment.body.trim() === renderWorkingStatus(kind).trim(),
                )),
          ),
        ),
        (comment) =>
          client.deleteIssueComment(coordinates, comment.id).pipe(
            Effect.catchIf(
              (error) => error.status === 404,
              () => Effect.void,
            ),
          ),
        { discard: true },
      ),
    ),
  );

export const updateReviewStatus = (
  client: StatusClient,
  coordinates: RepoCoordinates,
  number: number,
  body: string,
  ownerBotLogin: string,
  reviewKey?: string,
  options?: { readonly retry?: boolean },
): Effect.Effect<void> =>
  findStatusComments(client, coordinates, number, ownerBotLogin).pipe(
    Effect.flatMap((comments) => {
      const comment = comments.findLast((entry) => ownedStatus(entry.body, reviewKey));
      return comment === undefined
        ? Effect.void
        : client.updateIssueComment(coordinates, comment.id, body, options).pipe(Effect.asVoid);
    }),
    Effect.ignore,
  );
