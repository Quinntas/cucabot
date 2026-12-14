import {
  AccountCredentialInput,
  ApiKeyCredentialInput,
  ConnectCompleteInput,
  ConnectDisconnectInput,
  ConnectProviderId,
  ConnectStartInput,
  CredentialPatch,
  ProviderId,
} from "@cucabot/contract";
import { InvalidInputError } from "@cucabot/core";
import { connectCookieName } from "@cucabot/credentials";
import { Duration, Effect, Layer, Option, Redacted } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { publicMessage, respond, respondWith } from "../respond.ts";
import {
  InstallationParams,
  CredentialParams,
  ConnectCallbackParams,
  LinkedAccountParams,
  CONNECT_COOKIE_PATH,
  clearConnectCookie,
  connectErrorPage,
  htmlPage,
  modelsReturnUrl,
  RepoScopeQuery,
  body,
  makeApiContext,
} from "./shared.ts";

/** Model credentials, account connect flows, and providers. */
export const CredentialRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const { router, appConfig, auth, tenancy, credentials, user, authorize, audit } =
      yield* makeApiContext;

    yield* router.add(
      "GET",
      "/api/installations/:id/credentials",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams);
          const query = yield* HttpServerRequest.schemaSearchParams(RepoScopeQuery);
          return yield* credentials.list(params.id, query.repoId);
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/credentials/api-key",
      respond(
        Effect.gen(function* () {
          const { params, session } = yield* authorize(InstallationParams, "admin");
          const input = yield* body(ApiKeyCredentialInput);
          const id = yield* credentials.addApiKey({
            installationId: params.id,
            provider: input.provider,
            label: input.label,
            reviewModel: input.reviewModel,
            ...(input.repoId === undefined ? {} : { repoId: input.repoId }),
            ...(input.apiKey === undefined ? {} : { apiKey: Redacted.make(input.apiKey) }),
            ...(input.baseUrl === undefined ? {} : { baseUrl: input.baseUrl }),
            ...(input.fastModel === undefined ? {} : { fastModel: input.fastModel }),
            ...(input.variants === undefined ? {} : { variants: input.variants }),
            ...(input.makeDefault === undefined ? {} : { makeDefault: input.makeDefault }),
          });
          yield* audit(session, {
            installationId: params.id,
            repoId: input.repoId,
            action: "credential.create",
            target: input.label,
            details: { provider: input.provider, kind: "api_key" },
          });
          return { id };
        }),
        201,
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/credentials/account",
      respond(
        Effect.gen(function* () {
          const { params, session } = yield* authorize(InstallationParams, "admin");
          const input = yield* body(AccountCredentialInput);
          const id = yield* credentials.addAccount({
            installationId: params.id,
            provider: input.provider,
            userId: session.userId,
            label: input.label,
            reviewModel: input.reviewModel,
            ...(input.repoId === undefined ? {} : { repoId: input.repoId }),
            ...(input.options === undefined ? {} : { options: input.options }),
            ...(input.fastModel === undefined ? {} : { fastModel: input.fastModel }),
            ...(input.variants === undefined ? {} : { variants: input.variants }),
            ...(input.makeDefault === undefined ? {} : { makeDefault: input.makeDefault }),
          });
          yield* audit(session, {
            installationId: params.id,
            repoId: input.repoId,
            action: "credential.create",
            target: input.label,
            details: { provider: input.provider, kind: "account" },
          });
          return { id };
        }),
        201,
      ),
    );

    const connectCookie = (provider: ConnectProviderId, value: string, maxAgeSeconds: number) =>
      HttpServerResponse.setCookieUnsafe(connectCookieName(provider), value, {
        httpOnly: true,
        secure: appConfig.publicUrl.startsWith("https://"),
        sameSite: "lax",
        path: CONNECT_COOKIE_PATH,
        maxAge: Duration.seconds(maxAgeSeconds),
      });

    yield* router.add(
      "POST",
      "/api/installations/:id/credentials/connect/start",
      respondWith(
        Effect.gen(function* () {
          const { params, session } = yield* authorize(InstallationParams, "admin");
          const input = yield* body(ConnectStartInput);
          const started = yield* credentials.beginConnect({
            provider: input.provider,
            installationId: params.id,
            userId: session.userId,
            target: {
              label: input.label,
              reviewModel: input.reviewModel,
              ...(input.repoId === undefined || input.repoId === null
                ? {}
                : { repoId: input.repoId }),
              ...(input.fastModel === undefined || input.fastModel === ""
                ? {}
                : { fastModel: input.fastModel }),
              ...(input.variants === undefined ? {} : { variants: input.variants }),
              ...(input.makeDefault === undefined ? {} : { makeDefault: input.makeDefault }),
            },
          });
          return HttpServerResponse.jsonUnsafe({
            authorizeUrl: started.authorizeUrl,
            session: started.session,
            returnsToApp: started.returnsToApp,
          }).pipe(connectCookie(input.provider, started.session, started.maxAgeSeconds));
        }),
      ),
    );

    /** Paste fallback: ChatGPT without the loopback relay. */
    yield* router.add(
      "POST",
      "/api/installations/:id/credentials/connect/complete",
      respondWith(
        Effect.gen(function* () {
          const { params, session } = yield* authorize(InstallationParams, "admin");
          const input = yield* body(ConnectCompleteInput);
          const pending = yield* credentials.openConnect(input.provider, input.session);
          if (pending.installationId !== params.id) {
            return yield* new InvalidInputError({
              message: "Invalid connect session. Start again.",
            });
          }
          const id = yield* credentials.connect({
            provider: input.provider,
            userId: session.userId,
            session: input.session,
            redirectUrl: input.redirectUrl,
          });
          return HttpServerResponse.jsonUnsafe({ id }, { status: 201 }).pipe(
            clearConnectCookie(input.provider),
          );
        }),
      ),
    );

    /**
     * Where OpenRouter (and the ChatGPT loopback relay) send the browser back.
     * Stores the credential and redirects to the Models page with the outcome.
     */
    yield* router.add(
      "GET",
      "/api/connect/callback/:provider",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const homeUrl = `${appConfig.publicUrl}/app`;
        const errorPage = (message: string) => htmlPage(connectErrorPage(message, homeUrl), 400);
        const params = yield* HttpRouter.schemaPathParams(ConnectCallbackParams).pipe(
          Effect.option,
        );
        if (Option.isNone(params)) {
          return errorPage("Unknown provider.");
        }
        const provider = params.value.provider;
        const sealed = request.cookies[connectCookieName(provider)];
        if (sealed === undefined || sealed === "") {
          return errorPage(
            "This sign-in can't be matched to one you started in this browser. It may have expired. Start again from the Models page.",
          ).pipe(clearConnectCookie(provider));
        }
        const pending = yield* credentials.openConnect(provider, sealed).pipe(Effect.option);
        if (Option.isNone(pending)) {
          return errorPage("This sign-in expired. Start again from the Models page.").pipe(
            clearConnectCookie(provider),
          );
        }
        const { installationId } = pending.value;
        const repoId = pending.value.target.repoId ?? null;
        const outcome = yield* Effect.gen(function* () {
          const session = yield* user;
          yield* tenancy.requireMember(session.userId, installationId, "admin");
          yield* credentials.connect({
            provider,
            userId: session.userId,
            session: sealed,
            redirectUrl: request.url,
          });
          return { connected: provider } as const;
        }).pipe(
          Effect.catch((error) => {
            const message = publicMessage(error);
            return message === undefined
              ? Effect.logError("Connect callback failed", error).pipe(
                  Effect.as({ connect_error: "Could not finish connecting. Try again." }),
                )
              : Effect.succeed({ connect_error: message });
          }),
        );
        return HttpServerResponse.redirect(
          modelsReturnUrl(appConfig.publicUrl, installationId, repoId, outcome),
          { status: 302 },
        ).pipe(clearConnectCookie(provider));
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("Connect callback defect", cause).pipe(
            Effect.as(
              htmlPage(
                connectErrorPage(
                  "Something went wrong. Start again from the Models page.",
                  `${appConfig.publicUrl}/app`,
                ),
                500,
              ),
            ),
          ),
        ),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/credentials/disconnect",
      respond(
        Effect.gen(function* () {
          const { params, session } = yield* authorize(InstallationParams, "admin");
          const input = yield* body(ConnectDisconnectInput);
          const removed = yield* credentials.disconnect(
            params.id,
            input.provider,
            input.repoId ?? null,
          );
          yield* audit(session, {
            installationId: params.id,
            repoId: input.repoId,
            action: "credential.disconnect",
            target: input.provider,
          });
          return { removed };
        }),
      ),
    );

    yield* router.add(
      "DELETE",
      "/api/me/accounts/:provider",
      respond(
        Effect.gen(function* () {
          const session = yield* user;
          const { provider } = yield* HttpRouter.schemaPathParams(LinkedAccountParams);
          const result = yield* auth.unlinkAccount(session.userId, provider);
          if (result === "not_linked") {
            return yield* new InvalidInputError({ message: "That account isn't connected" });
          }
          if (result === "last_account") {
            return yield* new InvalidInputError({
              message:
                "This is your only sign-in account. Connect another one before disconnecting it.",
            });
          }
          return { disconnected: true };
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/credentials/:credentialId/default",
      respond(
        Effect.gen(function* () {
          const { params, session } = yield* authorize(CredentialParams, "admin");
          yield* credentials.setDefault(params.id, params.credentialId);
          yield* audit(session, {
            installationId: params.id,
            action: "credential.default",
            target: params.credentialId,
          });
          return { default: true };
        }),
      ),
    );

    yield* router.add(
      "PATCH",
      "/api/installations/:id/credentials/:credentialId",
      respond(
        Effect.gen(function* () {
          const { params, session } = yield* authorize(CredentialParams, "admin");
          const patch = yield* body(CredentialPatch);
          yield* credentials.update(params.id, params.credentialId, patch);
          yield* audit(session, {
            installationId: params.id,
            action: "credential.update",
            target: params.credentialId,
            details: { changed: Object.keys(patch).toSorted() },
          });
          return { updated: true };
        }),
      ),
    );

    yield* router.add(
      "DELETE",
      "/api/installations/:id/credentials/:credentialId",
      respond(
        Effect.gen(function* () {
          const { params, session } = yield* authorize(CredentialParams, "admin");
          yield* credentials.remove(params.id, params.credentialId);
          yield* audit(session, {
            installationId: params.id,
            action: "credential.delete",
            target: params.credentialId,
          });
          return { deleted: true };
        }),
      ),
    );

    yield* router.add(
      "GET",
      "/api/providers",
      respond(Effect.succeed({ providers: ProviderId.literals })),
    );
  }),
);
