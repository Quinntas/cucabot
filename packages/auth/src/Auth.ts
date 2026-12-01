import { AppConfig } from "@cucabot/config";
import { account, Db, dbError, type DbError } from "@cucabot/db";
import { and, eq } from "drizzle-orm";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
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

const toAuthError = (cause: unknown) =>
  new AuthError({ message: cause instanceof Error ? cause.message : "Authentication failed" });

export class Auth extends Context.Service<
  Auth,
  {
    /** Handles Better Auth routes (`/api/auth/*`). */
    handler(request: Request): Effect.Effect<Response, AuthError>;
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

      const session = (headers: Headers) =>
        Effect.tryPromise({ try: () => auth.api.getSession({ headers }), catch: toAuthError }).pipe(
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

      return Auth.of({ handler, session, accessToken, listAccounts, findAccount });
    }),
  );
}
