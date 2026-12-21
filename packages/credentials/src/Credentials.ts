import { Auth, type AuthError, Vault, type VaultError } from "@cucabot/auth";
import { AppConfig } from "@cucabot/config";
import { BRAND, type CredentialPatch, ModelVariants } from "@cucabot/contract";
import { Db, dbError, type DbError, modelCredentials } from "@cucabot/db";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { Clock, Context, Duration, Effect, Layer, Option, Redacted, Schema } from "effect";
import { SqlError } from "effect/sql";
import { CredentialError } from "./errors.ts";
import {
  type ChatGptTokens,
  chatGptAuthorizeUrl,
  chatGptNeedsRefresh,
  type ConnectSession,
  type ConnectTarget,
  connectCallbackPath,
  exchangeChatGptCode,
  exchangeOpenRouterCode,
  newChatGptSession,
  newOpenRouterSession,
  openRouterAuthorizeUrl,
  parseChatGptTokens,
  parseConnectSession,
  readChatGptCallback,
  readOpenRouterCallback,
  refreshChatGptTokens,
  revokeChatGptTokens,
} from "./oauth.ts";
import {
  type AccountProviderId,
  type ApiKeyProviderId,
  type ConnectProviderId,
  oauthProviderFor,
  ProviderId,
  requiresApiKey,
  requiresBaseUrl,
} from "./providers.ts";

export { CredentialError };

export interface CredentialSummary {
  readonly id: string;
  readonly repoId: number | null;
  readonly provider: ProviderId;
  readonly kind: "api_key" | "account";
  readonly label: string;
  readonly baseUrl: string | null;
  readonly options: Readonly<Record<string, string>>;
  readonly reviewModel: string;
  readonly fastModel: string | null;
  readonly variants: ModelVariants;
  readonly isDefault: boolean;
  readonly createdAt: Date;
}

export interface ResolvedCredential {
  readonly id: string;
  readonly provider: ProviderId;
  readonly token: Option.Option<Redacted.Redacted>;
  readonly baseUrl: Option.Option<string>;
  readonly options: Readonly<Record<string, string>>;
  readonly reviewModel: string;
  readonly fastModel: string;
  readonly variants: ModelVariants;
}

interface Common {
  readonly installationId: number;
  readonly repoId?: number | null;
  readonly label: string;
  readonly reviewModel: string;
  readonly fastModel?: string;
  readonly variants?: ModelVariants;
  readonly makeDefault?: boolean;
}

export interface ApiKeyInput extends Common {
  readonly provider: ApiKeyProviderId;
  readonly apiKey?: Redacted.Redacted;
  readonly baseUrl?: string;
}

export interface AccountInput extends Common {
  readonly provider: AccountProviderId;
  readonly userId: string;
  readonly options?: Readonly<Record<string, string>>;
}

export interface ConnectStartInput {
  readonly provider: ConnectProviderId;
  readonly installationId: number;
  readonly userId: string;
  /** The credential to create once the provider sends the browser back. */
  readonly target: ConnectTarget;
}

export interface ConnectStart {
  readonly authorizeUrl: string;
  /** Opaque sealed session, set as a cookie and accepted back by `connect`. */
  readonly session: string;
  /** Session lifetime in seconds (for the cookie). */
  readonly maxAgeSeconds: number;
  /** Whether the provider redirect lands back on this server without a paste step. */
  readonly returnsToApp: boolean;
}

export interface ConnectInput {
  readonly provider: ConnectProviderId;
  readonly userId: string;
  readonly session: string;
  /** The URL (or just its query) the provider redirected the browser to. */
  readonly redirectUrl: string;
}

type CredentialFailure = DbError | VaultError | AuthError | CredentialError;

const FALLBACK_ID = "env";

/** True when `resolve` fell back to the operator's `CUCABOT_MODEL` instead of a stored credential. */
export const isHostedFallback = (credential: ResolvedCredential): boolean =>
  credential.id === FALLBACK_ID;

const decodeProvider = Schema.decodeUnknownOption(ProviderId);

const decodeVariants = Schema.decodeUnknownOption(ModelVariants);

/** Pure: reads stored variants, dropping a row whose JSON no longer matches the schema. */
const readVariants = (value: unknown): ModelVariants =>
  Option.getOrElse(decodeVariants(value), () => ({}));

const scopeFilter = (installationId: number, repoId: number | null) =>
  repoId === null
    ? and(eq(modelCredentials.installationId, installationId), isNull(modelCredentials.repoId))
    : and(eq(modelCredentials.installationId, installationId), eq(modelCredentials.repoId, repoId));

/** Splits `provider:model` (e.g. `openai:gpt-5`), falling back to a bare model name. */
export const parseModelSpec = (
  spec: string,
): { readonly provider: Option.Option<ProviderId>; readonly model: string } => {
  const index = spec.indexOf(":");
  if (index === -1) {
    return { provider: Option.none(), model: spec };
  }
  const provider = decodeProvider(spec.slice(0, index));
  return Option.isSome(provider)
    ? { provider, model: spec.slice(index + 1) }
    : { provider: Option.none(), model: spec };
};

const invalidSession = () =>
  new CredentialError({ message: "Invalid connect session. Start again." });

export class Credentials extends Context.Service<
  Credentials,
  {
    addApiKey(input: ApiKeyInput): Effect.Effect<string, CredentialFailure>;
    addAccount(input: AccountInput): Effect.Effect<string, CredentialFailure>;
    /** Starts a ChatGPT or OpenRouter OAuth connect flow. */
    beginConnect(input: ConnectStartInput): Effect.Effect<ConnectStart, CredentialFailure>;
    /** Reads a sealed connect session (for authorization before `connect`). */
    openConnect(
      provider: ConnectProviderId,
      sealed: string,
    ): Effect.Effect<ConnectSession, CredentialFailure>;
    /** Finishes a connect flow and stores the resulting credential. */
    connect(input: ConnectInput): Effect.Effect<string, CredentialFailure>;
    /**
     * Removes the credentials a connect flow created in one scope (ChatGPT
     * credentials, or OpenRouter keys issued through its sign-in), revoking
     * ChatGPT tokens. Returns how many were removed.
     */
    disconnect(
      installationId: number,
      provider: ConnectProviderId,
      repoId: number | null,
    ): Effect.Effect<number, DbError | VaultError>;
    list(
      installationId: number,
      repoId?: number,
    ): Effect.Effect<ReadonlyArray<CredentialSummary>, DbError>;
    remove(installationId: number, id: string): Effect.Effect<void, DbError | VaultError>;
    setDefault(installationId: number, id: string): Effect.Effect<void, DbError>;
    /** Changes a credential's label or models. A null or empty `fastModel` clears it. */
    update(
      installationId: number,
      id: string,
      patch: CredentialPatch,
    ): Effect.Effect<void, DbError>;
    /**
     * Resolves the credential to use: repo-scoped credentials first (when `repoId` is given),
     * then org-wide credentials, then the env fallback (when `allowFallback` is true).
     */
    resolve(
      installationId: number,
      provider?: ProviderId,
      repoId?: number,
      options?: { readonly allowFallback?: boolean },
    ): Effect.Effect<ResolvedCredential, CredentialFailure>;
  }
>()("@cucabot/credentials/Credentials") {
  static readonly layer = Layer.effect(
    Credentials,
    Effect.gen(function* () {
      const db = yield* Db;
      const vault = yield* Vault;
      const auth = yield* Auth;
      const config = yield* AppConfig;

      const clearDefault = (installationId: number, repoId: number | null) =>
        db
          .update(modelCredentials)
          .set({ isDefault: false })
          .where(scopeFilter(installationId, repoId));

      const hasAny = (installationId: number, repoId: number | null) =>
        db
          .select({ id: modelCredentials.id })
          .from(modelCredentials)
          .where(scopeFilter(installationId, repoId))
          .limit(1)
          .pipe(Effect.map((rows) => rows.length > 0));

      const insert = (
        values: Omit<typeof modelCredentials.$inferInsert, "isDefault">,
        makeDefault: boolean | undefined,
      ) =>
        Effect.gen(function* () {
          const scopeRepo = values.repoId ?? null;
          const isDefault =
            makeDefault === true || !(yield* hasAny(values.installationId, scopeRepo));
          if (isDefault) {
            yield* clearDefault(values.installationId, scopeRepo);
          }
          const [row] = yield* db
            .insert(modelCredentials)
            .values({ ...values, repoId: scopeRepo, isDefault })
            .returning({ id: modelCredentials.id });
          return row?.id ?? "";
        }).pipe(Effect.mapError(dbError));

      const addApiKey = Effect.fn("Credentials.addApiKey")(function* (input: ApiKeyInput) {
        if (requiresApiKey(input.provider) && input.apiKey === undefined) {
          return yield* new CredentialError({ message: `${input.provider} requires an API key` });
        }
        if (requiresBaseUrl(input.provider) && input.baseUrl === undefined) {
          return yield* new CredentialError({ message: `${input.provider} requires a base URL` });
        }
        const ciphertext = input.apiKey === undefined ? null : yield* vault.encrypt(input.apiKey);
        return yield* insert(
          {
            installationId: input.installationId,
            repoId: input.repoId ?? null,
            provider: input.provider,
            kind: "api_key",
            label: input.label,
            ciphertext,
            baseUrl: input.baseUrl ?? null,
            reviewModel: input.reviewModel,
            fastModel: input.fastModel ?? null,
            variants: input.variants ?? {},
          },
          input.makeDefault,
        );
      });

      const addAccount = Effect.fn("Credentials.addAccount")(function* (input: AccountInput) {
        const oauthProvider = oauthProviderFor(input.provider);
        const linked = yield* auth.findAccount(input.userId, oauthProvider);
        if (Option.isNone(linked)) {
          return yield* new CredentialError({
            message: `Sign in with ${oauthProvider} before adding a ${input.provider} credential`,
          });
        }
        if (
          input.provider === "vertex" &&
          (input.options?.["project"] === undefined || input.options["project"] === "")
        ) {
          return yield* new CredentialError({ message: "Vertex AI requires a `project` option" });
        }
        return yield* insert(
          {
            installationId: input.installationId,
            repoId: input.repoId ?? null,
            provider: input.provider,
            kind: "account",
            label: input.label,
            userId: input.userId,
            accountId: linked.value.id,
            options: input.options ?? {},
            reviewModel: input.reviewModel,
            fastModel: input.fastModel ?? null,
            variants: input.variants ?? {},
          },
          input.makeDefault,
        );
      });

      const callbackUrl = (provider: ConnectProviderId) =>
        `${config.publicUrl}${connectCallbackPath(provider)}`;

      const sealSession = (session: ConnectSession) =>
        vault.encrypt(Redacted.make(JSON.stringify(session)));

      const openConnect = (provider: ConnectProviderId, sealed: string) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const plaintext = yield* vault
            .decrypt(sealed)
            .pipe(Effect.mapError(() => invalidSession()));
          const session = parseConnectSession(Redacted.value(plaintext));
          if (Option.isNone(session) || session.value.provider !== provider) {
            return yield* invalidSession();
          }
          if (session.value.expiresAt < now) {
            return yield* new CredentialError({ message: "The sign-in expired. Start again." });
          }
          return session.value;
        });

      const beginConnect = Effect.fn("Credentials.beginConnect")(function* (
        input: ConnectStartInput,
      ) {
        const now = yield* Clock.currentTimeMillis;
        const owner = {
          installationId: input.installationId,
          userId: input.userId,
          target: input.target,
        };
        const session =
          input.provider === "chatgpt"
            ? newChatGptSession(owner, now)
            : newOpenRouterSession(owner, callbackUrl("openrouter"), now);
        return {
          authorizeUrl:
            input.provider === "chatgpt"
              ? chatGptAuthorizeUrl(session, BRAND.displayName)
              : openRouterAuthorizeUrl(session),
          session: yield* sealSession(session),
          maxAgeSeconds: Math.floor((session.expiresAt - now) / 1000),
          returnsToApp: input.provider === "openrouter" || config.chatgptCallbackRelay === true,
        } satisfies ConnectStart;
      });

      const connect = Effect.fn("Credentials.connect")(function* (input: ConnectInput) {
        const session = yield* openConnect(input.provider, input.session);
        if (session.userId !== input.userId) {
          return yield* invalidSession();
        }
        const common = {
          installationId: session.installationId,
          repoId: session.target.repoId ?? null,
          label: session.target.label,
          userId: input.userId,
          reviewModel: session.target.reviewModel,
          fastModel: session.target.fastModel ?? null,
          variants: session.target.variants ?? {},
        };
        return input.provider === "openrouter"
          ? yield* Effect.gen(function* () {
              const code = yield* readOpenRouterCallback(session, input.redirectUrl);
              const key = yield* exchangeOpenRouterCode(session, code);
              return yield* insert(
                {
                  ...common,
                  provider: "openrouter",
                  kind: "api_key",
                  ciphertext: yield* vault.encrypt(Redacted.make(key)),
                  options: { connectedVia: "oauth" },
                },
                session.target.makeDefault,
              );
            })
          : yield* Effect.gen(function* () {
              const callback = yield* readChatGptCallback(session, input.redirectUrl);
              const now = yield* Clock.currentTimeMillis;
              const tokens = yield* exchangeChatGptCode(session, callback, now);
              return yield* insert(
                {
                  ...common,
                  provider: "chatgpt",
                  kind: "account",
                  ciphertext: yield* vault.encrypt(Redacted.make(JSON.stringify(tokens))),
                  options: tokens.email === undefined ? {} : { account: tokens.email },
                },
                session.target.makeDefault,
              );
            });
      });

      const readTokens = (ciphertext: string | null, label: string) =>
        Effect.gen(function* () {
          const plaintext = ciphertext === null ? undefined : yield* vault.decrypt(ciphertext);
          const tokens =
            plaintext === undefined
              ? Option.none<ChatGptTokens>()
              : parseChatGptTokens(Redacted.value(plaintext));
          if (Option.isNone(tokens)) {
            return yield* new CredentialError({
              message: `Credential ${label} has no ChatGPT tokens. Reconnect ChatGPT.`,
            });
          }
          return tokens.value;
        });

      /**
       * Returns a ChatGPT access token valid for at least the longest job,
       * refreshing under a per-credential advisory lock: refresh tokens rotate,
       * so two workers must never spend the same one.
       */
      const chatGptAccessToken = (row: typeof modelCredentials.$inferSelect) =>
        Effect.gen(function* () {
          const cached = yield* readTokens(row.ciphertext, row.label);
          if (!chatGptNeedsRefresh(cached, yield* Clock.currentTimeMillis)) {
            return Redacted.make(cached.accessToken);
          }
          const refreshed = yield* db
            .transaction(() =>
              Effect.gen(function* () {
                yield* db
                  .execute(
                    sql`select pg_advisory_xact_lock(hashtextextended(${`cucabot-chatgpt:${row.id}`}, 0))`,
                  )
                  .pipe(Effect.mapError(dbError));
                const [latest] = yield* db
                  .select({ ciphertext: modelCredentials.ciphertext })
                  .from(modelCredentials)
                  .where(eq(modelCredentials.id, row.id))
                  .limit(1)
                  .pipe(Effect.mapError(dbError));
                const current = yield* readTokens(latest?.ciphertext ?? null, row.label);
                const now = yield* Clock.currentTimeMillis;
                if (!chatGptNeedsRefresh(current, now)) {
                  return current;
                }
                const next = yield* refreshChatGptTokens(current, now);
                const ciphertext = yield* vault.encrypt(Redacted.make(JSON.stringify(next)));
                yield* db
                  .update(modelCredentials)
                  .set({ ciphertext })
                  .where(eq(modelCredentials.id, row.id))
                  .pipe(Effect.mapError(dbError));
                return next;
              }),
            )
            .pipe(
              Effect.mapError((error) =>
                error instanceof SqlError.SqlError ? dbError(error) : error,
              ),
            );
          return Redacted.make(refreshed.accessToken);
        });

      const list = (installationId: number, repoId?: number) =>
        db
          .select()
          .from(modelCredentials)
          .where(
            repoId === undefined
              ? and(
                  eq(modelCredentials.installationId, installationId),
                  isNull(modelCredentials.repoId),
                )
              : and(
                  eq(modelCredentials.installationId, installationId),
                  or(eq(modelCredentials.repoId, repoId), isNull(modelCredentials.repoId)),
                ),
          )
          .pipe(
            Effect.map((rows) =>
              rows.flatMap((row): ReadonlyArray<CredentialSummary> => {
                const provider = decodeProvider(row.provider);
                return Option.isNone(provider)
                  ? []
                  : [
                      {
                        id: row.id,
                        repoId: row.repoId,
                        provider: provider.value,
                        kind: row.kind,
                        label: row.label,
                        baseUrl: row.baseUrl,
                        options: row.options,
                        reviewModel: row.reviewModel,
                        fastModel: row.fastModel,
                        variants: readVariants(row.variants),
                        isDefault: row.isDefault,
                        createdAt: row.createdAt,
                      },
                    ];
              }),
            ),
            Effect.mapError(dbError),
          );

      /** Best effort: a failed revocation never blocks removing the credential. */
      const revokeIfChatGpt = (row: typeof modelCredentials.$inferSelect) =>
        row.provider !== "chatgpt" || row.ciphertext === null
          ? Effect.void
          : vault.decrypt(row.ciphertext).pipe(
              Effect.map((plaintext) => parseChatGptTokens(Redacted.value(plaintext))),
              Effect.flatMap((tokens) =>
                Option.isNone(tokens)
                  ? Effect.void
                  : revokeChatGptTokens(tokens.value).pipe(
                      Effect.timeoutOrElse({
                        duration: Duration.seconds(10),
                        orElse: () =>
                          Effect.fail(new CredentialError({ message: "Revocation timed out" })),
                      }),
                    ),
              ),
              Effect.catch((error) =>
                Effect.logWarning(`ChatGPT token revocation failed for ${row.id}`, error.message),
              ),
            );

      const deleteRows = (rows: ReadonlyArray<typeof modelCredentials.$inferSelect>) =>
        Effect.forEach(
          rows,
          (row) =>
            revokeIfChatGpt(row).pipe(
              Effect.andThen(
                db
                  .delete(modelCredentials)
                  .where(eq(modelCredentials.id, row.id))
                  .pipe(Effect.mapError(dbError)),
              ),
            ),
          { discard: true },
        ).pipe(Effect.as(rows.length));

      const remove = (installationId: number, id: string) =>
        db
          .select()
          .from(modelCredentials)
          .where(
            and(eq(modelCredentials.installationId, installationId), eq(modelCredentials.id, id)),
          )
          .pipe(Effect.mapError(dbError), Effect.flatMap(deleteRows), Effect.asVoid);

      const disconnect = (
        installationId: number,
        provider: ConnectProviderId,
        repoId: number | null,
      ) =>
        db
          .select()
          .from(modelCredentials)
          .where(and(scopeFilter(installationId, repoId), eq(modelCredentials.provider, provider)))
          .pipe(
            Effect.mapError(dbError),
            Effect.map((rows) =>
              provider === "openrouter"
                ? rows.filter((row) => row.options["connectedVia"] === "oauth")
                : rows,
            ),
            Effect.flatMap(deleteRows),
          );

      const setDefault = (installationId: number, id: string) =>
        Effect.gen(function* () {
          const [target] = yield* db
            .select({ repoId: modelCredentials.repoId })
            .from(modelCredentials)
            .where(
              and(eq(modelCredentials.installationId, installationId), eq(modelCredentials.id, id)),
            )
            .limit(1);
          if (target === undefined) {
            return;
          }
          yield* clearDefault(installationId, target.repoId);
          yield* db
            .update(modelCredentials)
            .set({ isDefault: true })
            .where(
              and(eq(modelCredentials.installationId, installationId), eq(modelCredentials.id, id)),
            );
        }).pipe(Effect.asVoid, Effect.mapError(dbError));

      const update = (installationId: number, id: string, patch: CredentialPatch) => {
        const fastModel = patch.fastModel === undefined ? undefined : patch.fastModel || null;
        const changes = {
          ...(patch.label === undefined ? {} : { label: patch.label }),
          ...(patch.reviewModel === undefined ? {} : { reviewModel: patch.reviewModel }),
          ...(fastModel === undefined ? {} : { fastModel }),
          ...(patch.variants === undefined ? {} : { variants: patch.variants }),
        };
        return Object.keys(changes).length === 0
          ? Effect.void
          : db
              .update(modelCredentials)
              .set(changes)
              .where(
                and(
                  eq(modelCredentials.installationId, installationId),
                  eq(modelCredentials.id, id),
                ),
              )
              .pipe(Effect.asVoid, Effect.mapError(dbError));
      };

      const fallback = (): Effect.Effect<ResolvedCredential, CredentialError> =>
        Option.match(config.fallbackModel, {
          onNone: () =>
            Effect.fail(
              new CredentialError({
                message: "No model credential configured. Add one in Models or set CUCABOT_MODEL.",
              }),
            ),
          onSome: (settings) => {
            const review = parseModelSpec(settings.spec);
            const fast = Option.map(settings.fastSpec, (spec) => parseModelSpec(spec).model);
            return Option.match(review.provider, {
              onNone: () =>
                Effect.fail(
                  new CredentialError({ message: "CUCABOT_MODEL must look like provider:model" }),
                ),
              onSome: (provider) =>
                Effect.succeed({
                  id: FALLBACK_ID,
                  provider,
                  token: settings.apiKey,
                  baseUrl: settings.baseUrl,
                  options: {},
                  reviewModel: review.model,
                  fastModel: Option.getOrElse(fast, () => review.model),
                  variants: {},
                }),
            });
          },
        });

      const toResolved = (row: typeof modelCredentials.$inferSelect, provider: ProviderId) =>
        Effect.gen(function* () {
          const token =
            provider === "chatgpt"
              ? Option.some(yield* chatGptAccessToken(row))
              : row.kind === "account"
                ? row.userId === null || row.accountId === null
                  ? yield* new CredentialError({
                      message: `Credential ${row.label} lost its account link`,
                    })
                  : Option.some(
                      yield* auth.accessToken({ userId: row.userId, accountId: row.accountId }),
                    )
                : row.ciphertext === null
                  ? Option.none<Redacted.Redacted>()
                  : Option.some(yield* vault.decrypt(row.ciphertext));
          return {
            id: row.id,
            provider,
            token,
            baseUrl: Option.fromNullishOr(row.baseUrl),
            options: row.options,
            reviewModel: row.reviewModel,
            fastModel: row.fastModel ?? row.reviewModel,
            variants: readVariants(row.variants),
          } satisfies ResolvedCredential;
        });

      const resolve = Effect.fn("Credentials.resolve")(function* (
        installationId: number,
        provider?: ProviderId,
        repoId?: number,
        options?: { readonly allowFallback?: boolean },
      ) {
        const rows = yield* db
          .select()
          .from(modelCredentials)
          .where(
            repoId === undefined
              ? and(
                  eq(modelCredentials.installationId, installationId),
                  isNull(modelCredentials.repoId),
                )
              : and(
                  eq(modelCredentials.installationId, installationId),
                  or(eq(modelCredentials.repoId, repoId), isNull(modelCredentials.repoId)),
                ),
          )
          .pipe(Effect.mapError(dbError));
        const candidates = rows
          .filter((row) => provider === undefined || row.provider === provider)
          .toSorted((left, right) => {
            const leftRepoSpecific = Number(repoId !== undefined && left.repoId === repoId);
            const rightRepoSpecific = Number(repoId !== undefined && right.repoId === repoId);
            if (rightRepoSpecific !== leftRepoSpecific) {
              return rightRepoSpecific - leftRepoSpecific;
            }
            return Number(right.isDefault) - Number(left.isDefault);
          });
        const [chosen] = candidates;
        const chosenProvider =
          chosen === undefined ? Option.none() : decodeProvider(chosen.provider);
        if (chosen === undefined || Option.isNone(chosenProvider)) {
          if (options?.allowFallback === false) {
            return yield* new CredentialError({
              message:
                "No BYOK model credential configured. Add a model credential in Models or upgrade to Plus to use the hosted fallback model.",
            });
          }
          return yield* fallback();
        }
        return yield* toResolved(chosen, chosenProvider.value);
      });

      return Credentials.of({
        addApiKey,
        addAccount,
        beginConnect,
        openConnect,
        connect,
        disconnect,
        list,
        remove,
        setDefault,
        update,
        resolve,
      });
    }),
  );
}
