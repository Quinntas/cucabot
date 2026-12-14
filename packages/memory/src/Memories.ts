import { NotFoundError } from "@cucabot/core";
import { Db, dbError, type DbError, memories } from "@cucabot/db";
import type { Llm, LlmError } from "@cucabot/llm";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { Clock, Context, Effect, Layer } from "effect";
import {
  confidenceAfter,
  confidenceFor,
  findMatch,
  LOW_CONFIDENCE,
  type Memory,
  MemoryCandidates,
  type FixedFindingSignal,
  nextState,
  proposeNorms,
  rankMemories,
  reinforcedMemories,
  weakenedMemories,
} from "./model.ts";

export interface ActedFinding {
  readonly path: string;
  readonly category: string;
  readonly severity: string;
  readonly title: string;
  readonly body: string;
}

/** How newly learned rules are stored. */
export interface LearnOptions {
  /** Observations each lesson counts as (CODEOWNERS owners count more). Default 1. */
  readonly weight?: number;
  /** New rules wait for an admin to approve them. */
  readonly requireApproval?: boolean;
}

export interface LearnInput extends LearnOptions {
  readonly installationId: number;
  readonly repoId: number;
  readonly source: string;
  readonly findings: ReadonlyArray<ActedFinding>;
  readonly llm: Llm;
}

export interface ThreadCommentInput {
  readonly author: string;
  readonly isBot: boolean;
  readonly body: string;
}

export interface LearnThreadInput extends LearnOptions {
  readonly installationId: number;
  readonly repoId: number;
  readonly source: string;
  readonly path: string;
  readonly diffHunk: string;
  readonly comments: ReadonlyArray<ThreadCommentInput>;
  readonly llm: Llm;
  /** A person started the thread: an issue the bot missed. */
  readonly missed?: boolean;
}

export interface CreateMemoryInput {
  readonly installationId: number;
  readonly repoId: number | null;
  readonly category: string;
  readonly pattern: string;
  readonly rationale: string;
  readonly pathGlob?: string | null;
  readonly pinned?: boolean;
  readonly source?: string;
}

export interface MemoryPatch {
  readonly pattern?: string;
  readonly rationale?: string;
  readonly pinned?: boolean;
  readonly disabled?: boolean;
  readonly archived?: boolean;
  /** Approve (true) or reject (false) a pending memory. */
  readonly approved?: boolean;
}

export interface RememberInput {
  readonly installationId: number;
  readonly repoId: number;
  readonly category: string;
  readonly pattern: string;
  readonly rationale: string;
  readonly pathGlob: string | null;
  readonly source: string;
  readonly requireApproval: boolean;
}

const LEARNABLE = new Set(["bug", "security", "error-handling"]);

const SYSTEM_PROMPT = `You distill code review feedback into durable team knowledge.
Only keep lessons about bugs, security issues or missing error handling. Ignore style and naming.
Each memory must be a reusable rule specific to this codebase, phrased as an instruction a reviewer can check.
Return an empty list when nothing generalizes.`;

const DISMISSED_SYSTEM_PROMPT = `You distill dismissed code review comments (marked 👎 by developers as false positives or intentional design) into durable anti-noise rules.
Phrase each memory clearly as a "Do not flag ..." or "It is intentional in this codebase that ..." instruction scoped with pathGlob when appropriate.
Only emit a memory when the dismissed comment represents a reusable pattern likely to recur. Return an empty list if it looks one-off.`;

const THREAD_SYSTEM_PROMPT = `You distill a resolved pull request review thread into durable team knowledge.
Look closely at the developer's replies and the original review comment:
- Capture team conventions, architectural preferences, bug/security/performance rules, or scope nuances (e.g. "avoid sync I/O in packages/http, acceptable in CLI scripts") that developers confirm or explain.
- Capture corrections when a developer clarifies why something is intentional or a false positive so future reviews respect that rule.
- Ignore trivial acknowledgements with no generalizable lesson ("lgtm", "typo fixed") or purely cosmetic nits.
Each memory must be concise, codebase-specific, and phrased as a concrete rule a reviewer can check. Return an empty list when nothing generalizes.`;

const MISSED_SYSTEM_PROMPT = `You distill a review comment that a human reviewer wrote (an issue the automated reviewer missed) into durable team knowledge.
Capture what the reviewer caught as a concrete, codebase-specific rule an automated reviewer can check next time (bugs, security, error handling, performance, conventions the team enforces).
Ignore questions, praise, and one-off nits. Return an empty list when nothing generalizes.`;

const toMemory = (row: typeof memories.$inferSelect): Memory => ({
  id: row.id,
  repoId: row.repoId,
  category: row.category,
  pattern: row.pattern,
  rationale: row.rationale,
  pathGlob: row.pathGlob,
  confidence: row.confidence,
  observations: row.observations,
  state: row.state,
  pinned: row.pinned,
  edited: row.edited,
  disabled: row.disabled,
  lastSeenAt: row.lastSeenAt,
  source: row.source,
  appliedCount: row.appliedCount,
  reinforcedCount: row.reinforcedCount,
  weakenedCount: row.weakenedCount,
});

export class Memories extends Context.Service<
  Memories,
  {
    learn(input: LearnInput): Effect.Effect<number, DbError | LlmError>;
    learnFromDismissed?(input: LearnInput): Effect.Effect<number, DbError | LlmError>;
    learnFromThread(input: LearnThreadInput): Effect.Effect<number, DbError | LlmError>;
    /**
     * Positive signal: findings the author fixed in a later push add an observation to
     * the repo memories they match, raising those memories' confidence. Returns how many
     * memories were reinforced.
     */
    reinforce(
      installationId: number,
      repoId: number,
      findings: ReadonlyArray<FixedFindingSignal>,
    ): Effect.Effect<number, DbError>;
    create?(input: CreateMemoryInput): Effect.Effect<string, DbError>;
    /**
     * Negative signal: findings the team dismissed take an observation away from the repo
     * memories they match. A rule left with no support stops being used.
     */
    weaken(
      installationId: number,
      repoId: number,
      findings: ReadonlyArray<FixedFindingSignal>,
    ): Effect.Effect<number, DbError>;
    /** Counts a review that used these memories (per-rule analytics). */
    markApplied(ids: ReadonlyArray<string>): Effect.Effect<void, DbError>;
    /** A rule someone asked cucabot to remember (`@cucabot remember …`). */
    remember(input: RememberInput): Effect.Effect<string, DbError>;
    relevant(
      installationId: number,
      repoId: number,
      changedPaths: ReadonlyArray<string>,
      diffText: string,
      limit: number,
    ): Effect.Effect<ReadonlyArray<Memory>, DbError>;
    list(installationId: number, repoId?: number): Effect.Effect<ReadonlyArray<Memory>, DbError>;
    update(installationId: number, id: string, patch: MemoryPatch): Effect.Effect<void, DbError>;
    copy(
      installationId: number,
      id: string,
      targetRepoId: number | null,
    ): Effect.Effect<string, DbError | NotFoundError>;
    copyAll(
      installationId: number,
      sourceRepoId: number | null,
      targetRepoId: number | null,
    ): Effect.Effect<number, DbError>;
    maintain(
      installationId: number,
    ): Effect.Effect<{ readonly updated: number; readonly norms: number }, DbError>;
  }
>()("@cucabot/memory/Memories") {
  static readonly layer = Layer.effect(
    Memories,
    Effect.gen(function* () {
      const db = yield* Db;

      const scoped = (
        installationId: number,
        repoId: number | undefined,
        includeOrgNorms = false,
      ) =>
        db
          .select()
          .from(memories)
          .where(
            repoId === undefined
              ? eq(memories.installationId, installationId)
              : includeOrgNorms
                ? and(
                    eq(memories.installationId, installationId),
                    or(eq(memories.repoId, repoId), isNull(memories.repoId)),
                  )
                : and(eq(memories.installationId, installationId), eq(memories.repoId, repoId)),
          )
          .pipe(
            Effect.map((rows) => rows.map(toMemory)),
            Effect.mapError(dbError),
          );

      const persistCandidates = (
        installationId: number,
        repoId: number,
        source: string,
        candidates: ReadonlyArray<(typeof MemoryCandidates.Type.memories)[number]>,
        options: LearnOptions = {},
      ) =>
        Effect.gen(function* () {
          if (candidates.length === 0) {
            return 0;
          }
          const weight = Math.max(1, options.weight ?? 1);
          const existing = yield* scoped(installationId, repoId);
          const now = new Date(yield* Clock.currentTimeMillis);
          yield* Effect.forEach(
            candidates,
            (candidate) => {
              const match = findMatch(candidate, existing);
              return match === undefined
                ? db.insert(memories).values({
                    installationId,
                    repoId,
                    category: candidate.category,
                    pattern: candidate.pattern,
                    rationale: candidate.rationale,
                    pathGlob: candidate.pathGlob,
                    observations: weight,
                    confidence: confidenceFor(weight),
                    reinforcedCount: weight - 1,
                    state: options.requireApproval === true ? "pending" : "active",
                    source,
                    lastSeenAt: now,
                  })
                : db
                    .update(memories)
                    .set({
                      observations: match.observations + weight,
                      confidence: confidenceFor(match.observations + weight),
                      reinforcedCount: sql`${memories.reinforcedCount} + ${weight}`,
                      lastSeenAt: now,
                      state:
                        match.state === "protected" || match.state === "pending"
                          ? match.state
                          : "active",
                    })
                    .where(eq(memories.id, match.id));
            },
            { discard: true },
          ).pipe(Effect.mapError(dbError));
          return candidates.length;
        });

      const learn = Effect.fn("Memories.learn")(function* (input: LearnInput) {
        const findings = input.findings.filter((finding) => LEARNABLE.has(finding.category));
        if (findings.length === 0) {
          return 0;
        }
        const result = yield* input.llm.generateObject({
          name: "review_memories",
          schema: MemoryCandidates,
          system: SYSTEM_PROMPT,
          prompt: `Feedback the author acted on before merging ${input.source}:\n\n${findings
            .map(
              (finding) =>
                `- (${finding.category}, ${finding.severity}) ${finding.path}: ${finding.title}\n  ${finding.body}`,
            )
            .join("\n")}`,
        });
        return yield* persistCandidates(
          input.installationId,
          input.repoId,
          input.source,
          result.memories,
          input,
        );
      });

      const learnFromDismissed = Effect.fn("Memories.learnFromDismissed")(function* (
        input: LearnInput,
      ) {
        if (input.findings.length === 0) {
          return 0;
        }
        const result = yield* input.llm.generateObject({
          name: "dismissed_review_memories",
          schema: MemoryCandidates,
          system: DISMISSED_SYSTEM_PROMPT,
          prompt: `Review findings dismissed (👎) by developers on ${input.source}:\n\n${input.findings
            .map(
              (finding) =>
                `- (${finding.category}, ${finding.severity}) ${finding.path}: ${finding.title}\n  ${finding.body}`,
            )
            .join("\n")}`,
        });
        return yield* persistCandidates(
          input.installationId,
          input.repoId,
          `${input.source} (dismissed)`,
          result.memories,
          input,
        );
      });

      const learnFromThread = Effect.fn("Memories.learnFromThread")(function* (
        input: LearnThreadInput,
      ) {
        const hasHumanReply = input.comments.some(
          (comment) => !comment.isBot && comment.body.trim().length > 0,
        );
        if (!hasHumanReply) {
          return 0;
        }
        const conversation = input.comments
          .map(
            (comment) =>
              `${comment.isBot ? "[bot]" : "[developer]"} @${comment.author}:\n${comment.body.trim()}`,
          )
          .join("\n\n---\n\n");
        const result = yield* input.llm.generateObject({
          name: input.missed === true ? "missed_issue_memories" : "thread_review_memories",
          schema: MemoryCandidates,
          system: input.missed === true ? MISSED_SYSTEM_PROMPT : THREAD_SYSTEM_PROMPT,
          prompt: [
            `${input.missed === true ? "Review comment a person left (resolved)" : "Resolved review thread"} on ${input.source} (${input.path}):`,
            input.diffHunk.trim() === "" ? "" : `Diff hunk:\n\`\`\`diff\n${input.diffHunk}\n\`\`\``,
            `Conversation:\n${conversation}`,
          ]
            .filter((part) => part !== "")
            .join("\n\n"),
        });
        return yield* persistCandidates(
          input.installationId,
          input.repoId,
          input.missed === true ? `${input.source} (missed by review)` : input.source,
          result.memories,
          input,
        );
      });

      const reinforce = Effect.fn("Memories.reinforce")(function* (
        installationId: number,
        repoId: number,
        findings: ReadonlyArray<FixedFindingSignal>,
      ) {
        if (findings.length === 0) {
          return 0;
        }
        const repoMemories = (yield* scoped(installationId, repoId)).filter(
          (memory) => memory.repoId === repoId,
        );
        const matched = reinforcedMemories(findings, repoMemories);
        if (matched.length === 0) {
          return 0;
        }
        const now = new Date(yield* Clock.currentTimeMillis);
        yield* Effect.forEach(
          matched,
          (memory) =>
            db
              .update(memories)
              .set({
                // Increment in SQL so two fixes landing at once both count. The
                // confidence expression reads the pre-update row, like confidenceFor.
                observations: sql`${memories.observations} + 1`,
                confidence: sql`greatest(${memories.confidence}, 1 - power(0.5, greatest(1, ${memories.observations} + 1)))`,
                reinforcedCount: sql`${memories.reinforcedCount} + 1`,
                lastSeenAt: now,
                ...(memory.state === "protected" ? {} : { state: "active" as const }),
              })
              .where(eq(memories.id, memory.id)),
          { discard: true },
        ).pipe(Effect.mapError(dbError));
        return matched.length;
      });

      const weaken = Effect.fn("Memories.weaken")(function* (
        installationId: number,
        repoId: number,
        findings: ReadonlyArray<FixedFindingSignal>,
      ) {
        if (findings.length === 0) {
          return 0;
        }
        const repoMemories = (yield* scoped(installationId, repoId)).filter(
          (memory) => memory.repoId === repoId,
        );
        const matched = weakenedMemories(findings, repoMemories);
        yield* Effect.forEach(
          matched,
          (memory) => {
            const kept = memory.state === "protected";
            const observations = Math.max(0, memory.observations - 1);
            const confidence = confidenceAfter(observations);
            return db
              .update(memories)
              .set({
                weakenedCount: sql`${memories.weakenedCount} + 1`,
                // People own protected rules: count the signal but leave the rule alone.
                ...(kept
                  ? {}
                  : {
                      observations: sql`greatest(0, ${memories.observations} - 1)`,
                      confidence,
                      ...(confidence < LOW_CONFIDENCE ? { state: "low_confidence" as const } : {}),
                    }),
              })
              .where(eq(memories.id, memory.id));
          },
          { discard: true },
        ).pipe(Effect.mapError(dbError));
        return matched.length;
      });

      const markApplied = (ids: ReadonlyArray<string>) =>
        ids.length === 0
          ? Effect.void
          : db
              .update(memories)
              .set({ appliedCount: sql`${memories.appliedCount} + 1` })
              .where(inArray(memories.id, [...ids]))
              .pipe(Effect.asVoid, Effect.mapError(dbError));

      const remember = (input: RememberInput) =>
        Effect.gen(function* () {
          const existing = yield* scoped(input.installationId, input.repoId);
          const match = findMatch(input, existing);
          const now = new Date(yield* Clock.currentTimeMillis);
          if (match !== undefined) {
            yield* db
              .update(memories)
              .set({
                observations: match.observations + 2,
                confidence: confidenceFor(match.observations + 2),
                reinforcedCount: sql`${memories.reinforcedCount} + 1`,
                lastSeenAt: now,
                disabled: false,
                ...(match.state === "archived" || match.state === "low_confidence"
                  ? { state: input.requireApproval ? ("pending" as const) : ("active" as const) }
                  : {}),
              })
              .where(eq(memories.id, match.id))
              .pipe(Effect.mapError(dbError));
            return match.id;
          }
          const [row] = yield* db
            .insert(memories)
            .values({
              installationId: input.installationId,
              repoId: input.repoId,
              category: input.category,
              pattern: input.pattern,
              rationale: input.rationale,
              pathGlob: input.pathGlob,
              // Someone asked for it explicitly: start with the weight of two observations.
              observations: 2,
              confidence: confidenceFor(2),
              state: input.requireApproval ? "pending" : "active",
              source: input.source,
              lastSeenAt: now,
            })
            .returning({ id: memories.id })
            .pipe(Effect.mapError(dbError));
          return row?.id ?? "";
        });

      const create = (input: CreateMemoryInput) =>
        db
          .insert(memories)
          .values({
            installationId: input.installationId,
            repoId: input.repoId,
            category: input.category,
            pattern: input.pattern,
            rationale: input.rationale,
            pathGlob: input.pathGlob ?? null,
            confidence: 0.9,
            observations: 1,
            state: "protected",
            pinned: input.pinned ?? true,
            edited: true,
            disabled: false,
            source: input.source ?? "dashboard",
            lastSeenAt: new Date(),
          })
          .returning({ id: memories.id })
          .pipe(
            Effect.map(([row]) => row?.id ?? ""),
            Effect.mapError(dbError),
          );

      const relevant = (
        installationId: number,
        repoId: number,
        changedPaths: ReadonlyArray<string>,
        diffText: string,
        limit: number,
      ) =>
        scoped(installationId, repoId, true).pipe(
          Effect.map((rows) => rankMemories(rows, changedPaths, diffText, limit)),
        );

      const list = (installationId: number, repoId?: number) => scoped(installationId, repoId);

      const update = (installationId: number, id: string, patch: MemoryPatch) => {
        const edited = patch.pattern !== undefined || patch.rationale !== undefined;
        return db
          .update(memories)
          .set({
            ...(patch.pattern === undefined ? {} : { pattern: patch.pattern }),
            ...(patch.rationale === undefined ? {} : { rationale: patch.rationale }),
            ...(patch.pinned === undefined ? {} : { pinned: patch.pinned }),
            ...(patch.disabled === undefined ? {} : { disabled: patch.disabled }),
            ...(edited ? { edited: true, state: "protected" as const } : {}),
            ...(patch.archived === true ? { state: "archived" as const } : {}),
            ...(patch.archived === false
              ? { state: "active" as const, lastSeenAt: new Date() }
              : {}),
            ...(patch.approved === true
              ? { state: "active" as const, lastSeenAt: new Date() }
              : {}),
            ...(patch.approved === false ? { state: "archived" as const } : {}),
          })
          .where(and(eq(memories.installationId, installationId), eq(memories.id, id)))
          .pipe(Effect.asVoid, Effect.mapError(dbError));
      };

      const copy = (installationId: number, id: string, targetRepoId: number | null) =>
        Effect.gen(function* () {
          const [source] = yield* db
            .select()
            .from(memories)
            .where(and(eq(memories.installationId, installationId), eq(memories.id, id)))
            .limit(1)
            .pipe(Effect.mapError(dbError));
          if (source === undefined) {
            return yield* new NotFoundError({ entity: "memory", id });
          }
          const [inserted] = yield* db
            .insert(memories)
            .values({
              installationId,
              repoId: targetRepoId,
              category: source.category,
              pattern: source.pattern,
              rationale: source.rationale,
              pathGlob: source.pathGlob,
              confidence: source.confidence,
              observations: source.observations,
              state: source.state === "archived" ? "active" : source.state,
              pinned: source.pinned,
              edited: source.edited,
              disabled: source.disabled,
              source: `copied from ${source.source}`,
              lastSeenAt: new Date(),
            })
            .returning({ id: memories.id })
            .pipe(Effect.mapError(dbError));
          return inserted?.id ?? "";
        });

      const copyAll = (
        installationId: number,
        sourceRepoId: number | null,
        targetRepoId: number | null,
      ) =>
        Effect.gen(function* () {
          if (sourceRepoId === targetRepoId) {
            return 0;
          }
          const rows = yield* db
            .select()
            .from(memories)
            .where(
              sourceRepoId === null
                ? and(eq(memories.installationId, installationId), isNull(memories.repoId))
                : and(
                    eq(memories.installationId, installationId),
                    eq(memories.repoId, sourceRepoId),
                  ),
            )
            .pipe(Effect.mapError(dbError));
          const active = rows.filter((row) => row.state !== "archived");
          if (active.length === 0) {
            return 0;
          }
          const now = new Date();
          yield* db
            .insert(memories)
            .values(
              active.map((source) => ({
                installationId,
                repoId: targetRepoId,
                category: source.category,
                pattern: source.pattern,
                rationale: source.rationale,
                pathGlob: source.pathGlob,
                confidence: source.confidence,
                observations: source.observations,
                state: source.state,
                pinned: source.pinned,
                edited: source.edited,
                disabled: source.disabled,
                source: `copied from ${source.source}`,
                lastSeenAt: now,
              })),
            )
            .pipe(Effect.mapError(dbError));
          return active.length;
        });

      const maintain = Effect.fn("Memories.maintain")(function* (installationId: number) {
        const all = yield* scoped(installationId, undefined);
        const now = yield* Clock.currentTimeMillis;
        const transitions = all
          .map((memory) => ({ memory, state: nextState(memory, now) }))
          .filter(({ memory, state }) => memory.state !== state);
        yield* Effect.forEach(
          transitions,
          ({ memory, state }) =>
            db.update(memories).set({ state }).where(eq(memories.id, memory.id)),
          { discard: true },
        ).pipe(Effect.mapError(dbError));

        const repoMemories = all.filter((memory) => memory.repoId !== null);
        const existingNorms = all.filter((memory) => memory.repoId === null);
        const proposals = proposeNorms(repoMemories, existingNorms);
        if (proposals.length > 0) {
          const nowDate = new Date(now);
          yield* db
            .insert(memories)
            .values(
              proposals.map((proposal) => ({
                installationId,
                repoId: null,
                category: proposal.category,
                pattern: proposal.pattern,
                rationale: proposal.rationale,
                pathGlob: null,
                confidence: confidenceFor(proposal.observations),
                observations: proposal.observations,
                state: "active" as const,
                pinned: false,
                edited: false,
                disabled: false,
                source: `promoted from ${proposal.repoIds.length} repos`,
                lastSeenAt: nowDate,
              })),
            )
            .pipe(Effect.mapError(dbError));
        }

        return { updated: transitions.length, norms: proposals.length };
      });

      return Memories.of({
        learn,
        learnFromDismissed,
        learnFromThread,
        reinforce,
        weaken,
        markApplied,
        remember,
        create,
        relevant,
        list,
        update,
        copy,
        copyAll,
        maintain,
      });
    }),
  );
}
