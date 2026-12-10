import type { ActivityRunKind, AgentRunKind } from "@cucabot/contract";
import type { RunRecord } from "@cucabot/insights";
import { Job, type RunningJob } from "@cucabot/jobs";
import { Option, Schema } from "effect";

const decodeJobOption = Schema.decodeUnknownOption(Job);

export interface RunningRunRecord extends RunRecord {
  readonly kind: ActivityRunKind;
  readonly status: "running";
}

interface MappedJob {
  readonly kind: ActivityRunKind;
  readonly repoId: number | null;
  readonly prNumber: number | null;
  readonly summary: string;
}

const mapJobPayload = (job: Job): MappedJob => {
  switch (job._tag) {
    case "ReviewPullRequest":
      return {
        kind: "review",
        repoId: job.repoId,
        prNumber: job.number,
        summary:
          job.mode === "auto" ? "reviewing pull request" : `reviewing pull request (${job.mode})`,
      };
    case "IndexRepository": {
      const sha = job.sha.slice(0, 7);
      const incremental = job.changedPaths !== undefined || job.removedPaths !== undefined;
      return {
        kind: "index",
        repoId: job.repoId,
        prNumber: null,
        summary: incremental ? `updating code graph (${sha})` : `indexing code graph (${sha})`,
      };
    }
    case "SummarizePullRequest":
      return {
        kind: "summary",
        repoId: job.repoId,
        prNumber: job.number,
        summary: "generating pull request summary",
      };
    case "AnswerQuestion":
      return {
        kind: "answer",
        repoId: job.repoId,
        prNumber: job.number,
        summary: "answering question",
      };
    case "ApplyReviewFix":
      return {
        kind: "review_fix",
        repoId: job.repoId,
        prNumber: job.number,
        summary: "applying review fix",
      };
    case "GenerateReleaseNotes":
      return {
        kind: "release_notes",
        repoId: job.repoId,
        prNumber: job.number,
        summary: "generating release notes",
      };
    case "RunComplianceScan":
      return {
        kind: "compliance",
        repoId: job.repoId,
        prNumber: job.number,
        summary: "running compliance scan",
      };
    case "FixCi":
      return {
        kind: "ci_fix",
        repoId: job.repoId,
        prNumber: job.number,
        summary: `fixing CI on ${job.headBranch}`,
      };
    case "ExtractMemories":
      return {
        kind: "memory",
        repoId: job.repoId,
        prNumber: job.number,
        summary: "extracting memories",
      };
    case "MaintainMemories":
      return {
        kind: "memory",
        repoId: null,
        prNumber: null,
        summary: "maintaining memories",
      };
    case "BundleDependencies":
      return {
        kind: "dependency_bundle",
        repoId: job.repoId,
        prNumber: null,
        summary: "bundling dependencies",
      };
    case "SendDigest":
      return {
        kind: "digest",
        repoId: null,
        prNumber: null,
        summary: "sending digest",
      };
    case "SyncInstallation":
      return {
        kind: "sync_installation",
        repoId: null,
        prNumber: null,
        summary: "syncing installation repositories",
      };
    case "CleanupReview":
      return {
        kind: "cleanup_review",
        repoId: job.repoId,
        prNumber: job.number,
        summary: "cleaning up review status",
      };
    case "SyncSharedRules":
      return {
        kind: "sync_shared_rules",
        repoId: null,
        prNumber: null,
        summary: "syncing shared rules",
      };
    case "DryRunReview":
      return {
        kind: "review",
        repoId: job.repoId,
        prNumber: job.number,
        summary: "dry-run review (nothing is posted)",
      };
    case "ReconcileOpenPulls":
      return {
        kind: "sync_installation",
        repoId: null,
        prNumber: null,
        summary: "catching up on missed pull request events",
      };
  }
};

/** Pure: projects a claimed running queue job into an Activity table run record. */
export const runningJobToRun = (row: RunningJob, nowMillis: number): RunningRunRecord | null => {
  const decoded = decodeJobOption(row.payload);
  if (Option.isNone(decoded)) {
    return null;
  }
  const mapped = mapJobPayload(decoded.value);
  const startedAtMillis =
    row.startedAt === null
      ? Math.max(row.createdAt.getTime(), row.runAt.getTime())
      : row.startedAt.getTime();
  const summary =
    row.attempts > 1
      ? `${mapped.summary} (attempt ${row.attempts}/${row.maxAttempts})`
      : mapped.summary;
  return {
    id: `job:${row.id}`,
    kind: mapped.kind,
    status: "running",
    repoId: mapped.repoId,
    prNumber: mapped.prNumber,
    model: null,
    summary,
    durationMillis: Math.max(0, Math.round(nowMillis - startedAtMillis)),
    createdAt: new Date(startedAtMillis),
  };
};

export interface RunningJobsFilter {
  readonly kind?: AgentRunKind;
  readonly repoId?: number;
}

/** Pure: converts, filters and orders running jobs newest-started first for the Activity feed. */
export const runningJobsToActivity = (
  rows: ReadonlyArray<RunningJob>,
  nowMillis: number,
  filter: RunningJobsFilter = {},
): ReadonlyArray<RunningRunRecord> =>
  rows
    .flatMap((row) => {
      const projected = runningJobToRun(row, nowMillis);
      if (projected === null) {
        return [];
      }
      if (filter.kind !== undefined && projected.kind !== filter.kind) {
        return [];
      }
      if (filter.repoId !== undefined && projected.repoId !== filter.repoId) {
        return [];
      }
      return [projected];
    })
    .toSorted((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
