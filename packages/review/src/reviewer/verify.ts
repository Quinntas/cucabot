/** Second-opinion checks: confirm new findings and findings a push may have fixed. */
import { sliceLines } from "@cucabot/code-graph";
import type { ReviewSettings } from "@cucabot/config";
import { type ChangedFile, renderNumberedDiff, type ReviewComment } from "@cucabot/github";
import { type AppliedGuideline, renderGuidelines } from "@cucabot/guidelines";
import type { Llm } from "@cucabot/llm";
import { Effect, Option } from "effect";
import {
  type CandidateFinding,
  FixedVerificationResult,
  type ReviewFinding,
  VerificationResult,
} from "../finding.ts";
import { dedupe, worthVerifying } from "../postprocess.ts";
import {
  type EarlierFinding,
  FIXED_VERIFICATION_SYSTEM,
  type FixedVerificationCandidate,
  fixedVerificationPrompt,
  VERIFICATION_SYSTEM,
  verificationPrompt,
} from "../prompts.ts";
import type { FindingRow } from "../ReviewStore.ts";
import { PASS_CONCURRENCY } from "./passes.ts";

const VERIFY_EXCERPT_RADIUS = 40;
const MAX_VERIFY_DIFF_CHARS = 4_000;

export const VERIFY_BATCH_SIZE = 12;
export const MAX_VERIFY_SPAN = 60;

export const chunkItems = <T>(
  items: ReadonlyArray<T>,
  size: number,
): ReadonlyArray<ReadonlyArray<T>> =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );

/**
 * Pure: the parts of a file's diff that delete lines between `start` and `end` (new-side
 * numbers). The excerpt shows the new code only, so a removed guard is invisible without them.
 */
export const deletionsNear = (
  file: ChangedFile,
  start: number,
  end: number,
): ReadonlyArray<string> =>
  file.hunks.flatMap((hunk) => {
    let position = hunk.newStart;
    const lines = hunk.lines.filter((line) => {
      // Deleted lines have no new-side number: they sit just before the next new line.
      const at = line.newLine ?? position;
      if (line.newLine !== undefined) position = line.newLine + 1;
      return at >= start && at <= end;
    });
    return lines.some((line) => line.kind === "delete")
      ? [
          renderNumberedDiff({ ...file, hunks: [{ ...hunk, lines }] }).slice(
            0,
            MAX_VERIFY_DIFF_CHARS,
          ),
        ]
      : [];
  });

const MAX_EARLIER_FINDINGS = 40;
const MAX_REPLIES = 3;
const MAX_EARLIER_CHARS = 600;

/**
 * Pure: the findings already posted on a pull request, newest first, with the last human
 * replies in each thread. Fixed ones are left out, so a problem that comes back is new again.
 */
export const earlierFindingsFor = (
  previous: ReadonlyArray<FindingRow>,
  comments: ReadonlyArray<ReviewComment>,
): ReadonlyArray<EarlierFinding> => {
  const replies = Map.groupBy(
    comments.filter((comment) => comment.user !== null && comment.user.type !== "Bot"),
    (comment) => comment.in_reply_to_id,
  );
  return previous
    .filter((item) => item.status !== "fixed")
    .toSorted((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
    .slice(0, MAX_EARLIER_FINDINGS)
    .map((item) => ({
      fingerprint: item.fingerprint,
      path: item.path,
      line: item.line,
      status: item.status,
      title: item.title,
      body: item.body.slice(0, MAX_EARLIER_CHARS),
      replies: (item.commentId === null ? [] : (replies.get(item.commentId) ?? []))
        .toSorted((left, right) => left.id - right.id)
        .slice(-MAX_REPLIES)
        .map((reply) => reply.body.trim().slice(0, MAX_EARLIER_CHARS)),
    }));
};

/**
 * Second-opinion pass: checks candidate findings against the source and deleted lines
 * around each cited line to remove false positives, tighten prose, and calibrate
 * severity, evidence and blocker flags. Links candidates that repeat an `earlier` finding
 * to it. Falls back cleanly on failure.
 */
export const verifyCandidates = <E>(input: {
  readonly llm: Llm;
  readonly title: string;
  readonly candidates: ReadonlyArray<ReviewFinding>;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly sensitivity: ReviewSettings["sensitivity"];
  readonly guidelines: ReadonlyArray<AppliedGuideline>;
  readonly memories: string;
  readonly earlier?: ReadonlyArray<EarlierFinding>;
  readonly readFile: (path: string) => Effect.Effect<Option.Option<string>, E>;
}): Effect.Effect<ReadonlyArray<CandidateFinding>> =>
  Effect.gen(function* () {
    const earlier = input.earlier ?? [];
    const fileByPath = new Map(input.files.map((file) => [file.path, file]));
    const prelim = dedupe(
      input.candidates
        .filter((finding) => fileByPath.has(finding.path))
        .filter((finding) => worthVerifying(finding, input.sensitivity)),
    );
    if (prelim.length === 0) {
      return prelim;
    }
    const excerptFiles = [...new Set(prelim.map((finding) => finding.path))];
    const contents = yield* Effect.forEach(
      excerptFiles,
      (path) =>
        input.readFile(path).pipe(
          Effect.map((content) => [path, Option.getOrUndefined(content)] as const),
          Effect.orElseSucceed(() => [path, undefined] as const),
        ),
      { concurrency: 4 },
    );
    const sourceByPath = new Map(contents);
    const enriched = prelim.map((finding) => {
      const source = sourceByPath.get(finding.path);
      const boundedEnd = Math.min(
        finding.line + MAX_VERIFY_SPAN,
        Math.max(finding.line, finding.endLine ?? finding.line),
      );
      const start = Math.max(1, finding.line - VERIFY_EXCERPT_RADIUS);
      const end = boundedEnd + VERIFY_EXCERPT_RADIUS;
      const file = fileByPath.get(finding.path);
      return {
        finding,
        excerpt: source === undefined ? "" : sliceLines(source, start, end),
        diffs: file === undefined ? [] : deletionsNear(file, start, end),
      };
    });

    const batches = chunkItems(enriched, VERIFY_BATCH_SIZE);
    const verifiedBatches = yield* Effect.forEach(
      batches,
      (batch) =>
        input.llm
          .generateObject({
            name: "review_verify",
            schema: VerificationResult,
            system: VERIFICATION_SYSTEM,
            prompt: verificationPrompt({
              title: input.title,
              candidates: batch,
              guidelines: renderGuidelines(
                input.guidelines,
                batch.map(({ finding }) => finding.path),
              ),
              memories: input.memories,
              earlier,
            }),
          })
          .pipe(
            Effect.map((result) =>
              result.findings.map(({ repeatOf, ...finding }): CandidateFinding => {
                const match = repeatOf === null ? undefined : earlier[repeatOf - 1];
                return match === undefined ? finding : { ...finding, repeatOf: match.fingerprint };
              }),
            ),
            Effect.catchTag("LlmError", (error) =>
              Effect.logWarning(
                `Verification pass failed, keeping candidates: ${error.message}`,
              ).pipe(Effect.as(batch.map((entry): CandidateFinding => entry.finding))),
            ),
          ),
      { concurrency: PASS_CONCURRENCY },
    );
    return verifiedBatches.flat();
  });

export const FIXED_EXCERPT_RADIUS = 35;

/**
 * Explicitly verifies whether previously open findings were actually fixed at the
 * new head commit. Fails safe to `[]` so unrelated edits or transient errors never
 * close still-valid GitHub review threads.
 */
export const verifyResolvedFindings = <E>(input: {
  readonly llm: Llm;
  readonly title: string;
  readonly candidates: ReadonlyArray<FindingRow>;
  readonly allFiles: ReadonlyArray<ChangedFile>;
  readonly removedSinceLastReview: ReadonlySet<string>;
  readonly incrementalPatches: ReadonlyMap<string, string>;
  readonly readFile: (path: string) => Effect.Effect<Option.Option<string>, E>;
}): Effect.Effect<ReadonlyArray<FindingRow>> =>
  Effect.gen(function* () {
    if (input.candidates.length === 0) {
      return [];
    }
    type FileLookup =
      | { readonly _tag: "found"; readonly source: string }
      | { readonly _tag: "missing" }
      | { readonly _tag: "failed" };
    const fileByPath = new Map(input.allFiles.map((file) => [file.path, file] as const));
    const uniquePaths = [...new Set(input.candidates.map((item) => item.path))];
    const contents = yield* Effect.forEach(
      uniquePaths,
      (path) =>
        input.readFile(path).pipe(
          Effect.map((content): readonly [string, FileLookup] => [
            path,
            Option.match(content, {
              onNone: () => ({ _tag: "missing" }),
              onSome: (source) => ({ _tag: "found", source }),
            }),
          ]),
          Effect.orElseSucceed((): readonly [string, FileLookup] => [path, { _tag: "failed" }]),
        ),
      { concurrency: 4 },
    );
    const lookupByPath = new Map(contents);

    const verifiable: Array<FixedVerificationCandidate> = [];
    for (const item of input.candidates) {
      const file = fileByPath.get(item.path);
      const lookup = lookupByPath.get(item.path) ?? { _tag: "failed" };
      const removed = file?.status === "removed" || input.removedSinceLastReview.has(item.path);
      const source = lookup._tag === "found" ? lookup.source : undefined;
      const excerpt =
        source === undefined
          ? ""
          : item.line === null
            ? sliceLines(source, 1, FIXED_EXCERPT_RADIUS * 2)
            : sliceLines(
                source,
                Math.max(1, item.line - FIXED_EXCERPT_RADIUS),
                item.line + FIXED_EXCERPT_RADIUS,
              );
      const diff =
        input.incrementalPatches.get(item.path) ??
        (file === undefined ? "" : renderNumberedDiff(file));
      if (!removed && (lookup._tag === "failed" || (excerpt === "" && diff === ""))) {
        continue;
      }
      verifiable.push({
        fingerprint: item.fingerprint,
        path: item.path,
        line: item.line,
        category: item.category,
        title: item.title,
        body: item.body,
        removed,
        excerpt,
        diff: diff.slice(0, 4_000),
      });
    }
    if (verifiable.length === 0) {
      return [];
    }

    const batches = chunkItems(verifiable, VERIFY_BATCH_SIZE);
    const confirmedBatches = yield* Effect.forEach(
      batches,
      (batch) =>
        input.llm
          .generateObject({
            name: "review_verify_fixed",
            schema: FixedVerificationResult,
            system: FIXED_VERIFICATION_SYSTEM,
            prompt: fixedVerificationPrompt({
              title: input.title,
              candidates: batch,
            }),
          })
          .pipe(
            Effect.map((res) =>
              res.results.filter((entry) => entry.fixed).map((entry) => entry.fingerprint),
            ),
            Effect.catchTag("LlmError", (error) =>
              Effect.logWarning(
                `Fixed-finding verification failed, keeping threads open: ${error.message}`,
              ).pipe(Effect.as<ReadonlyArray<string>>([])),
            ),
          ),
      { concurrency: PASS_CONCURRENCY },
    );
    const confirmed = new Set(confirmedBatches.flat());
    return input.candidates.filter((item) => confirmed.has(item.fingerprint));
  });
