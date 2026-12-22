/** Posting reviews, resolving fixed threads, and the GitHub check run. */
import { BRAND, isPartlyReviewed } from "@cucabot/contract";
import type { PullRequest } from "@cucabot/github";
import { Cause, Effect, Option, Predicate } from "effect";
import type { DependencyFinding } from "@cucabot/security";
import type { PreparedFinding } from "../finding.ts";
import type { ApprovalDecision, MergeRisk } from "../policy.ts";
import { buildCheckRunOutput, draftComments } from "../render.ts";
import type { FindingRow } from "../ReviewStore.ts";
import { reviewEvent, type Verdict } from "../verdict.ts";
import type { ReviewRequest, ReviewOutcome } from "./types.ts";
import { reviewAvailabilityReason } from "./passes.ts";

const MAX_REACTION_CHECKS = 30;
const FINDING_MARKER = new RegExp(`<!-- ${BRAND.commentMarker}:finding:([a-f0-9]+) -->`);

export const supersededReview = (reviewedSha: string, latestSha: string) =>
  ({
    _tag: "Superseded",
    reason: "superseded by newer commit",
    reviewedSha,
    latestSha,
  }) satisfies ReviewOutcome;

export const cancelledReview: Extract<ReviewOutcome, { readonly _tag: "Cancelled" }> = {
  _tag: "Cancelled",
  reason: "pull request was closed or the job was cancelled",
};

export const cancelledForPull = (pull: PullRequest, onDraft: boolean) =>
  reviewAvailabilityReason(pull, onDraft).pipe(
    Option.map((reason) => ({
      ...cancelledReview,
      reason,
      ...(pull.state !== "open" || pull.merged ? { pull } : {}),
    })),
  );

export const withPublishLock = <A, E>(request: ReviewRequest, effect: Effect.Effect<A, E>) =>
  request.withPublishLock === undefined ? effect : request.withPublishLock(effect);

export const checkReviewTarget = (request: ReviewRequest, expectedSha: string) =>
  Effect.gen(function* () {
    if (yield* request.isCancelled ?? Effect.succeed(false)) {
      return yield* Effect.fail(cancelledReview);
    }
    const latest = yield* request.client.getPull(request.coordinates, request.number);
    const cancelled = cancelledForPull(latest, request.config.reviews.onDraft);
    if (Option.isSome(cancelled)) return yield* Effect.fail(cancelled.value);
    if (latest.head.sha !== expectedSha) {
      return yield* Effect.fail(supersededReview(expectedSha, latest.head.sha));
    }
  });

/** Posts the review (retrying single-line anchors then body-only on 422) and maps comment ids. */
export const postReview = (
  request: ReviewRequest,
  pull: PullRequest,
  body: string,
  prepared: ReadonlyArray<PreparedFinding>,
  verdict: Verdict,
  approval?: ApprovalDecision,
  unreviewedFiles = 0,
) =>
  Effect.gen(function* () {
    const renderOptions = {
      codeSuggestions: request.config.reviews.codeSuggestions,
      reviewFixer: request.config.agents.reviewFixer,
    };
    const comments = draftComments(prepared, renderOptions);
    const singleLineComments = draftComments(
      prepared.map((finding) =>
        finding.endLine !== null &&
        finding.anchorLine !== undefined &&
        finding.endLine > finding.anchorLine
          ? { ...finding, endLine: null, suggestion: null }
          : finding,
      ),
      renderOptions,
    );
    const event = reviewEvent(verdict, request.config.reviews, approval, unreviewedFiles);
    const create = (mode: "full" | "single-line" | "body-only") =>
      withPublishLock(
        request,
        Effect.gen(function* () {
          yield* checkReviewTarget(request, pull.head.sha);
          const selectedComments =
            mode === "body-only" ? [] : mode === "single-line" ? singleLineComments : comments;
          return yield* request.client.createReview(request.coordinates, request.number, {
            commitId: pull.head.sha,
            body:
              mode === "body-only"
                ? `${body}\n\n${comments
                    .map((comment) => `---\n\`${comment.path}:${comment.line}\`\n\n${comment.body}`)
                    .join("\n\n")}`
                : body,
            event,
            comments: selectedComments,
          });
        }),
      );

    const hasMultiLine = comments.some((comment) => comment.startLine !== undefined);
    const reviewId = yield* create("full").pipe(
      Effect.catchIf(
        (error) => error._tag === "GitHubError" && error.status === 422 && comments.length > 0,
        () =>
          hasMultiLine
            ? create("single-line").pipe(
                Effect.catchIf(
                  (error) => error._tag === "GitHubError" && error.status === 422,
                  () => create("body-only"),
                ),
              )
            : create("body-only"),
      ),
    );
    const posted = yield* request.client
      .listReviewCommentsForReview(request.coordinates, request.number, reviewId)
      .pipe(Effect.orElseSucceed(() => []));
    const commentIds = new Map(
      posted.flatMap((comment) => {
        const match = FINDING_MARKER.exec(comment.body);
        return match?.[1] === undefined ? [] : [[match[1], comment.id] as const];
      }),
    );
    return prepared.map((finding) => ({
      finding,
      commentId: commentIds.get(finding.fingerprint) ?? null,
    }));
  });

/** Best-effort auto-resolution of GitHub review threads for findings confirmed fixed in this review. */
export const resolveFixedThreads = (
  request: ReviewRequest,
  fixed: ReadonlyArray<FindingRow>,
  headSha: string,
) => {
  const shortSha = headSha.slice(0, 7);
  const withComments = fixed.filter(
    (finding): finding is FindingRow & { readonly commentId: number } => finding.commentId !== null,
  );
  if (withComments.length === 0) {
    return Effect.void;
  }
  return Effect.forEach(
    withComments,
    (finding) =>
      request.client
        .replyToReviewComment(
          request.coordinates,
          request.number,
          finding.commentId,
          `✅ Fixed in \`${shortSha}\`.`,
        )
        .pipe(Effect.ignore),
    { concurrency: 4, discard: true },
  ).pipe(
    Effect.andThen(
      request.client
        .resolveReviewThreadsByCommentIds(
          request.coordinates,
          request.number,
          withComments.map((finding) => finding.commentId),
        )
        .pipe(Effect.ignore),
    ),
  );
};

export const startCheck = (
  request: ReviewRequest,
  pull: PullRequest,
  fileCount: number,
  externalId?: string,
) =>
  request.client
    .createCheckRun(
      request.coordinates,
      {
        name: BRAND.displayName,
        headSha: pull.head.sha,
        status: "in_progress",
        ...(externalId === undefined ? {} : { externalId }),
        title: "Review in progress",
        summary: `Reviewing ${fileCount} file${fileCount === 1 ? "" : "s"}...`,
      },
      { retry: false },
    )
    .pipe(Effect.option);

export const publishCheck = (
  request: ReviewRequest,
  pull: PullRequest,
  verdict: Verdict,
  prepared: ReadonlyArray<PreparedFinding>,
  secrets: ReadonlyArray<{
    readonly path: string;
    readonly line: number;
    readonly ruleId: string;
    readonly title: string;
    readonly preview: string;
  }>,
  reviewedFiles: number,
  checkRunId: Option.Option<number>,
  detailsUrl?: string,
  extras: {
    readonly risk?: MergeRisk;
    readonly dependencyFindings?: ReadonlyArray<DependencyFinding>;
    readonly unreviewedFiles?: number;
  } = {},
) => {
  const output = buildCheckRunOutput({
    verdict,
    findings: prepared,
    secrets,
    reviewedFiles,
    ...(detailsUrl === undefined ? {} : { detailsUrl }),
    ...extras,
  });
  const input = {
    name: BRAND.displayName,
    headSha: pull.head.sha,
    status: "completed" as const,
    conclusion:
      verdict === "ready_to_merge" && !isPartlyReviewed(verdict, extras.unreviewedFiles ?? 0)
        ? ("success" as const)
        : ("neutral" as const),
    ...(detailsUrl === undefined ? {} : { detailsUrl }),
    title: output.title,
    summary: output.summary,
    ...(output.text === "" ? {} : { text: output.text }),
    ...(output.annotations.length === 0 ? {} : { annotations: output.annotations }),
  };
  return (
    Option.isSome(checkRunId)
      ? request.client.updateCheckRun(request.coordinates, checkRunId.value, input)
      : request.client.createCheckRun(request.coordinates, input, { retry: false })
  ).pipe(Effect.ignore);
};

/** Pure: sanitized failure summary for GitHub Check Runs so internal errors never leak. */
export const sanitizedFailureSummary = (cause: Cause.Cause<unknown>): string => {
  if (Cause.hasInterruptsOnly(cause)) {
    return "The review was interrupted before completion.";
  }
  const error = Cause.squash(cause);
  const tag =
    Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag) ? error._tag : undefined;
  if (tag === "LlmError") {
    return "The review could not be completed due to an LLM provider error.";
  }
  if (tag === "GitHubError") {
    return "The review could not be completed due to a GitHub API error.";
  }
  return "The review could not be completed due to an internal error.";
};

export const supersedeCheck = (
  request: ReviewRequest,
  pull: PullRequest,
  checkRunId: Option.Option<number>,
  latestSha: string,
) =>
  Option.isSome(checkRunId)
    ? request.client
        .updateCheckRun(request.coordinates, checkRunId.value, {
          name: BRAND.displayName,
          headSha: pull.head.sha,
          status: "completed",
          conclusion: "neutral",
          title: "Review superseded",
          summary: `A newer commit (\`${latestSha.slice(0, 7)}\`) was pushed while this review was in progress.`,
        })
        .pipe(Effect.ignore)
    : Effect.void;

export const failCheck = (
  request: ReviewRequest,
  pull: PullRequest,
  checkRunId: Option.Option<number>,
  summary: string,
) =>
  Option.isSome(checkRunId)
    ? request.client
        .updateCheckRun(request.coordinates, checkRunId.value, {
          name: BRAND.displayName,
          headSha: pull.head.sha,
          status: "completed",
          conclusion: "neutral",
          title: "Review failed",
          summary,
        })
        .pipe(Effect.ignore)
    : Effect.void;

export const cancelCheck = (
  request: ReviewRequest,
  pull: PullRequest,
  checkRunId: Option.Option<number>,
  reason = cancelledReview.reason,
) =>
  Option.isSome(checkRunId)
    ? request.client
        .updateCheckRun(request.coordinates, checkRunId.value, {
          name: BRAND.displayName,
          headSha: pull.head.sha,
          status: "completed",
          conclusion: "cancelled",
          title: "Review cancelled",
          summary: `Review stopped (${reason}).`,
        })
        .pipe(Effect.ignore)
    : Effect.void;

/** Comment ids of open findings that a human reacted to with 👎. */
export const thumbsDownComments = (request: ReviewRequest, previous: ReadonlyArray<FindingRow>) =>
  Effect.forEach(
    previous
      .flatMap((finding) =>
        finding.status === "open" && finding.commentId !== null ? [finding.commentId] : [],
      )
      .slice(0, MAX_REACTION_CHECKS),
    (commentId) =>
      request.client.listReactions(request.coordinates, "review", commentId).pipe(
        Effect.map((reactions): ReadonlyArray<number> =>
          reactions.some((reaction) => reaction.content === "-1" && reaction.user?.type !== "Bot")
            ? [commentId]
            : [],
        ),
        Effect.orElseSucceed((): ReadonlyArray<number> => []),
      ),
    { concurrency: 4 },
  ).pipe(Effect.map((ids) => ids.flat()));
