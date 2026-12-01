import type { RepoConfig } from "@cucabot/config";
import { matchesAnyGlob } from "@cucabot/core";
import { Db, dbError, type DbError, sharedRules } from "@cucabot/db";
import type { GitHubClient, GitHubError, RepoCoordinates } from "@cucabot/github";
import { and, eq, notInArray } from "drizzle-orm";
import { Context, Effect, Layer, Option } from "effect";
import {
  type AppliedGuideline,
  guidelineFooter,
  type InstructionFile,
  isRuleFile,
  renderGuidelines,
  ruleTitle,
  selectInstructionFiles,
  selectPatternRules,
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

const MAX_INSTRUCTION_FILES = 20;
const MAX_RULE_FILES = 50;
const MAX_FILE_BYTES = 50_000;

export const emptyBundle: GuidelineBundle = { applied: [], text: "", footer: [] };

/** Configured + auto-detected instruction files, read from the base branch. */
const instructionFiles = (input: LoadInput) =>
  Effect.gen(function* () {
    const { files, autoDetect } = input.config.guidelines;
    const tree = yield* input.client.getTree(input.coordinates, input.baseRef);
    const configured = new Set(files);
    const detected = tree.tree
      .filter((entry) => entry.type === "blob")
      .map((entry) => entry.path)
      .filter((path) => !configured.has(path) && matchesAnyGlob(autoDetect, path));
    const wanted = [
      ...files.map((path) => ({ path, source: "configured" as const })),
      ...detected.map((path) => ({ path, source: "auto-detected" as const })),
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

      const load = Effect.fn("Guidelines.load")(function* (input: LoadInput) {
        const files = yield* instructionFiles(input);
        const shared = yield* listSharedRules(input.installationId);
        const applied = [
          ...selectSharedRules(shared, input.changedPaths, input.diffText),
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
      });
    }),
  );
}
