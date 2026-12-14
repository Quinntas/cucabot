import type { RepoConfig } from "@cucabot/config";
import { isWithinDirectory, matchesAnyGlob, NotFoundError } from "@cucabot/core";
import { Db, dbError, type DbError, repoGuidelines, sharedRules } from "@cucabot/db";
import type { GitHubClient, GitHubError, RepoCoordinates } from "@cucabot/github";
import { and, desc, eq, isNull, notInArray, or } from "drizzle-orm";
import { Context, Effect, Layer, Option } from "effect";
import { agentInstructionDirectory, isAgentInstructionFile } from "./agentInstructions.ts";
import {
  type AppliedGuideline,
  guidelineFooter,
  type InstructionFile,
  isRuleFile,
  renderGuidelines,
  type RepoGuideline,
  ruleTitle,
  selectInstructionFiles,
  selectPatternRules,
  selectRepoGuidelines,
  selectSharedRules,
  type SharedRule,
} from "./select.ts";

export interface GuidelineBundle {
  readonly applied: ReadonlyArray<AppliedGuideline>;
  readonly text: string;
  readonly footer: ReadonlyArray<string>;
}

export interface LoadInput {
  readonly client: GitHubClient;
  readonly coordinates: RepoCoordinates;
  /** Rules are read from the base branch so a PR cannot change its own rules. */
  readonly baseRef: string;
  readonly installationId: number;
  readonly repoId?: number;
  readonly config: RepoConfig;
  readonly changedPaths: ReadonlyArray<string>;
  readonly diffText: string;
}

export interface SharedRulesSourceInput {
  readonly client: GitHubClient;
  readonly installationId: number;
  readonly repo: string;
  readonly branch?: string;
  readonly root?: string;
}

export interface SyncResult {
  readonly mapped: number;
  readonly skipped: ReadonlyArray<string>;
}

export interface CreateGuidelineArgs {
  readonly installationId: number;
  readonly repoId?: number | null;
  readonly title: string;
  readonly pathGlob?: string | null;
  readonly content: string;
  readonly enabled?: boolean;
}

export interface UpdateGuidelineArgs {
  readonly title?: string;
  readonly pathGlob?: string | null;
  readonly content?: string;
  readonly enabled?: boolean;
}

const MAX_INSTRUCTION_FILES = 20;
const MAX_AGENT_INSTRUCTION_FILES = 8;
const MAX_RULE_FILES = 50;
const MAX_FILE_BYTES = 50_000;

export const emptyBundle: GuidelineBundle = { applied: [], text: "", footer: [] };

const toRepoGuideline = (row: typeof repoGuidelines.$inferSelect): RepoGuideline => ({
  id: row.id,
  repoId: row.repoId,
  title: row.title,
  pathGlob: row.pathGlob,
  content: row.content,
  enabled: row.enabled,
  updatedAt: row.updatedAt,
});

/** Configured + auto-detected instruction files, read from the base branch. */
const instructionFiles = (input: LoadInput) =>
  Effect.gen(function* () {
    const { files, autoDetect, agentInstructions } = input.config.guidelines;
    const tree = yield* input.client.getTree(input.coordinates, input.baseRef);
    const configured = new Set(files);
    const blobs = tree.tree.filter((entry) => entry.type === "blob").map((entry) => entry.path);
    const detected = blobs.filter(
      (path) => !configured.has(path) && matchesAnyGlob(autoDetect, path),
    );
    const detectedSet = new Set(detected);
    // Agent files only load when they could apply to this change, shallowest first.
    const agentFiles = agentInstructions
      ? blobs
          .filter(
            (path) =>
              !configured.has(path) && !detectedSet.has(path) && isAgentInstructionFile(path),
          )
          .filter((path) =>
            input.changedPaths.some((changed) =>
              isWithinDirectory(agentInstructionDirectory(path), changed),
            ),
          )
          .toSorted((left, right) => left.split("/").length - right.split("/").length)
          .slice(0, MAX_AGENT_INSTRUCTION_FILES)
      : [];
    const wanted = [
      ...files.map((path) => ({ path, source: "configured" as const })),
      ...detected.map((path) => ({ path, source: "auto-detected" as const })),
      ...agentFiles.map((path) => ({ path, source: "auto-detected" as const })),
    ].slice(0, MAX_INSTRUCTION_FILES);
    const loaded = yield* Effect.forEach(
      wanted,
      (entry) =>
        input.client.getFileContent(input.coordinates, entry.path, input.baseRef).pipe(
          Effect.map((content) =>
            Option.map(content, (text): InstructionFile => ({
              ...entry,
              content: text.slice(0, MAX_FILE_BYTES),
            })),
          ),
        ),
      { concurrency: 4 },
    );
    return loaded.flatMap((file) => Option.toArray(file));
  });

export class Guidelines extends Context.Service<
  Guidelines,
  {
    load(input: LoadInput): Effect.Effect<GuidelineBundle, DbError | GitHubError>;
    syncSharedRules(
      input: SharedRulesSourceInput,
    ): Effect.Effect<SyncResult, DbError | GitHubError>;
    listSharedRules(installationId: number): Effect.Effect<ReadonlyArray<SharedRule>, DbError>;
    setSharedRuleMode(
      installationId: number,
      path: string,
      mode: SharedRule["mode"],
    ): Effect.Effect<void, DbError>;
    disableSharedRules(installationId: number): Effect.Effect<void, DbError>;
    listRepoGuidelines(
      installationId: number,
      repoId?: number,
    ): Effect.Effect<ReadonlyArray<RepoGuideline>, DbError>;
    createRepoGuideline(input: CreateGuidelineArgs): Effect.Effect<string, DbError>;
    updateRepoGuideline(
      installationId: number,
      id: string,
      patch: UpdateGuidelineArgs,
    ): Effect.Effect<void, DbError>;
    deleteRepoGuideline(installationId: number, id: string): Effect.Effect<void, DbError>;
    copyRepoGuideline(
      installationId: number,
      id: string,
      targetRepoId: number | null,
    ): Effect.Effect<string, DbError | NotFoundError>;
    copyAllRepoGuidelines(
      installationId: number,
      sourceRepoId: number | null,
      targetRepoId: number | null,
    ): Effect.Effect<number, DbError>;
  }
>()("@cucabot/guidelines/Guidelines") {
  static readonly layer = Layer.effect(
    Guidelines,
    Effect.gen(function* () {
      const db = yield* Db;

      const listSharedRules = (installationId: number) =>
        db
          .select({
            path: sharedRules.path,
            title: sharedRules.title,
            content: sharedRules.content,
            mode: sharedRules.mode,
          })
          .from(sharedRules)
          .where(eq(sharedRules.installationId, installationId))
          .pipe(Effect.mapError(dbError));

      const listRepoGuidelines = (installationId: number, repoId?: number) =>
        db
          .select()
          .from(repoGuidelines)
          .where(
            repoId === undefined
              ? eq(repoGuidelines.installationId, installationId)
              : and(
                  eq(repoGuidelines.installationId, installationId),
                  or(eq(repoGuidelines.repoId, repoId), isNull(repoGuidelines.repoId)),
                ),
          )
          .orderBy(desc(repoGuidelines.updatedAt))
          .pipe(
            Effect.map((rows) => rows.map(toRepoGuideline)),
            Effect.mapError(dbError),
          );

      const createRepoGuideline = (input: CreateGuidelineArgs) =>
        db
          .insert(repoGuidelines)
          .values({
            installationId: input.installationId,
            repoId: input.repoId ?? null,
            title: input.title,
            pathGlob:
              input.pathGlob === undefined ||
              input.pathGlob === null ||
              input.pathGlob.trim() === ""
                ? null
                : input.pathGlob.trim(),
            content: input.content,
            enabled: input.enabled ?? true,
          })
          .returning({ id: repoGuidelines.id })
          .pipe(
            Effect.map((rows) => rows[0]?.id ?? ""),
            Effect.mapError(dbError),
          );

      const updateRepoGuideline = (
        installationId: number,
        id: string,
        patch: UpdateGuidelineArgs,
      ) =>
        db
          .update(repoGuidelines)
          .set({
            ...(patch.title === undefined ? {} : { title: patch.title }),
            ...(patch.pathGlob === undefined
              ? {}
              : {
                  pathGlob:
                    patch.pathGlob === null || patch.pathGlob.trim() === ""
                      ? null
                      : patch.pathGlob.trim(),
                }),
            ...(patch.content === undefined ? {} : { content: patch.content }),
            ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
          })
          .where(and(eq(repoGuidelines.installationId, installationId), eq(repoGuidelines.id, id)))
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      const deleteRepoGuideline = (installationId: number, id: string) =>
        db
          .delete(repoGuidelines)
          .where(and(eq(repoGuidelines.installationId, installationId), eq(repoGuidelines.id, id)))
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      const copyRepoGuideline = (installationId: number, id: string, targetRepoId: number | null) =>
        Effect.gen(function* () {
          const [source] = yield* db
            .select()
            .from(repoGuidelines)
            .where(
              and(eq(repoGuidelines.installationId, installationId), eq(repoGuidelines.id, id)),
            )
            .limit(1)
            .pipe(Effect.mapError(dbError));
          if (source === undefined) {
            return yield* new NotFoundError({ entity: "guideline", id });
          }
          return yield* createRepoGuideline({
            installationId,
            repoId: targetRepoId,
            title: source.title,
            pathGlob: source.pathGlob,
            content: source.content,
            enabled: source.enabled,
          });
        });

      const copyAllRepoGuidelines = (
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
            .from(repoGuidelines)
            .where(
              sourceRepoId === null
                ? and(
                    eq(repoGuidelines.installationId, installationId),
                    isNull(repoGuidelines.repoId),
                  )
                : and(
                    eq(repoGuidelines.installationId, installationId),
                    eq(repoGuidelines.repoId, sourceRepoId),
                  ),
            )
            .pipe(Effect.mapError(dbError));
          if (rows.length === 0) {
            return 0;
          }
          yield* db
            .insert(repoGuidelines)
            .values(
              rows.map((row) => ({
                installationId,
                repoId: targetRepoId,
                title: row.title,
                pathGlob: row.pathGlob,
                content: row.content,
                enabled: row.enabled,
              })),
            )
            .pipe(Effect.mapError(dbError));
          return rows.length;
        });

      const load = Effect.fn("Guidelines.load")(function* (input: LoadInput) {
        const files = yield* instructionFiles(input);
        const shared = yield* listSharedRules(input.installationId);
        const custom = yield* listRepoGuidelines(input.installationId, input.repoId);
        const applied = [
          ...selectSharedRules(shared, input.changedPaths, input.diffText),
          ...selectRepoGuidelines(input.changedPaths, custom),
          ...selectInstructionFiles(input.changedPaths, files),
          ...selectPatternRules(input.changedPaths, input.config.guidelines.patterns),
        ];
        return { applied, text: renderGuidelines(applied), footer: guidelineFooter(applied) };
      });

      const syncSharedRules = Effect.fn("Guidelines.syncSharedRules")(function* (
        input: SharedRulesSourceInput,
      ) {
        const [owner = "", repo = ""] = input.repo.split("/");
        const coordinates = { owner, repo };
        const branch =
          input.branch ?? (yield* input.client.getRepository(coordinates)).default_branch;
        const root = (input.root ?? "").replace(/^\/|\/$/g, "");
        const tree = yield* input.client.getTree(coordinates, branch);
        const candidates = tree.tree
          .filter(
            (entry) => entry.type === "blob" && (root === "" || entry.path.startsWith(`${root}/`)),
          )
          .map((entry) => ({ path: entry.path, size: entry.size ?? 0 }));
        const rules = candidates
          .filter((entry) => isRuleFile(entry.path) && entry.size <= MAX_FILE_BYTES)
          .slice(0, MAX_RULE_FILES);
        const skipped = candidates
          .filter((entry) => !rules.some((rule) => rule.path === entry.path))
          .map((entry) => entry.path);
        const contents = yield* Effect.forEach(
          rules,
          (rule) =>
            input.client
              .getFileContent(coordinates, rule.path, branch)
              .pipe(
                Effect.map((content) => Option.map(content, (text) => ({ path: rule.path, text }))),
              ),
          { concurrency: 4 },
        );
        const mapped = contents.flatMap((entry) => Option.toArray(entry));
        yield* Effect.forEach(
          mapped,
          (entry) =>
            db
              .insert(sharedRules)
              .values({
                installationId: input.installationId,
                path: entry.path,
                title: ruleTitle(entry.path, entry.text),
                content: entry.text,
              })
              .onConflictDoUpdate({
                target: [sharedRules.installationId, sharedRules.path],
                set: { title: ruleTitle(entry.path, entry.text), content: entry.text },
              }),
          { discard: true },
        ).pipe(Effect.mapError(dbError));
        yield* db
          .delete(sharedRules)
          .where(
            mapped.length === 0
              ? eq(sharedRules.installationId, input.installationId)
              : and(
                  eq(sharedRules.installationId, input.installationId),
                  notInArray(
                    sharedRules.path,
                    mapped.map((entry) => entry.path),
                  ),
                ),
          )
          .pipe(Effect.mapError(dbError));
        return { mapped: mapped.length, skipped };
      });

      const setSharedRuleMode = (installationId: number, path: string, mode: SharedRule["mode"]) =>
        db
          .update(sharedRules)
          .set({ mode })
          .where(and(eq(sharedRules.installationId, installationId), eq(sharedRules.path, path)))
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      const disableSharedRules = (installationId: number) =>
        db
          .delete(sharedRules)
          .where(eq(sharedRules.installationId, installationId))
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      return Guidelines.of({
        load,
        syncSharedRules,
        listSharedRules,
        setSharedRuleMode,
        disableSharedRules,
        listRepoGuidelines,
        createRepoGuideline,
        updateRepoGuideline,
        deleteRepoGuideline,
        copyRepoGuideline,
        copyAllRepoGuidelines,
      });
    }),
  );
}
