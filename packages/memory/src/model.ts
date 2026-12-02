import { matchesGlob, similarity, tokenize } from "@cucabot/core";
import type { MemoryState } from "@cucabot/db";
import { Schema } from "effect";

export const MemoryCategory = Schema.Literals([
  "bug",
  "security",
  "error-handling",
  "performance",
  "convention",
]);
export type MemoryCategory = typeof MemoryCategory.Type;

export const MemoryCandidate = Schema.Struct({
  category: MemoryCategory,
  pattern: Schema.String.annotate({
    description: "A reusable, codebase-specific rule phrased as an instruction for reviewers",
  }),
  rationale: Schema.String.annotate({
    description: "Why the team cares, citing the original issue",
  }),
  pathGlob: Schema.NullOr(Schema.String).annotate({
    description: "Glob limiting where the rule applies, or null when it applies everywhere",
  }),
});
export type MemoryCandidate = typeof MemoryCandidate.Type;

export const MemoryCandidates = Schema.Struct({ memories: Schema.Array(MemoryCandidate) });

export interface Memory {
  readonly id: string;
  readonly repoId: number | null;
  readonly category: string;
  readonly pattern: string;
  readonly rationale: string;
  readonly pathGlob: string | null;
  readonly confidence: number;
  readonly observations: number;
  readonly state: MemoryState;
  readonly pinned: boolean;
  readonly edited: boolean;
  readonly disabled: boolean;
  readonly lastSeenAt: Date;
}

const DAY = 24 * 60 * 60 * 1000;
export const AGING_AFTER_DAYS = 60;
export const ARCHIVE_AFTER_DAYS = 180;
export const LOW_CONFIDENCE = 0.3;
export const MATCH_THRESHOLD = 0.5;
export const NORM_MIN_REPOS = 2;

/** Confidence grows with repeated observations: 0.5, 0.75, 0.875, … */
export const confidenceFor = (observations: number): number => 1 - 0.5 ** Math.max(1, observations);

/** Pure lifecycle transition. Pinned or edited memories are protected and never decay. */
export const nextState = (memory: Memory, now: number): MemoryState => {
  if (memory.pinned || memory.edited) {
    return "protected";
  }
  if (memory.state === "archived") {
    return "archived";
  }
  const idleDays = (now - memory.lastSeenAt.getTime()) / DAY;
  if (idleDays >= ARCHIVE_AFTER_DAYS) {
    return "archived";
  }
  if (memory.confidence < LOW_CONFIDENCE) {
    return "low_confidence";
  }
  return idleDays >= AGING_AFTER_DAYS ? "aging" : "active";
};

export const isUsable = (memory: Memory): boolean =>
  !memory.disabled && memory.state !== "archived" && memory.state !== "low_confidence";

/** Finds an existing memory expressing the same rule. */
export const findMatch = (
  candidate: { readonly category: string; readonly pattern: string },
  memories: ReadonlyArray<Memory>,
): Memory | undefined =>
  memories
    .filter((memory) => memory.category === candidate.category)
    .map((memory) => ({ memory, score: similarity(memory.pattern, candidate.pattern) }))
    .filter((entry) => entry.score >= MATCH_THRESHOLD)
    .toSorted((left, right) => right.score - left.score)[0]?.memory;

/**
 * Scores how relevant a memory is to a change: path scope must match, then
 * token overlap with the diff and confidence break ties.
 */
export const relevance = (
  memory: Memory,
  changedPaths: ReadonlyArray<string>,
  diffTokens: ReadonlySet<string>,
): number => {
  const pathGlob = memory.pathGlob;
  if (pathGlob !== null && !changedPaths.some((path) => matchesGlob(pathGlob, path))) {
    return 0;
  }
  const words = tokenize(`${memory.pattern} ${memory.rationale}`);
  const overlap =
    [...words].filter((word) => diffTokens.has(word)).length / Math.max(1, words.size);
  return overlap * 0.7 + memory.confidence * 0.3 + (memory.pinned ? 0.5 : 0);
};

export const rankMemories = (
  memories: ReadonlyArray<Memory>,
  changedPaths: ReadonlyArray<string>,
  diffText: string,
  limit: number,
): ReadonlyArray<Memory> => {
  const tokens = tokenize(diffText);
  return memories
    .filter(isUsable)
    .map((memory) => ({ memory, score: relevance(memory, changedPaths, tokens) }))
    .filter((entry) => entry.score > 0.2)
    .toSorted((left, right) => right.score - left.score)
    .slice(0, limit)
    .map((entry) => entry.memory);
};

export interface NormProposal {
  readonly category: string;
  readonly pattern: string;
  readonly rationale: string;
  readonly repoIds: ReadonlyArray<number>;
  readonly observations: number;
}

/** Patterns confirmed in at least two repositories become org-wide norms. */
export const proposeNorms = (
  repoMemories: ReadonlyArray<Memory>,
  existingNorms: ReadonlyArray<Memory>,
): ReadonlyArray<NormProposal> =>
  repoMemories
    .filter(isUsable)
    .reduce<ReadonlyArray<ReadonlyArray<Memory>>>((groups, memory) => {
      const index = groups.findIndex((group) => findMatch(memory, group) !== undefined);
      return index === -1
        ? groups.concat([[memory]])
        : groups.map((group, position) => (position === index ? group.concat(memory) : group));
    }, [])
    .map((group) => ({ group, repos: [...new Set(group.map((memory) => memory.repoId ?? 0))] }))
    .filter(({ repos }) => repos.length >= NORM_MIN_REPOS)
    .flatMap(({ group, repos }): ReadonlyArray<NormProposal> => {
      const [representative] = group.toSorted((left, right) => right.confidence - left.confidence);
      if (representative === undefined || findMatch(representative, existingNorms) !== undefined) {
        return [];
      }
      return [
        {
          category: representative.category,
          pattern: representative.pattern,
          rationale: representative.rationale,
          repoIds: repos,
          observations: group.reduce((sum, memory) => sum + memory.observations, 0),
        },
      ];
    });

/** Pure: prompt block with learned team knowledge. */
export const renderMemories = (memories: ReadonlyArray<Memory>): string =>
  memories
    .map(
      (memory) =>
        `- [${memory.category}${memory.repoId === null ? ", org norm" : ""}] ${memory.pattern} — ${memory.rationale}`,
    )
    .join("\n");
