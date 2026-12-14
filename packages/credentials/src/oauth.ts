import { ConnectProviderId, ModelVariants } from "@cucabot/contract";
import { Effect, Option, Schema } from "effect";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { CredentialError } from "./errors.ts";

/**
 * OAuth helpers for providers connected from the Models page.
 *
 * ChatGPT follows OpenAI's "Sign in with ChatGPT" plan-usage flow for
 * open-source apps (https://developers.openai.com/siwc): a dynamic client
 * registration through `dynamic_agent_client`, PKCE, and a fixed `127.0.0.1`
 * loopback redirect. When the browser runs on the same machine as the server,
 * a loopback relay forwards that redirect to `/api/connect/callback/chatgpt`;
 * otherwise the user pastes the redirected URL back into the dashboard. The
 * PKCE verifier never leaves the server.
 *
 * OpenRouter uses its PKCE flow (https://openrouter.ai/docs/guides/overview/auth/oauth)
 * which returns a user-controlled API key. It redirects straight back to
 * `/api/connect/callback/openrouter`.
 *
 * In both cases the sealed session travels in an HttpOnly cookie, binding the
 * callback to the browser that started the flow.
 */

export const CHATGPT_ISSUER = "https://auth.openai.com";
export const CHATGPT_AUTHORIZE_URL = "https://auth.openai.com/api/accounts/authorize";
export const CHATGPT_TOKEN_URL = "https://auth.openai.com/api/accounts/oauth/token";
export const CHATGPT_REVOKE_URL = "https://auth.openai.com/api/accounts/oauth/revoke";
export const CHATGPT_RESOURCE = "https://api.openai.com/v1";
export const CHATGPT_LOOPBACK_HOST = "127.0.0.1";
export const CHATGPT_LOOPBACK_PORT = 1455;
export const CHATGPT_LOOPBACK_PATH = "/auth/callback";
export const CHATGPT_REDIRECT_URI = `http://${CHATGPT_LOOPBACK_HOST}:${CHATGPT_LOOPBACK_PORT}${CHATGPT_LOOPBACK_PATH}`;
export const CHATGPT_REGISTRATION_CLIENT_ID = "dynamic_agent_client";
/** Scope that lets requests draw on the user's ChatGPT plan allowance. */
export const CHATGPT_PLAN_SCOPE = "chatgpt.tokens.use.direct";
export const CHATGPT_SCOPES: ReadonlyArray<string> = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "resource.invoke",
  CHATGPT_PLAN_SCOPE,
];

export const OPENROUTER_AUTHORIZE_URL = "https://openrouter.ai/auth";
export const OPENROUTER_KEYS_URL = "https://openrouter.ai/api/v1/auth/keys";
/** Query parameter we add to the OpenRouter callback URL to bind it to a session. */
export const OPENROUTER_STATE_PARAM = "cucabot_state";

/** Server path the providers (or the ChatGPT loopback relay) send the browser back to. */
export const connectCallbackPath = (provider: ConnectProviderId): string =>
  `/api/connect/callback/${provider}`;

/** Cookie holding the sealed session of a started connect flow. */
export const connectCookieName = (provider: ConnectProviderId): string =>
  `cucabot_connect_${provider.replace(/[^a-z]/g, "")}`;

/** How long a started connect flow stays valid. */
export const CONNECT_SESSION_TTL_MS = 15 * 60_000;

/**
 * Refresh ChatGPT access tokens (1h lifetime) once less than this remains, so
 * the token handed to a job outlives the longest job time limit (30 minutes).
 */
export const CHATGPT_REFRESH_MARGIN_MS = 35 * 60_000;

/** Refresh errors that mean the user disconnected the app or the grant expired. */
const TERMINAL_REFRESH_ERRORS: ReadonlySet<string> = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
]);

export const randomToken = (): string => randomBytes(32).toString("base64url");

/** Pure: PKCE S256 code challenge for a verifier. */
export const pkceChallenge = (verifier: string): string =>
  createHash("sha256").update(verifier).digest("base64url");

/** The credential to create once a connect flow finishes. */
export const ConnectTarget = Schema.Struct({
  repoId: Schema.optionalKey(Schema.Number),
  label: Schema.String,
  reviewModel: Schema.String,
  fastModel: Schema.optionalKey(Schema.String),
  variants: Schema.optionalKey(ModelVariants),
  makeDefault: Schema.optionalKey(Schema.Boolean),
});
export type ConnectTarget = typeof ConnectTarget.Type;

/** Server-side state of a started connect flow, sealed with the Vault while in transit. */
export const ConnectSession = Schema.Struct({
  provider: ConnectProviderId,
  installationId: Schema.Number,
  userId: Schema.String,
  verifier: Schema.String,
  state: Schema.String,
  nonce: Schema.optionalKey(Schema.String),
  hostId: Schema.optionalKey(Schema.String),
  redirectUri: Schema.String,
  expiresAt: Schema.Number,
  target: ConnectTarget,
});
export type ConnectSession = typeof ConnectSession.Type;

/** Who started a connect flow, and the credential it should create. */
export interface ConnectOwner {
  readonly installationId: number;
  readonly userId: string;
  readonly target: ConnectTarget;
}

/** Rotating ChatGPT plan tokens stored (encrypted) in `model_credentials.ciphertext`. */
export const ChatGptTokens = Schema.Struct({
  clientId: Schema.String,
  hostId: Schema.String,
  accessToken: Schema.String,
  refreshToken: Schema.String,
  /** Epoch milliseconds. */
  expiresAt: Schema.Number,
  /** Epoch milliseconds; refreshing before this time is not attempted. */
  earliestRefreshAt: Schema.optionalKey(Schema.Number),
  subject: Schema.optionalKey(Schema.String),
  email: Schema.optionalKey(Schema.String),
});
export type ChatGptTokens = typeof ChatGptTokens.Type;

const decodeSession = Schema.decodeUnknownOption(ConnectSession);
const decodeTokens = Schema.decodeUnknownOption(ChatGptTokens);

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

export const parseConnectSession = (json: string): Option.Option<ConnectSession> =>
  decodeSession(parseJson(json));

export const parseChatGptTokens = (json: string): Option.Option<ChatGptTokens> =>
  decodeTokens(parseJson(json));

const query = (params: ReadonlyArray<readonly [string, string]>): string =>
  params.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&");

export const newChatGptSession = (owner: ConnectOwner, now: number): ConnectSession => ({
  provider: "chatgpt",
  installationId: owner.installationId,
  userId: owner.userId,
  target: owner.target,
  verifier: randomToken(),
  state: randomToken(),
  nonce: randomToken(),
  hostId: `urn:uuid:${randomUUID()}`,
  redirectUri: CHATGPT_REDIRECT_URI,
  expiresAt: now + CONNECT_SESSION_TTL_MS,
});

/** Pure: first-registration authorize URL for ChatGPT plan usage. */
export const chatGptAuthorizeUrl = (session: ConnectSession, agentName: string): string =>
  `${CHATGPT_AUTHORIZE_URL}?${query([
    ["client_id", CHATGPT_REGISTRATION_CLIENT_ID],
    ["agent_name_hint", agentName],
    ["ext_agent_host_id", session.hostId ?? ""],
    ["response_type", "code"],
    ["redirect_uri", session.redirectUri],
    ["scope", CHATGPT_SCOPES.join(" ")],
    ["resource", CHATGPT_RESOURCE],
    ["state", session.state],
    ["nonce", session.nonce ?? ""],
    ["code_challenge", pkceChallenge(session.verifier)],
    ["code_challenge_method", "S256"],
  ])}`;

/** Pure: adds the session state to the dashboard callback URL OpenRouter redirects to. */
export const openRouterCallbackUrl = (callbackUrl: string, state: string): string => {
  const url = new URL(callbackUrl);
  url.searchParams.set(OPENROUTER_STATE_PARAM, state);
  return url.toString();
};

export const newOpenRouterSession = (
  owner: ConnectOwner,
  callbackUrl: string,
  now: number,
): ConnectSession => {
  const state = randomToken();
  return {
    provider: "openrouter",
    installationId: owner.installationId,
    userId: owner.userId,
    target: owner.target,
    verifier: randomToken(),
    state,
    redirectUri: openRouterCallbackUrl(callbackUrl, state),
    expiresAt: now + CONNECT_SESSION_TTL_MS,
  };
};

/**
 * Pure: where the ChatGPT loopback relay forwards a request that hit
 * `127.0.0.1:1455`, or `undefined` for anything but the sign-in callback.
 */
export const chatGptRelayLocation = (requestUrl: string, publicUrl: string): string | undefined => {
  const url = new URL(requestUrl, CHATGPT_REDIRECT_URI);
  return url.pathname === CHATGPT_LOOPBACK_PATH
    ? `${publicUrl}${connectCallbackPath("chatgpt")}${url.search}`
    : undefined;
};

/** Pure: OpenRouter PKCE authorize URL. */
export const openRouterAuthorizeUrl = (session: ConnectSession): string =>
  `${OPENROUTER_AUTHORIZE_URL}?${query([
    ["callback_url", session.redirectUri],
    ["code_challenge", pkceChallenge(session.verifier)],
    ["code_challenge_method", "S256"],
  ])}`;

/** Pure: query parameters of a pasted redirect URL (a full URL or just `?code=…`). */
export const redirectParams = (redirectUrl: string): Option.Option<URLSearchParams> => {
  const trimmed = redirectUrl.trim();
  try {
    return Option.some(new URL(trimmed).searchParams);
  } catch {
    try {
      return Option.some(new URL(trimmed, CHATGPT_REDIRECT_URI).searchParams);
    } catch {
      return Option.none();
    }
  }
};

export interface ChatGptCallback {
  readonly code: string;
  readonly clientId: string;
}

const fail = (message: string) => Effect.fail(new CredentialError({ message }));

/** Pure: validates the ChatGPT loopback redirect against the started session. */
export const readChatGptCallback = (
  session: ConnectSession,
  redirectUrl: string,
): Effect.Effect<ChatGptCallback, CredentialError> => {
  const params = Option.getOrUndefined(redirectParams(redirectUrl));
  if (params === undefined) {
    return fail("Paste the full URL your browser was redirected to after signing in to ChatGPT");
  }
  if (params.get("state") !== session.state) {
    return fail("This ChatGPT sign-in does not match the one you started. Start again.");
  }
  const error = params.get("error");
  if (error !== null) {
    return fail(
      error === "access_denied"
        ? "ChatGPT access was denied"
        : `ChatGPT sign-in failed: ${params.get("error_description") ?? error}`,
    );
  }
  const code = params.get("code");
  const clientId = params.get("client_id");
  if (code === null || code === "") {
    return fail("The redirected URL has no authorization code");
  }
  if (clientId === null || clientId === "" || clientId === CHATGPT_REGISTRATION_CLIENT_ID) {
    return fail("ChatGPT did not finish registering the app. Start the sign-in again.");
  }
  return Effect.succeed({ code, clientId });
};

/** Pure: validates the OpenRouter redirect against the started session. */
export const readOpenRouterCallback = (
  session: ConnectSession,
  redirectUrl: string,
): Effect.Effect<string, CredentialError> => {
  const params = Option.getOrUndefined(redirectParams(redirectUrl));
  const code = params?.get("code");
  if (params === undefined || params.get(OPENROUTER_STATE_PARAM) !== session.state) {
    return Effect.fail(new CredentialError({ message: "OpenRouter sign-in does not match" }));
  }
  if (code === undefined || code === null || code === "") {
    return Effect.fail(new CredentialError({ message: "OpenRouter returned no code" }));
  }
  return Effect.succeed(code);
};

const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optionalKey(Schema.String),
  id_token: Schema.optionalKey(Schema.String),
  expires_in: Schema.optionalKey(Schema.Number),
  scope: Schema.optionalKey(Schema.String),
  earliest_refresh_at: Schema.optionalKey(Schema.Unknown),
});
type TokenResponse = typeof TokenResponse.Type;
const decodeTokenResponse = Schema.decodeUnknownOption(TokenResponse);

const IdTokenClaims = Schema.Struct({
  iss: Schema.String,
  aud: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  exp: Schema.Number,
  sub: Schema.String,
  nonce: Schema.optionalKey(Schema.String),
  email: Schema.optionalKey(Schema.String),
});
type IdTokenClaims = typeof IdTokenClaims.Type;
const decodeClaims = Schema.decodeUnknownOption(IdTokenClaims);

/** Pure: epoch milliseconds from a seconds/milliseconds number or an ISO string. */
export const toEpochMs = (value: unknown): number | undefined => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
};

/**
 * Pure: reads and checks the ID token claims (issuer, audience, expiry, nonce).
 * The token comes straight from OpenAI's token endpoint over TLS, which OIDC
 * Core §3.1.3.7 accepts in place of a signature check.
 */
export const checkIdToken = (
  idToken: string,
  expected: { readonly clientId: string; readonly nonce: string | undefined; readonly now: number },
): Option.Option<IdTokenClaims> => {
  const payload = idToken.split(".")[1];
  if (payload === undefined) {
    return Option.none();
  }
  const claims = decodeClaims(parseJson(Buffer.from(payload, "base64url").toString("utf8")));
  return Option.filter(claims, (value) => {
    const audiences = typeof value.aud === "string" ? [value.aud] : value.aud;
    return (
      value.iss === CHATGPT_ISSUER &&
      audiences.includes(expected.clientId) &&
      value.exp * 1000 > expected.now &&
      (expected.nonce === undefined || value.nonce === expected.nonce)
    );
  });
};

/** Pure: whether a stored ChatGPT access token should be refreshed before use. */
export const chatGptNeedsRefresh = (tokens: ChatGptTokens, now: number): boolean => {
  const remaining = tokens.expiresAt - now;
  if (remaining > CHATGPT_REFRESH_MARGIN_MS) {
    return false;
  }
  const tooEarly = tokens.earliestRefreshAt !== undefined && now < tokens.earliestRefreshAt;
  return !(tooEarly && remaining > 60_000);
};

const grantedScopes = (response: TokenResponse): ReadonlyArray<string> =>
  (response.scope ?? "").split(/\s+/).filter((scope) => scope !== "");

interface HttpResult {
  readonly status: number;
  readonly body: unknown;
}

const send = (url: string, init: RequestInit): Effect.Effect<HttpResult, CredentialError> =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(url, init);
      const text = await response.text();
      return { status: response.status, body: parseJson(text) ?? text };
    },
    catch: (cause) =>
      new CredentialError({
        message: `Could not reach ${new URL(url).host}: ${cause instanceof Error ? cause.message : String(cause)}`,
      }),
  });

const postForm = (url: string, fields: Readonly<Record<string, string>>) =>
  send(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(fields).toString(),
  });

const oauthErrorCode = (body: unknown): string | undefined => {
  if (typeof body === "object" && body !== null && "error" in body) {
    const error = body.error;
    if (typeof error === "string") {
      return error;
    }
    if (typeof error === "object" && error !== null && "code" in error) {
      return typeof error.code === "string" ? error.code : undefined;
    }
  }
  return undefined;
};

const toTokens = (
  response: TokenResponse,
  previous: Pick<ChatGptTokens, "clientId" | "hostId"> & Partial<ChatGptTokens>,
  now: number,
): Effect.Effect<ChatGptTokens, CredentialError> => {
  const refreshToken = response.refresh_token ?? previous.refreshToken;
  if (refreshToken === undefined) {
    return Effect.fail(
      new CredentialError({ message: "ChatGPT did not return a refresh token (offline access)" }),
    );
  }
  const earliestRefreshAt = toEpochMs(response.earliest_refresh_at);
  return Effect.succeed({
    clientId: previous.clientId,
    hostId: previous.hostId,
    accessToken: response.access_token,
    refreshToken,
    expiresAt: now + (response.expires_in ?? 3600) * 1000,
    ...(earliestRefreshAt === undefined ? {} : { earliestRefreshAt }),
    ...(previous.subject === undefined ? {} : { subject: previous.subject }),
    ...(previous.email === undefined ? {} : { email: previous.email }),
  });
};

/** Exchanges the authorization code and checks the grant covers plan usage. */
export const exchangeChatGptCode = (
  session: ConnectSession,
  callback: ChatGptCallback,
  now: number,
): Effect.Effect<ChatGptTokens, CredentialError> =>
  Effect.gen(function* () {
    const result = yield* postForm(CHATGPT_TOKEN_URL, {
      grant_type: "authorization_code",
      client_id: callback.clientId,
      code: callback.code,
      code_verifier: session.verifier,
      redirect_uri: session.redirectUri,
      resource: CHATGPT_RESOURCE,
    });
    const response = result.status === 200 ? decodeTokenResponse(result.body) : Option.none();
    if (Option.isNone(response)) {
      return yield* new CredentialError({
        message: `ChatGPT token exchange failed (${oauthErrorCode(result.body) ?? `HTTP ${result.status}`}). Start the sign-in again.`,
      });
    }
    if (!grantedScopes(response.value).includes(CHATGPT_PLAN_SCOPE)) {
      return yield* new CredentialError({
        message:
          "ChatGPT plan usage was not granted. It needs a Plus or Pro plan, and plan usage must be allowed on the consent screen.",
      });
    }
    const claims =
      response.value.id_token === undefined
        ? Option.none<IdTokenClaims>()
        : checkIdToken(response.value.id_token, {
            clientId: callback.clientId,
            nonce: session.nonce,
            now,
          });
    if (Option.isNone(claims)) {
      return yield* new CredentialError({ message: "ChatGPT returned an invalid ID token" });
    }
    return yield* toTokens(
      response.value,
      {
        clientId: callback.clientId,
        hostId: session.hostId ?? "",
        subject: claims.value.sub,
        ...(claims.value.email === undefined ? {} : { email: claims.value.email }),
      },
      now,
    );
  });

/** Rotates the refresh token. Callers must serialize refreshes per credential. */
export const refreshChatGptTokens = (
  tokens: ChatGptTokens,
  now: number,
): Effect.Effect<ChatGptTokens, CredentialError> =>
  Effect.gen(function* () {
    const result = yield* postForm(CHATGPT_TOKEN_URL, {
      grant_type: "refresh_token",
      client_id: tokens.clientId,
      refresh_token: tokens.refreshToken,
      resource: CHATGPT_RESOURCE,
    });
    const response = result.status === 200 ? decodeTokenResponse(result.body) : Option.none();
    if (Option.isNone(response)) {
      const code = oauthErrorCode(result.body);
      return yield* new CredentialError({
        message:
          code !== undefined && TERMINAL_REFRESH_ERRORS.has(code)
            ? "The ChatGPT connection was disconnected or expired. Reconnect ChatGPT on the Models page."
            : `Could not refresh the ChatGPT token (${code ?? `HTTP ${result.status}`})`,
      });
    }
    return yield* toTokens(response.value, tokens, now);
  });

/**
 * Revokes a ChatGPT refresh token so the app disappears from the user's ChatGPT
 * connected apps. Best effort: an already-invalid token also returns 200.
 */
export const revokeChatGptTokens = (tokens: ChatGptTokens): Effect.Effect<void, CredentialError> =>
  postForm(CHATGPT_REVOKE_URL, {
    token: tokens.refreshToken,
    token_type_hint: "refresh_token",
    client_id: tokens.clientId,
  }).pipe(
    Effect.flatMap((result) =>
      result.status === 200
        ? Effect.void
        : Effect.fail(
            new CredentialError({
              message: `Could not revoke the ChatGPT token (${oauthErrorCode(result.body) ?? `HTTP ${result.status}`})`,
            }),
          ),
    ),
  );

/** Exchanges an OpenRouter PKCE code for a user-controlled API key. */
export const exchangeOpenRouterCode = (
  session: ConnectSession,
  code: string,
): Effect.Effect<string, CredentialError> =>
  Effect.gen(function* () {
    const result = yield* send(OPENROUTER_KEYS_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        code,
        code_verifier: session.verifier,
        code_challenge_method: "S256",
      }),
    });
    const body = result.body;
    if (
      result.status === 200 &&
      typeof body === "object" &&
      body !== null &&
      "key" in body &&
      typeof body.key === "string"
    ) {
      return body.key;
    }
    return yield* new CredentialError({
      message: `OpenRouter key exchange failed (HTTP ${result.status}). Start again.`,
    });
  });
