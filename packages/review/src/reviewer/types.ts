/** Review requests and outcomes. */
import type { RepoConfig } from "@cucabot/config";
import type { DbError } from "@cucabot/db";
import {
  type ChangedFile,
  type GitHubClient,
  type GitHubError,
  type PullRequest,
  type RepoCoordinates,
} from "@cucabot/github";
import type { InstructionFile } from "@cucabot/guidelines";
import { type Llm, type LlmUsage } from "@cucabot/llm";
import { Effect, Option } from "effect";
import type { PreparedFinding } from "../finding.ts";
import type { OmittedFile } from "../plan.ts";
import type { Verdict } from "../verdict.ts";

export type ReviewMode = "auto" | "incremental" | "full";

export interface ReviewRequest {
  readonly installationId: number;
  readonly repoId: number;
  readonly coordinates: RepoCoordinates;
  readonly number: number;
  readonly mode: ReviewMode;
  /** Manual requests bypass label and user exclusions. */
  readonly manual: boolean;
  /** Expected PR head SHA from the triggering event; exits early if already superseded. */
  readonly expectedHeadSha?: string;
  readonly isCancelled?: Effect.Effect<boolean, DbError>;
  readonly withPublishLock?: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E | DbError>;
  readonly prepareCheck?: (headSha: string) => Effect.Effect<string, DbError>;
  /**
   * Runs right after the review's run is recorded, before a pending interrupt
   * can fire, so the caller knows not to record its usage again.
   */
  readonly onRecorded?: Effect.Effect<void>;
  readonly client: GitHubClient;
  readonly config: RepoConfig;
  readonly llm: Llm;
  readonly jiraKey?: string | null;
  readonly extraSections?: ReadonlyArray<string>;
  readonly publicUrl?: string;
}

export interface LocalReviewRequest {
  readonly installationId: number;
  readonly repoId?: number;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly fileContents: ReadonlyMap<string, string>;
  /** Optional local instruction files (e.g. `REVIEW.md`) collected by the CLI. */
  readonly instructionFiles?: ReadonlyArray<InstructionFile>;
  /** Optional fallback reader (e.g. GitHub API) for non-changed definition/caller files. */
  readonly fallbackReadFile?: (path: string) => Effect.Effect<Option.Option<string>, GitHubError>;
  /** Extra ad-hoc guidelines (used by the Guideline Playground dry-run). */
  readonly extraGuidelines?: ReadonlyArray<{ readonly title: string; readonly content: string }>;
  readonly title: string;
  readonly description: string;
  readonly config: RepoConfig;
  readonly llm: Llm;
}

export interface LocalReviewOutcome {
  readonly verdict: Verdict;
  readonly reviewedFiles: number;
  readonly findings: ReadonlyArray<PreparedFinding>;
  readonly secrets: ReadonlyArray<{
    readonly path: string;
    readonly line: number;
    readonly title: string;
    readonly preview: string;
  }>;
  readonly guidelinesApplied: ReadonlyArray<string>;
  readonly memoriesApplied: ReadonlyArray<string>;
  readonly usage: LlmUsage;
  readonly model: string;
  readonly durationMillis: number;
  /** Files left out by the review limits. */
  readonly omittedFiles: ReadonlyArray<OmittedFile>;
}

export type ReviewOutcome =
  | { readonly _tag: "Skipped"; readonly reason: string }
  | { readonly _tag: "Cancelled"; readonly reason: string; readonly pull?: PullRequest }
  | {
      readonly _tag: "Superseded";
      readonly reason: string;
      readonly reviewedSha: string;
      readonly latestSha: string;
    }
  | {
      readonly _tag: "Reviewed";
      readonly reviewId: string;
      readonly verdict: Verdict;
      readonly findings: number;
      readonly incremental: boolean;
      readonly files: number;
    };
