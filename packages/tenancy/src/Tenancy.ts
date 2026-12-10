import { type VaultError, Vault } from "@cucabot/auth";
import { mergeLayers } from "@cucabot/contract";
import { ForbiddenError, InvalidInputError } from "@cucabot/core";
import {
  Db,
  dbError,
  type DbError,
  installationInvites,
  installationMembers,
  installationSecrets,
  installations,
  type MemberRole,
  repositories,
  repositorySecrets,
  user,
} from "@cucabot/db";
import { and, asc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { Context, Effect, Layer, Option, Predicate, type Redacted, Schema } from "effect";
import { decodeSettings, type InstallationSettings, SecretName } from "./settings.ts";

export interface InstallationInput {
  readonly id: number;
  readonly accountId: number;
  readonly accountLogin: string;
  readonly accountType: "User" | "Organization";
}

export interface RepositoryInput {
  readonly id: number;
  readonly owner: string;
  readonly name: string;
  readonly defaultBranch: string;
  readonly private: boolean;
}

export type InstallationRow = typeof installations.$inferSelect;
export type RepositoryRow = typeof repositories.$inferSelect;

export interface Membership {
  readonly installationId: number;
  readonly role: MemberRole;
}

export interface MemberRecord {
  readonly userId: string;
  readonly name: string;
  readonly email: string;
  readonly role: MemberRole;
  readonly createdAt: Date;
}

export interface InviteRecord {
  readonly id: string;
  readonly email: string;
  readonly role: MemberRole;
  readonly createdAt: Date;
}

export interface SecretStatus {
  readonly configured: ReadonlyArray<SecretName>;
  readonly inherited: ReadonlyArray<SecretName>;
}

const decodeSecretName = Schema.decodeUnknownOption(SecretName);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  Predicate.isObject(value) && !Array.isArray(value);

/** Pure: merges org-level settings with per-repo overrides. */
export const mergeInstallationSettings = (
  org: InstallationSettings,
  repo: InstallationSettings,
): InstallationSettings => {
  const mergedDefaults = mergeLayers([org.defaults ?? {}, repo.defaults ?? {}]);
  return {
    ...(isRecord(mergedDefaults) && Object.keys(mergedDefaults).length > 0
      ? { defaults: mergedDefaults }
      : {}),
    ...(repo.sharedRules !== undefined
      ? { sharedRules: repo.sharedRules }
      : org.sharedRules !== undefined
        ? { sharedRules: org.sharedRules }
        : {}),
    ...(repo.jira !== undefined
      ? { jira: repo.jira }
      : org.jira !== undefined
        ? { jira: org.jira }
        : {}),
    ...(repo.clickup !== undefined
      ? { clickup: repo.clickup }
      : org.clickup !== undefined
        ? { clickup: org.clickup }
        : {}),
    ...(repo.notion !== undefined
      ? { notion: repo.notion }
      : org.notion !== undefined
        ? { notion: org.notion }
        : {}),
    ...(repo.digestChannel !== undefined
      ? { digestChannel: repo.digestChannel }
      : org.digestChannel !== undefined
        ? { digestChannel: org.digestChannel }
        : {}),
  };
};

export class Tenancy extends Context.Service<
  Tenancy,
  {
    upsertInstallation(input: InstallationInput): Effect.Effect<void, DbError>;
    removeInstallation(id: number): Effect.Effect<void, DbError>;
    setSuspended(id: number, suspended: boolean): Effect.Effect<void, DbError>;
    getInstallation(id: number): Effect.Effect<Option.Option<InstallationRow>, DbError>;
    listInstallations(): Effect.Effect<ReadonlyArray<InstallationRow>, DbError>;
    settings(id: number): Effect.Effect<InstallationSettings, DbError>;
    updateSettings(id: number, settings: InstallationSettings): Effect.Effect<void, DbError>;
    repoSettings(repoId: number): Effect.Effect<InstallationSettings, DbError>;
    updateRepoSettings(
      installationId: number,
      repoId: number,
      settings: InstallationSettings,
    ): Effect.Effect<void, DbError>;
    effectiveSettings(
      installationId: number,
      repoId?: number,
    ): Effect.Effect<InstallationSettings, DbError>;
    upsertRepositories(
      installationId: number,
      repos: ReadonlyArray<RepositoryInput>,
    ): Effect.Effect<void, DbError>;
    syncRepositories(
      installationId: number,
      repos: ReadonlyArray<RepositoryInput>,
    ): Effect.Effect<void, DbError>;
    removeRepositories(ids: ReadonlyArray<number>): Effect.Effect<void, DbError>;
    getRepository(id: number): Effect.Effect<Option.Option<RepositoryRow>, DbError>;
    listRepositories(installationId: number): Effect.Effect<ReadonlyArray<RepositoryRow>, DbError>;
    setRepositoryEnabled(
      installationId: number,
      repoId: number,
      enabled: boolean,
    ): Effect.Effect<boolean, DbError>;
    isRepositoryEnabled(repoId: number): Effect.Effect<boolean, DbError>;
    markIndexed(
      repoId: number,
      sha: string,
      unsupportedLanguages?: ReadonlyArray<{ readonly language: string; readonly count: number }>,
    ): Effect.Effect<void, DbError>;
    replaceMemberships(
      userId: string,
      memberships: ReadonlyArray<Membership>,
    ): Effect.Effect<void, DbError>;
    memberships(userId: string): Effect.Effect<ReadonlyArray<Membership>, DbError>;
    requireMember(
      userId: string,
      installationId: number,
      role?: MemberRole,
    ): Effect.Effect<void, DbError | ForbiddenError>;
    listMembers(installationId: number): Effect.Effect<ReadonlyArray<MemberRecord>, DbError>;
    listInvites(installationId: number): Effect.Effect<ReadonlyArray<InviteRecord>, DbError>;
    addOrInviteMember(
      installationId: number,
      email: string,
      role: MemberRole,
      invitedBy: string,
    ): Effect.Effect<{ readonly invited: boolean }, DbError | InvalidInputError>;
    updateMemberRole(
      installationId: number,
      userId: string,
      role: MemberRole,
    ): Effect.Effect<void, DbError | InvalidInputError>;
    removeMember(
      installationId: number,
      userId: string,
    ): Effect.Effect<void, DbError | InvalidInputError>;
    deleteInvite(installationId: number, inviteId: string): Effect.Effect<void, DbError>;
    acceptPendingInvites(userId: string, email: string): Effect.Effect<number, DbError>;
    putSecret(
      installationId: number,
      name: SecretName,
      value: Redacted.Redacted,
      repoId?: number,
    ): Effect.Effect<void, DbError | VaultError | InvalidInputError>;
    secret(
      installationId: number,
      name: SecretName,
      repoId?: number,
    ): Effect.Effect<Option.Option<Redacted.Redacted>, DbError | VaultError>;
    deleteSecret(
      installationId: number,
      name: SecretName,
      repoId?: number,
    ): Effect.Effect<void, DbError>;
    secretStatus(installationId: number, repoId?: number): Effect.Effect<SecretStatus, DbError>;
  }
>()("@cucabot/tenancy/Tenancy") {
  static readonly layer = Layer.effect(
    Tenancy,
    Effect.gen(function* () {
      const db = yield* Db;
      const vault = yield* Vault;

      const upsertInstallation = (input: InstallationInput) =>
        db
          .insert(installations)
          .values(input)
          .onConflictDoUpdate({
            target: installations.id,
            set: { accountLogin: input.accountLogin, accountType: input.accountType },
          })
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      const removeInstallation = (id: number) =>
        db
          .delete(installations)
          .where(eq(installations.id, id))
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      const setSuspended = (id: number, suspended: boolean) =>
        db
          .update(installations)
          .set({ suspended })
          .where(eq(installations.id, id))
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      const getInstallation = (id: number) =>
        db
          .select()
          .from(installations)
          .where(eq(installations.id, id))
          .limit(1)
          .pipe(
            Effect.map((rows) => Option.fromNullishOr(rows[0])),
            Effect.mapError(dbError),
          );

      const listInstallations = () =>
        db
          .select()
          .from(installations)
          .where(eq(installations.suspended, false))
          .pipe(Effect.mapError(dbError));

      const settings = (id: number) =>
        getInstallation(id).pipe(
          Effect.map((row) =>
            Option.match(row, {
              onNone: () => ({}),
              onSome: (installation) => decodeSettings(installation.settings),
            }),
          ),
        );

      const updateSettings = (id: number, value: InstallationSettings) =>
        db
          .update(installations)
          .set({ settings: value })
          .where(eq(installations.id, id))
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      const getRepository = (id: number) =>
        db
          .select()
          .from(repositories)
          .where(eq(repositories.id, id))
          .limit(1)
          .pipe(
            Effect.map((rows) => Option.fromNullishOr(rows[0])),
            Effect.mapError(dbError),
          );

      const repoSettings = (repoId: number) =>
        getRepository(repoId).pipe(
          Effect.map((row) =>
            Option.match(row, {
              onNone: () => ({}),
              onSome: (repository) => decodeSettings(repository.settings),
            }),
          ),
        );

      const updateRepoSettings = (
        installationId: number,
        repoId: number,
        value: InstallationSettings,
      ) =>
        db
          .update(repositories)
          .set({ settings: value })
          .where(and(eq(repositories.id, repoId), eq(repositories.installationId, installationId)))
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      const effectiveSettings = (installationId: number, repoId?: number) =>
        Effect.gen(function* () {
          const org = yield* settings(installationId);
          if (repoId === undefined) {
            return org;
          }
          const repo = yield* repoSettings(repoId);
          return mergeInstallationSettings(org, repo);
        });

      const upsertRepositories = (installationId: number, repos: ReadonlyArray<RepositoryInput>) =>
        repos.length === 0
          ? Effect.void
          : Effect.forEach(
              repos,
              (repo) =>
                db
                  .insert(repositories)
                  .values({ ...repo, installationId })
                  .onConflictDoUpdate({
                    target: repositories.id,
                    set: {
                      installationId,
                      owner: repo.owner,
                      name: repo.name,
                      defaultBranch: repo.defaultBranch,
                      private: repo.private,
                    },
                  }),
              { discard: true },
            ).pipe(Effect.mapError(dbError));

      const syncRepositories = (installationId: number, repos: ReadonlyArray<RepositoryInput>) =>
        Effect.gen(function* () {
          yield* upsertRepositories(installationId, repos);
          if (repos.length === 0) {
            yield* db
              .delete(repositories)
              .where(eq(repositories.installationId, installationId))
              .pipe(Effect.asVoid, Effect.mapError(dbError));
            return;
          }
          const keepIds = repos.map((repo) => repo.id);
          yield* db
            .delete(repositories)
            .where(
              and(
                eq(repositories.installationId, installationId),
                notInArray(repositories.id, keepIds),
              ),
            )
            .pipe(Effect.asVoid, Effect.mapError(dbError));
        });

      const removeRepositories = (ids: ReadonlyArray<number>) =>
        ids.length === 0
          ? Effect.void
          : db
              .delete(repositories)
              .where(inArray(repositories.id, [...ids]))
              .pipe(Effect.asVoid, Effect.mapError(dbError));

      const listRepositories = (installationId: number) =>
        db
          .select()
          .from(repositories)
          .where(eq(repositories.installationId, installationId))
          .orderBy(asc(repositories.name))
          .pipe(Effect.mapError(dbError));

      const setRepositoryEnabled = (installationId: number, repoId: number, enabled: boolean) =>
        db
          .update(repositories)
          .set({ enabled })
          .where(and(eq(repositories.id, repoId), eq(repositories.installationId, installationId)))
          .returning({ id: repositories.id })
          .pipe(
            Effect.map((rows) => rows.length > 0),
            Effect.mapError(dbError),
          );

      const isRepositoryEnabled = (repoId: number) =>
        getRepository(repoId).pipe(
          Effect.map((row) =>
            Option.match(row, { onNone: () => false, onSome: (repo) => repo.enabled }),
          ),
        );

      const markIndexed = (
        repoId: number,
        sha: string,
        unsupportedLanguages?: ReadonlyArray<{ readonly language: string; readonly count: number }>,
      ) =>
        db
          .update(repositories)
          .set({
            indexedSha: sha,
            indexedAt: new Date(),
            ...(unsupportedLanguages === undefined ? {} : { unsupportedLanguages }),
          })
          .where(eq(repositories.id, repoId))
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      const replaceMemberships = (userId: string, memberships: ReadonlyArray<Membership>) =>
        Effect.gen(function* () {
          const known = yield* db
            .select({ id: installations.id })
            .from(installations)
            .where(
              inArray(
                installations.id,
                memberships.map((membership) => membership.installationId),
              ),
            );
          const knownIds = new Set(known.map((row) => row.id));
          const rows = memberships
            .filter((membership) => knownIds.has(membership.installationId))
            .map((membership) => ({ ...membership, userId }));
          yield* db.delete(installationMembers).where(
            rows.length === 0
              ? eq(installationMembers.userId, userId)
              : and(
                  eq(installationMembers.userId, userId),
                  notInArray(
                    installationMembers.installationId,
                    rows.map((row) => row.installationId),
                  ),
                ),
          );
          yield* Effect.forEach(
            rows,
            (row) =>
              db
                .insert(installationMembers)
                .values(row)
                .onConflictDoUpdate({
                  target: [installationMembers.installationId, installationMembers.userId],
                  set: { role: row.role },
                }),
            { discard: true },
          );
        }).pipe(Effect.mapError(dbError));

      const memberships = (userId: string) =>
        db
          .select({
            installationId: installationMembers.installationId,
            role: installationMembers.role,
          })
          .from(installationMembers)
          .where(eq(installationMembers.userId, userId))
          .pipe(Effect.mapError(dbError));

      const requireMember = (userId: string, installationId: number, role?: MemberRole) =>
        memberships(userId).pipe(
          Effect.flatMap((rows) => {
            const membership = rows.find((row) => row.installationId === installationId);
            const allowed =
              membership !== undefined && (role !== "admin" || membership.role === "admin");
            return allowed
              ? Effect.void
              : Effect.fail(
                  new ForbiddenError({ message: `No ${role ?? "member"} access to installation` }),
                );
          }),
        );

      const listMembers = (installationId: number) =>
        db
          .select({
            userId: installationMembers.userId,
            name: user.name,
            email: user.email,
            role: installationMembers.role,
            createdAt: installationMembers.createdAt,
          })
          .from(installationMembers)
          .innerJoin(user, eq(user.id, installationMembers.userId))
          .where(eq(installationMembers.installationId, installationId))
          .orderBy(asc(installationMembers.createdAt))
          .pipe(Effect.mapError(dbError));

      const listInvites = (installationId: number) =>
        db
          .select({
            id: installationInvites.id,
            email: installationInvites.email,
            role: installationInvites.role,
            createdAt: installationInvites.createdAt,
          })
          .from(installationInvites)
          .where(eq(installationInvites.installationId, installationId))
          .orderBy(asc(installationInvites.createdAt))
          .pipe(Effect.mapError(dbError));

      const addOrInviteMember = (
        installationId: number,
        rawEmail: string,
        role: MemberRole,
        invitedBy: string,
      ) =>
        Effect.gen(function* () {
          const email = rawEmail.trim().toLowerCase();
          if (!/^\S+@\S+\.\S+$/.test(email)) {
            return yield* new InvalidInputError({ message: "Enter a valid email address" });
          }
          const existing = yield* db
            .select({ id: user.id })
            .from(user)
            .where(sql`lower(${user.email}) = ${email}`)
            .limit(1)
            .pipe(Effect.mapError(dbError));
          const [matchedUser] = existing;
          if (matchedUser !== undefined) {
            yield* db
              .insert(installationMembers)
              .values({ installationId, userId: matchedUser.id, role })
              .onConflictDoUpdate({
                target: [installationMembers.installationId, installationMembers.userId],
                set: { role },
              })
              .pipe(Effect.mapError(dbError));
            yield* db
              .delete(installationInvites)
              .where(
                and(
                  eq(installationInvites.installationId, installationId),
                  eq(installationInvites.email, email),
                ),
              )
              .pipe(Effect.mapError(dbError));
            return { invited: false };
          }
          yield* db
            .insert(installationInvites)
            .values({ installationId, email, role, invitedBy })
            .onConflictDoUpdate({
              target: [installationInvites.installationId, installationInvites.email],
              set: { role, invitedBy },
            })
            .pipe(Effect.mapError(dbError));
          return { invited: true };
        });

      const ensureOtherAdminExists = (installationId: number, targetUserId: string) =>
        Effect.gen(function* () {
          const admins = yield* db
            .select({ userId: installationMembers.userId })
            .from(installationMembers)
            .where(
              and(
                eq(installationMembers.installationId, installationId),
                eq(installationMembers.role, "admin"),
              ),
            )
            .pipe(Effect.mapError(dbError));
          const remaining = admins.filter((row) => row.userId !== targetUserId);
          if (remaining.length === 0) {
            return yield* new InvalidInputError({
              message: "An organization must keep at least one admin",
            });
          }
        });

      const updateMemberRole = (installationId: number, userId: string, role: MemberRole) =>
        Effect.gen(function* () {
          if (role !== "admin") {
            yield* ensureOtherAdminExists(installationId, userId);
          }
          yield* db
            .update(installationMembers)
            .set({ role })
            .where(
              and(
                eq(installationMembers.installationId, installationId),
                eq(installationMembers.userId, userId),
              ),
            )
            .pipe(Effect.asVoid, Effect.mapError(dbError));
        });

      const removeMember = (installationId: number, userId: string) =>
        Effect.gen(function* () {
          yield* ensureOtherAdminExists(installationId, userId);
          yield* db
            .delete(installationMembers)
            .where(
              and(
                eq(installationMembers.installationId, installationId),
                eq(installationMembers.userId, userId),
              ),
            )
            .pipe(Effect.asVoid, Effect.mapError(dbError));
        });

      const deleteInvite = (installationId: number, inviteId: string) =>
        db
          .delete(installationInvites)
          .where(
            and(
              eq(installationInvites.installationId, installationId),
              eq(installationInvites.id, inviteId),
            ),
          )
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      const acceptPendingInvites = (userId: string, rawEmail: string) =>
        Effect.gen(function* () {
          const email = rawEmail.trim().toLowerCase();
          if (email === "") {
            return 0;
          }
          const pending = yield* db
            .select()
            .from(installationInvites)
            .where(eq(installationInvites.email, email))
            .pipe(Effect.mapError(dbError));
          if (pending.length === 0) {
            return 0;
          }
          yield* Effect.forEach(
            pending,
            (invite) =>
              db
                .insert(installationMembers)
                .values({
                  installationId: invite.installationId,
                  userId,
                  role: invite.role,
                })
                .onConflictDoNothing(),
            { discard: true },
          ).pipe(Effect.mapError(dbError));
          yield* db
            .delete(installationInvites)
            .where(
              inArray(
                installationInvites.id,
                pending.map((invite) => invite.id),
              ),
            )
            .pipe(Effect.mapError(dbError));
          return pending.length;
        });

      const putSecret = (
        installationId: number,
        name: SecretName,
        value: Redacted.Redacted,
        repoId?: number,
      ) =>
        Effect.gen(function* () {
          const ciphertext = yield* vault.encrypt(value);
          if (repoId !== undefined) {
            const repo = yield* getRepository(repoId);
            if (Option.isNone(repo) || repo.value.installationId !== installationId) {
              return yield* new InvalidInputError({ message: "Repository not found" });
            }
            yield* db
              .insert(repositorySecrets)
              .values({ repoId, name, ciphertext })
              .onConflictDoUpdate({
                target: [repositorySecrets.repoId, repositorySecrets.name],
                set: { ciphertext },
              })
              .pipe(Effect.mapError(dbError));
            return;
          }
          yield* db
            .insert(installationSecrets)
            .values({ installationId, name, ciphertext })
            .onConflictDoUpdate({
              target: [installationSecrets.installationId, installationSecrets.name],
              set: { ciphertext },
            })
            .pipe(Effect.mapError(dbError));
        });

      const secret = (installationId: number, name: SecretName, repoId?: number) =>
        Effect.gen(function* () {
          if (repoId !== undefined) {
            const repoRows = yield* db
              .select({ ciphertext: repositorySecrets.ciphertext })
              .from(repositorySecrets)
              .where(and(eq(repositorySecrets.repoId, repoId), eq(repositorySecrets.name, name)))
              .limit(1)
              .pipe(Effect.mapError(dbError));
            const [repoRow] = repoRows;
            if (repoRow !== undefined) {
              return Option.some(yield* vault.decrypt(repoRow.ciphertext));
            }
          }
          const rows = yield* db
            .select({ ciphertext: installationSecrets.ciphertext })
            .from(installationSecrets)
            .where(
              and(
                eq(installationSecrets.installationId, installationId),
                eq(installationSecrets.name, name),
              ),
            )
            .limit(1)
            .pipe(Effect.mapError(dbError));
          const [row] = rows;
          return row === undefined
            ? Option.none()
            : Option.some(yield* vault.decrypt(row.ciphertext));
        });

      const deleteSecret = (installationId: number, name: SecretName, repoId?: number) =>
        repoId !== undefined
          ? db
              .delete(repositorySecrets)
              .where(and(eq(repositorySecrets.repoId, repoId), eq(repositorySecrets.name, name)))
              .pipe(Effect.asVoid, Effect.mapError(dbError))
          : db
              .delete(installationSecrets)
              .where(
                and(
                  eq(installationSecrets.installationId, installationId),
                  eq(installationSecrets.name, name),
                ),
              )
              .pipe(Effect.asVoid, Effect.mapError(dbError));

      const secretStatus = (installationId: number, repoId?: number) =>
        Effect.gen(function* () {
          const orgRows = yield* db
            .select({ name: installationSecrets.name })
            .from(installationSecrets)
            .where(eq(installationSecrets.installationId, installationId))
            .pipe(Effect.mapError(dbError));
          const orgNames = orgRows.flatMap((row) => Option.toArray(decodeSecretName(row.name)));
          if (repoId === undefined) {
            return { configured: orgNames, inherited: [] } satisfies SecretStatus;
          }
          const repoRows = yield* db
            .select({ name: repositorySecrets.name })
            .from(repositorySecrets)
            .where(eq(repositorySecrets.repoId, repoId))
            .pipe(Effect.mapError(dbError));
          const repoNames = repoRows.flatMap((row) => Option.toArray(decodeSecretName(row.name)));
          const repoSet = new Set(repoNames);
          return {
            configured: repoNames,
            inherited: orgNames.filter((name) => !repoSet.has(name)),
          } satisfies SecretStatus;
        });

      return Tenancy.of({
        upsertInstallation,
        removeInstallation,
        setSuspended,
        getInstallation,
        listInstallations,
        settings,
        updateSettings,
        repoSettings,
        updateRepoSettings,
        effectiveSettings,
        upsertRepositories,
        syncRepositories,
        removeRepositories,
        getRepository,
        listRepositories,
        setRepositoryEnabled,
        isRepositoryEnabled,
        markIndexed,
        replaceMemberships,
        memberships,
        requireMember,
        listMembers,
        listInvites,
        addOrInviteMember,
        updateMemberRole,
        removeMember,
        deleteInvite,
        acceptPendingInvites,
        putSecret,
        secret,
        deleteSecret,
        secretStatus,
      });
    }),
  );
}
