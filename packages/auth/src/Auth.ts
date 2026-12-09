import { AppConfig } from "@cucabot/config";
import { BRAND } from "@cucabot/contract";
import {
  account,
  type CliTokenKind,
  cliTokens,
  Db,
  dbError,
  type DbError,
  user,
} from "@cucabot/db";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { createHash, randomBytes } from "node:crypto";
import { createBetterAuth } from "./betterAuth.ts";

export class AuthError extends Schema.TaggedError<AuthError>()("AuthError", {
  message: Schema.String,
}) {}

export interface SessionUser {
  readonly userId: string;
  readonly email: string;
  readonly name: string;
}

export interface LinkedAccount {
  readonly id: string;
  readonly providerId: string;
  readonly accountId: string;
  readonly scope: string | null;
}

export interface CliTokenRecord {
  readonly id: string;
  readonly label: string;
  readonly prefix: string;
  readonly kind: CliTokenKind;
  readonly installationId: number | null;
  readonly expiresAt: Date;
  readonly lastUsedAt: Date | null;
  readonly createdAt: Date;
}

export interface CreatedCliToken extends CliTokenRecord {
  readonly token: string;
}

export type UnlinkResult = "unlinked" | "not_linked" | "last_account";

const DAY_MS = 24 * 60 * 60 * 1000;

export const hashCliToken = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");

export const extractBearerToken = (headers: Headers): Option.Option<string> => {
  const header = headers.get("authorization");
  if (header === null) {
    return Option.none();
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] === undefined ? Option.none() : Option.some(match[1]);
};

const toAuthError = (cause: unknown) =>
  new AuthError({ message: cause instanceof Error ? cause.message : "Authentication failed" });

export class Auth extends Context.Service<
  Auth,
  {
    /** Handles Better Auth routes (`/api/auth/*`). */
    handler(request: Request): Effect.Effect<Response, AuthError>;
    /** Resolves user from Bearer CLI token first, then Better Auth session cookie. */
    session(headers: Headers): Effect.Effect<Option.Option<SessionUser>, AuthError>;
    /** Returns a fresh provider access token (refreshing when expired). */
    accessToken(input: {
      readonly userId: string;
      readonly accountId: string;
    }): Effect.Effect<Redacted.Redacted, AuthError>;
    listAccounts(userId: string): Effect.Effect<ReadonlyArray<LinkedAccount>, DbError>;
    findAccount(
      userId: string,
      providerId: string,
    ): Effect.Effect<Option.Option<LinkedAccount>, DbError>;
    /**
     * Unlinks a social provider from the user. Model credentials bound to that
     * account are deleted with it (foreign key cascade). The last linked
     * account can't be removed, since the user could no longer sign in.
     */
    unlinkAccount(userId: string, providerId: string): Effect.Effect<UnlinkResult, DbError>;
    createCliToken(input: {
      readonly userId: string;
      readonly label: string;
      readonly ttlDays?: number;
      readonly kind?: CliTokenKind;
      readonly installationId?: number | null;
    }): Effect.Effect<CreatedCliToken, DbError>;
    listCliTokens(userId: string): Effect.Effect<ReadonlyArray<CliTokenRecord>, DbError>;
    revokeCliToken(userId: string, id: string): Effect.Effect<void, DbError>;
  }
>()("@cucabot/auth/Auth") {
  static readonly layer = Layer.effect(
    Auth,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const auth = createBetterAuth(config);
      const db = yield* Db;

      const handler = (request: Request) =>
        Effect.tryPromise({ try: () => auth.handler(request), catch: toAuthError });

      const bearerSession = (token: string): Effect.Effect<Option.Option<SessionUser>, AuthError> =>
        Effect.gen(function* () {
          const now = new Date();
          const rows = yield* db
            .select({
              tokenId: cliTokens.id,
              userId: user.id,
              email: user.email,
              name: user.name,
            })
            .from(cliTokens)
            .innerJoin(user, eq(user.id, cliTokens.userId))
            .where(
              and(
                eq(cliTokens.tokenHash, hashCliToken(token)),
                isNull(cliTokens.revokedAt),
                gt(cliTokens.expiresAt, now),
              ),
            )
            .limit(1)
            .pipe(Effect.mapError(toAuthError));
          const [row] = rows;
          if (row === undefined) {
            return Option.none<SessionUser>();
          }
          yield* db
            .update(cliTokens)
            .set({ lastUsedAt: now })
            .where(eq(cliTokens.id, row.tokenId))
            .pipe(Effect.ignore);
          return Option.some({ userId: row.userId, email: row.email, name: row.name });
        });

      const session = (headers: Headers) => {
        const bearer = extractBearerToken(headers);
        if (Option.isSome(bearer)) {
          return bearerSession(bearer.value);
        }
        return Effect.tryPromise({
          try: () => auth.api.getSession({ headers }),
          catch: toAuthError,
        }).pipe(
          Effect.map((result) =>
            result === null
              ? Option.none<SessionUser>()
              : Option.some({
                  userId: result.user.id,
                  email: result.user.email,
                  name: result.user.name,
                }),
          ),
        );
      };

      const accessToken = (input: { readonly userId: string; readonly accountId: string }) =>
        Effect.tryPromise({
          try: () =>
            auth.api.getAccessToken({
              body: { accountId: input.accountId, userId: input.userId },
            }),
          catch: toAuthError,
        }).pipe(Effect.map((result) => Redacted.make(result.accessToken)));

      const columns = {
        id: account.id,
        providerId: account.providerId,
        accountId: account.accountId,
        scope: account.scope,
      };

      const listAccounts = (userId: string) =>
        db
          .select(columns)
          .from(account)
          .where(eq(account.userId, userId))
          .pipe(Effect.mapError(dbError));

      const findAccount = (userId: string, providerId: string) =>
        db
          .select(columns)
          .from(account)
          .where(and(eq(account.userId, userId), eq(account.providerId, providerId)))
          .limit(1)
          .pipe(
            Effect.map((rows) => Option.fromNullishOr(rows[0])),
            Effect.mapError(dbError),
          );

      const unlinkAccount = (userId: string, providerId: string) =>
        Effect.gen(function* () {
          const accounts = yield* listAccounts(userId);
          const target = accounts.filter((linked) => linked.providerId === providerId);
          if (target.length === 0) {
            return "not_linked" as const;
          }
          if (target.length === accounts.length) {
            return "last_account" as const;
          }
          yield* db
            .delete(account)
            .where(and(eq(account.userId, userId), eq(account.providerId, providerId)))
            .pipe(Effect.mapError(dbError));
          return "unlinked" as const;
        });

      const createCliToken = (input: {
        readonly userId: string;
        readonly label: string;
        readonly ttlDays?: number;
        readonly kind?: CliTokenKind;
        readonly installationId?: number | null;
      }) =>
        Effect.gen(function* () {
          const ttlDays = Math.min(365, Math.max(1, Math.round(input.ttlDays ?? 90)));
          const secret = randomBytes(32).toString("base64url");
          const rawToken = `${BRAND.tokenPrefix}${secret}`;
          const prefix = rawToken.slice(0, Math.min(rawToken.length, BRAND.tokenPrefix.length + 6));
          const expiresAt = new Date(Date.now() + ttlDays * DAY_MS);
          const [row] = yield* db
            .insert(cliTokens)
            .values({
              userId: input.userId,
              label: input.label.trim() || "CLI",
              prefix,
              kind: input.kind ?? "personal",
              installationId: input.installationId ?? null,
              tokenHash: hashCliToken(rawToken),
              expiresAt,
            })
            .returning({
              id: cliTokens.id,
              label: cliTokens.label,
              prefix: cliTokens.prefix,
              kind: cliTokens.kind,
              installationId: cliTokens.installationId,
              expiresAt: cliTokens.expiresAt,
              lastUsedAt: cliTokens.lastUsedAt,
              createdAt: cliTokens.createdAt,
            });
          if (row === undefined) {
            return yield* dbError(new Error("Failed to insert CLI token"));
          }
          return { ...row, token: rawToken } satisfies CreatedCliToken;
        }).pipe(Effect.mapError(dbError));

      const listCliTokens = (userId: string) =>
        db
          .select({
            id: cliTokens.id,
            label: cliTokens.label,
            prefix: cliTokens.prefix,
            kind: cliTokens.kind,
            installationId: cliTokens.installationId,
            expiresAt: cliTokens.expiresAt,
            lastUsedAt: cliTokens.lastUsedAt,
            createdAt: cliTokens.createdAt,
          })
          .from(cliTokens)
          .where(and(eq(cliTokens.userId, userId), isNull(cliTokens.revokedAt)))
          .orderBy(desc(cliTokens.createdAt))
          .pipe(Effect.mapError(dbError));

      const revokeCliToken = (userId: string, id: string) =>
        db
          .update(cliTokens)
          .set({ revokedAt: new Date() })
          .where(and(eq(cliTokens.userId, userId), eq(cliTokens.id, id)))
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      return Auth.of({
        handler,
        session,
        accessToken,
        listAccounts,
        findAccount,
        unlinkAccount,
        createCliToken,
        listCliTokens,
        revokeCliToken,
      });
    }),
  );
}
