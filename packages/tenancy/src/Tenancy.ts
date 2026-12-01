import { type VaultError, Vault } from "@cucabot/auth";
import { ForbiddenError } from "@cucabot/core";
import {
  Db,
  dbError,
  type DbError,
  installationMembers,
  installationSecrets,
  installations,
  type MemberRole,
  repositories,
} from "@cucabot/db";
import { and, eq, inArray, notInArray } from "drizzle-orm";
import { Context, Effect, Layer, Option, type Redacted } from "effect";
import { decodeSettings, type InstallationSettings, type SecretName } from "./settings.ts";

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
    upsertRepositories(
      installationId: number,
      repos: ReadonlyArray<RepositoryInput>,
    ): Effect.Effect<void, DbError>;
    removeRepositories(ids: ReadonlyArray<number>): Effect.Effect<void, DbError>;
    getRepository(id: number): Effect.Effect<Option.Option<RepositoryRow>, DbError>;
    listRepositories(installationId: number): Effect.Effect<ReadonlyArray<RepositoryRow>, DbError>;
    markIndexed(repoId: number, sha: string): Effect.Effect<void, DbError>;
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
    putSecret(
      installationId: number,
      name: SecretName,
      value: Redacted.Redacted,
    ): Effect.Effect<void, DbError | VaultError>;
    secret(
      installationId: number,
      name: SecretName,
    ): Effect.Effect<Option.Option<Redacted.Redacted>, DbError | VaultError>;
    deleteSecret(installationId: number, name: SecretName): Effect.Effect<void, DbError>;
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

      const removeRepositories = (ids: ReadonlyArray<number>) =>
        ids.length === 0
          ? Effect.void
          : db
              .delete(repositories)
              .where(inArray(repositories.id, [...ids]))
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

      const listRepositories = (installationId: number) =>
        db
          .select()
          .from(repositories)
          .where(eq(repositories.installationId, installationId))
          .pipe(Effect.mapError(dbError));

      const markIndexed = (repoId: number, sha: string) =>
        db
          .update(repositories)
          .set({ indexedSha: sha, indexedAt: new Date() })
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

      const putSecret = (installationId: number, name: SecretName, value: Redacted.Redacted) =>
        Effect.gen(function* () {
          const ciphertext = yield* vault.encrypt(value);
          yield* db
            .insert(installationSecrets)
            .values({ installationId, name, ciphertext })
            .onConflictDoUpdate({
              target: [installationSecrets.installationId, installationSecrets.name],
              set: { ciphertext },
            })
            .pipe(Effect.mapError(dbError));
        });

      const secret = (installationId: number, name: SecretName) =>
        db
          .select({ ciphertext: installationSecrets.ciphertext })
          .from(installationSecrets)
          .where(
            and(
              eq(installationSecrets.installationId, installationId),
              eq(installationSecrets.name, name),
            ),
          )
          .limit(1)
          .pipe(
            Effect.mapError(dbError),
            Effect.flatMap(([row]) =>
              row === undefined
                ? Effect.succeedNone
                : vault.decrypt(row.ciphertext).pipe(Effect.map(Option.some)),
            ),
          );

      const deleteSecret = (installationId: number, name: SecretName) =>
        db
          .delete(installationSecrets)
          .where(
            and(
              eq(installationSecrets.installationId, installationId),
              eq(installationSecrets.name, name),
            ),
          )
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      return Tenancy.of({
        upsertInstallation,
        removeInstallation,
        setSuspended,
        getInstallation,
        listInstallations,
        settings,
        updateSettings,
        upsertRepositories,
        removeRepositories,
        getRepository,
        listRepositories,
        markIndexed,
        replaceMemberships,
        memberships,
        requireMember,
        putSecret,
        secret,
        deleteSecret,
      });
    }),
  );
}
