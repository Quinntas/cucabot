/** Merge-time bookkeeping: was each open finding fixed before the pull request merged? */
import {
  type ChangedFile,
  type GitHubClient,
  type GitHubError,
  type RepoCoordinates,
  toChangedFile,
} from "@cucabot/github";
import type { Llm } from "@cucabot/llm";
import { Effect, Option } from "effect";
import type { FindingRow } from "../ReviewStore.ts";
import { verifyResolvedFindings } from "./verify.ts";

export interface MergeSettlement {
  /** Open findings a later commit fixed (LLM-verified). */
  readonly fixed: ReadonlyArray<FindingRow>;
  /** Open findings that shipped as they were. */
  readonly unaddressed: ReadonlyArray<FindingRow>;
}

/** Pure: open findings grouped by the commit they were raised on. */
export const openBySha = (
  findings: ReadonlyArray<FindingRow>,
): ReadonlyMap<string, ReadonlyArray<FindingRow>> =>
  Map.groupBy(
    findings.filter((finding) => finding.status === "open"),
    (finding) => finding.reviewSha,
  );

/**
 * Settles every finding still open at merge time. Findings on files touched after the
 * review commit get one more fixed-check against the merged head; everything else
 * shipped unaddressed. A failed compare leaves its findings open (fail safe).
 */
export const settleAtMerge = (input: {
  readonly client: Pick<GitHubClient, "compare" | "getFileContent">;
  readonly coordinates: RepoCoordinates;
  readonly llm: Llm;
  readonly title: string;
  readonly headSha: string;
  readonly findings: ReadonlyArray<FindingRow>;
}): Effect.Effect<MergeSettlement> =>
  Effect.gen(function* () {
    const groups = openBySha(input.findings);
    if (groups.size === 0) {
      return { fixed: [], unaddressed: [] };
    }
    const settled: Array<FindingRow> = [];
    const candidates: Array<FindingRow> = [];
    const files = new Map<string, ChangedFile>();
    for (const [sha, group] of groups) {
      if (sha === input.headSha) {
        settled.push(...group);
        continue;
      }
      const comparison = yield* input.client
        .compare(input.coordinates, sha, input.headSha)
        .pipe(Effect.option);
      if (Option.isNone(comparison)) {
        continue;
      }
      const touched = new Set<string>();
      for (const file of comparison.value.files) {
        const changed = toChangedFile(file);
        touched.add(changed.path);
        files.set(changed.path, changed);
      }
      for (const finding of group) {
        settled.push(finding);
        if (touched.has(finding.path)) {
          candidates.push(finding);
        }
      }
    }
    const allFiles = [...files.values()];
    const fixed = yield* verifyResolvedFindings<GitHubError>({
      llm: input.llm,
      title: input.title,
      candidates,
      allFiles,
      removedSinceLastReview: new Set(
        allFiles.filter((file) => file.status === "removed").map((file) => file.path),
      ),
      incrementalPatches: new Map(
        allFiles.flatMap((file) =>
          file.patch === undefined ? [] : [[file.path, file.patch] as const],
        ),
      ),
      readFile: (path) => input.client.getFileContent(input.coordinates, path, input.headSha),
    });
    const fixedIds = new Set(fixed.map((finding) => finding.id));
    return {
      fixed,
      unaddressed: settled.filter((finding) => !fixedIds.has(finding.id)),
    };
  });
