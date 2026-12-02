import { Auth, type AuthError, Vault, type VaultError } from "@cucabot/auth";
import { AppConfig } from "@cucabot/config";
import { Db, dbError, type DbError, modelCredentials } from "@cucabot/db";
import { and, eq, isNull, or } from "drizzle-orm";
import { Context, Effect, Layer, Option, type Redacted, Schema } from "effect";
import {
  type AccountProviderId,
  type ApiKeyProviderId,
  oauthProviderFor,
  ProviderId,
  requiresApiKey,
  requiresBaseUrl,
} from "./providers.ts";

export class CredentialError extends Schema.TaggedError<CredentialError>()("CredentialError", {
  message: Schema.String,
}) {}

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
}

interface Common {
  readonly installationId: number;
  readonly repoId?: number | null;
  readonly label: string;
  readonly reviewModel: string;
  readonly fastModel?: string;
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

type CredentialFailure = DbError | VaultError | AuthError | CredentialError;

const FALLBACK_ID = "env";

const decodeProvider = Schema.decodeUnknownOption(ProviderId);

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

export class Credentials extends Context.Service<
  Credentials,
  {
    addApiKey(input: ApiKeyInput): Effect.Effect<string, CredentialFailure>;
    addAccount(input: AccountInput): Effect.Effect<string, CredentialFailure>;
    list(
      installationId: number,
      repoId?: number,
    ): Effect.Effect<ReadonlyArray<CredentialSummary>, DbError>;
    remove(installationId: number, id: string): Effect.Effect<void, DbError>;
    setDefault(installationId: number, id: string): Effect.Effect<void, DbError>;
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
          },
          input.makeDefault,
        );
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
                        isDefault: row.isDefault,
                        createdAt: row.createdAt,
                      },
                    ];
              }),
            ),
            Effect.mapError(dbError),
          );

      const remove = (installationId: number, id: string) =>
        db
          .delete(modelCredentials)
          .where(
            and(eq(modelCredentials.installationId, installationId), eq(modelCredentials.id, id)),
          )
          .pipe(Effect.asVoid, Effect.mapError(dbError));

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
                }),
            });
          },
        });

      const toResolved = (row: typeof modelCredentials.$inferSelect, provider: ProviderId) =>
        Effect.gen(function* () {
          const token =
            row.kind === "account"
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

      return Credentials.of({ addApiKey, addAccount, list, remove, setDefault, resolve });
    }),
  );
}
