/** Review scope, model passes, and graph context for the changed files. */
import {
  extractEnclosingItems,
  filterContextForFiles,
  renderContext,
  type ReviewContext,
} from "@cucabot/code-graph";
import type { ReviewSettings } from "@cucabot/config";
import {
  type ChangedFile,
  changedLineRanges,
  type GitHubClient,
  type GitHubError,
  type PullRequest,
  type RepoCoordinates,
  toChangedFile,
} from "@cucabot/github";
import type { Llm } from "@cucabot/llm";
import { Effect, Option, Result } from "effect";
import { type ReviewFinding, ReviewPassResult } from "../finding.ts";
import { batchFiles } from "../plan.ts";
import { reviewPasses, reviewPrompt, systemPrompt } from "../prompts.ts";
import type { PullRequestRow } from "../ReviewStore.ts";
import type { ReviewRequest } from "./types.ts";

export const BATCH_TOKENS = 24_000;
export const PASS_CONCURRENCY = 3;

/** Pure: reasons an automatic review should not run. */
export const reviewAvailabilityReason = (
  pull: PullRequest,
  onDraft: boolean,
): Option.Option<string> => {
  if (pull.merged) return Option.some("pull request was merged");
  if (pull.state !== "open") return Option.some("pull request is not open");
  return pull.draft && !onDraft ? Option.some("draft pull requests are skipped") : Option.none();
};

export const exclusionReason = (
  pull: PullRequest,
  settings: ReviewSettings,
  manual: boolean,
): Option.Option<string> => {
  const unavailable = reviewAvailabilityReason(pull, settings.onDraft);
  if (Option.isSome(unavailable)) return unavailable;
  if (manual) {
    return Option.none();
  }
  const label = pull.labels.find((candidate) => settings.excludedLabels.includes(candidate.name));
  if (label !== undefined) {
    return Option.some(`excluded label "${label.name}"`);
  }
  return settings.excludedUsers.includes(pull.user.login)
    ? Option.some(`excluded user "${pull.user.login}"`)
    : Option.none();
};

export interface Scope {
  readonly allFiles: ReadonlyArray<ChangedFile>;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly incremental: boolean;
  /** Paths changed since the previous review (incremental reviews only). */
  readonly touchedSinceLastReview: ReadonlySet<string>;
  /** Paths explicitly removed since the previous review (incremental reviews only). */
  readonly removedSinceLastReview: ReadonlySet<string>;
  /** Diff patches per path from the incremental comparison, when available. */
  readonly incrementalPatches: ReadonlyMap<string, string>;
}

export interface SharedPrompt {
  readonly title: string;
  readonly description: string;
  readonly reviewContext: ReviewContext;
  readonly guidelines: string;
  readonly memories: string;
  readonly research?: string;
  readonly removedFiles: ReadonlyArray<string>;
}

/** Changed files of a pull request, parsed into hunks. */
export const pullChangedFiles = (
  client: GitHubClient,
  coordinates: RepoCoordinates,
  number: number,
) =>
  client.listPullFiles(coordinates, number).pipe(Effect.map((files) => files.map(toChangedFile)));

/**
 * Chooses what to review: everything, or only files touched since the last
 * reviewed commit. A force-push (non-ancestor) falls back to a full review.
 */
export const scopeFor = (
  request: ReviewRequest,
  pull: PullRequest,
  row: PullRequestRow,
): Effect.Effect<Result.Result<Scope, string>, GitHubError> =>
  Effect.gen(function* () {
    const all = yield* pullChangedFiles(request.client, request.coordinates, request.number);
    const full: Scope = {
      allFiles: all,
      files: all,
      incremental: false,
      touchedSinceLastReview: new Set(),
      removedSinceLastReview: new Set(),
      incrementalPatches: new Map(),
    };
    const last = row.lastReviewedSha;
    if (request.mode === "full" || last === null) {
      return Result.succeed(full);
    }
    if (last === pull.head.sha) {
      return request.manual ? Result.succeed(full) : Result.fail("head commit already reviewed");
    }
    const comparison = yield* request.client.compare(request.coordinates, last, pull.head.sha).pipe(
      Effect.catchIf(
        (error) => error.isNotFound,
        () => Effect.succeed(undefined),
      ),
    );
    if (comparison === undefined || comparison.status !== "ahead") {
      return Result.succeed(full);
    }
    const touched = new Set(comparison.files.map((file) => file.filename));
    const removedSinceLastReview = new Set(
      comparison.files.filter((file) => file.status === "removed").map((file) => file.filename),
    );
    const incrementalPatches = new Map(
      comparison.files.flatMap((file) =>
        file.patch === undefined ? [] : [[file.filename, file.patch] as const],
      ),
    );
    return Result.succeed({
      allFiles: all,
      files: all.filter((file) => touched.has(file.path)),
      incremental: true,
      touchedSinceLastReview: touched,
      removedSinceLastReview,
      incrementalPatches,
    });
  });

/** Runs every review pass over every batch (prefix-cache friendly); tolerates partial failures. */
export const runPasses = (
  llm: Llm,
  sensitivity: ReviewSettings["sensitivity"],
  files: ReadonlyArray<ChangedFile>,
  shared: SharedPrompt,
) =>
  Effect.gen(function* () {
    const batches = batchFiles(files, BATCH_TOKENS);
    const passes = reviewPasses(sensitivity, files);
    const tasks = batches.flatMap((batch) => {
      const batchPaths = new Set(batch.map((file) => file.path));
      const scopedContext =
        batches.length === 1
          ? renderContext(shared.reviewContext)
          : renderContext(filterContextForFiles(shared.reviewContext, batchPaths));
      return passes.map((pass) =>
        llm
          .generateObject({
            name: `review_${pass.id}`,
            schema: ReviewPassResult,
            system: systemPrompt(pass),
            prompt: reviewPrompt({
              title: shared.title,
              description: shared.description,
              files: batch,
              context: scopedContext,
              guidelines: shared.guidelines,
              memories: shared.memories,
              ...(shared.research === undefined ? {} : { research: shared.research }),
              removedFiles: shared.removedFiles,
              pass,
            }),
          })
          .pipe(Effect.map((result) => result.findings)),
      );
    });
    const results = yield* Effect.forEach(tasks, (task) => Effect.result(task), {
      concurrency: PASS_CONCURRENCY,
    });
    const successes = results.flatMap((result) =>
      Result.isSuccess(result) ? [result.success] : [],
    );
    const [firstFailure] = results.flatMap((result) =>
      Result.isFailure(result) ? [result.failure] : [],
    );
    if (successes.length === 0 && firstFailure !== undefined) {
      return yield* Effect.fail(firstFailure);
    }
    if (firstFailure !== undefined) {
      yield* Effect.logWarning(`Some review passes failed: ${firstFailure.message}`);
    }
    return successes.flat() satisfies ReadonlyArray<ReviewFinding>;
  });

/** Builds lightweight file-header context even when the repository code graph is not indexed. */
export const unindexedContextFor = <E>(
  files: ReadonlyArray<ChangedFile>,
  readFile: (path: string) => Effect.Effect<Option.Option<string>, E>,
): Effect.Effect<ReviewContext, E> =>
  Effect.forEach(
    files.filter((file) => file.hunks.length > 0).slice(0, 15),
    (file) =>
      readFile(file.path).pipe(
        Effect.map((content) =>
          Option.match(content, {
            onNone: () => [],
            onSome: (source) =>
              extractEnclosingItems(file.path, source, changedLineRanges(file), []),
          }),
        ),
      ),
    { concurrency: 4 },
  ).pipe(
    Effect.map((nested): ReviewContext => ({
      changedSymbols: [],
      items: nested.flat(),
      dependents: [],
      tests: [],
    })),
  );
