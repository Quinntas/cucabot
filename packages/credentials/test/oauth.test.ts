import { describe, expect, test } from "bun:test";
import { Effect, Exit, Option } from "effect";
import {
  CHATGPT_PLAN_SCOPE,
  CHATGPT_REDIRECT_URI,
  CHATGPT_REFRESH_MARGIN_MS,
  type ChatGptTokens,
  chatGptAuthorizeUrl,
  chatGptNeedsRefresh,
  chatGptRelayLocation,
  checkIdToken,
  connectCallbackPath,
  connectCookieName,
  newChatGptSession,
  newOpenRouterSession,
  OPENROUTER_STATE_PARAM,
  openRouterAuthorizeUrl,
  pkceChallenge,
  readChatGptCallback,
  readOpenRouterCallback,
  toEpochMs,
} from "../src/oauth.ts";

const NOW = 1_800_000_000_000;

const OWNER = {
  installationId: 42,
  userId: "user-1",
  target: { label: "Plan", reviewModel: "gpt-6.2-sol", repoId: 7 },
};

const idToken = (claims: Record<string, unknown>) =>
  [
    Buffer.from(JSON.stringify({ alg: "RS256" })).toString("base64url"),
    Buffer.from(JSON.stringify(claims)).toString("base64url"),
    "signature",
  ].join(".");

describe("chatgpt oauth", () => {
  const session = newChatGptSession(OWNER, NOW);

  test("authorize URL carries the plan-usage registration parameters", () => {
    const url = new URL(chatGptAuthorizeUrl(session, "cucabot"));
    expect(url.origin + url.pathname).toBe("https://auth.openai.com/api/accounts/authorize");
    const params = url.searchParams;
    expect(params.get("client_id")).toBe("dynamic_agent_client");
    expect(params.get("agent_name_hint")).toBe("cucabot");
    expect(params.get("ext_agent_host_id")).toStartWith("urn:uuid:");
    expect(params.get("redirect_uri")).toBe(CHATGPT_REDIRECT_URI);
    expect(params.get("scope")?.split(" ")).toContain(CHATGPT_PLAN_SCOPE);
    expect(params.get("scope")?.split(" ")).toContain("offline_access");
    expect(params.get("resource")).toBe("https://api.openai.com/v1");
    expect(params.get("code_challenge")).toBe(pkceChallenge(session.verifier));
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("state")).toBe(session.state);
    expect(params.get("nonce")).toBe(session.nonce ?? null);
  });

  test("pkce challenge matches the RFC 7636 example", () => {
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  test("reads the pasted loopback redirect", async () => {
    const redirect = `${CHATGPT_REDIRECT_URI}?code=abc&state=${session.state}&client_id=oaiapp_123`;
    const callback = await Effect.runPromise(readChatGptCallback(session, redirect));
    expect(callback).toEqual({ code: "abc", clientId: "oaiapp_123" });
    const queryOnly = await Effect.runPromise(
      readChatGptCallback(session, `?code=abc&state=${session.state}&client_id=oaiapp_123`),
    );
    expect(queryOnly.clientId).toBe("oaiapp_123");
  });

  test("rejects mismatched state, denials and incomplete registrations", async () => {
    const run = (redirect: string) =>
      Effect.runPromiseExit(readChatGptCallback(session, redirect)).then(Exit.isFailure);
    expect(await run(`${CHATGPT_REDIRECT_URI}?code=abc&state=other&client_id=oaiapp_1`)).toBe(true);
    expect(await run(`${CHATGPT_REDIRECT_URI}?error=access_denied&state=${session.state}`)).toBe(
      true,
    );
    expect(await run(`${CHATGPT_REDIRECT_URI}?code=abc&state=${session.state}`)).toBe(true);
    expect(
      await run(
        `${CHATGPT_REDIRECT_URI}?code=abc&state=${session.state}&client_id=dynamic_agent_client`,
      ),
    ).toBe(true);
  });

  test("checks ID token issuer, audience, expiry and nonce", () => {
    const claims = {
      iss: "https://auth.openai.com",
      aud: "oaiapp_123",
      exp: NOW / 1000 + 3600,
      sub: "user-sub",
      nonce: "n1",
      email: "dev@example.com",
    };
    const expected = { clientId: "oaiapp_123", nonce: "n1", now: NOW };
    expect(Option.map(checkIdToken(idToken(claims), expected), (c) => c.email)).toEqual(
      Option.some("dev@example.com"),
    );
    expect(Option.isNone(checkIdToken(idToken({ ...claims, nonce: "n2" }), expected))).toBe(true);
    expect(Option.isNone(checkIdToken(idToken({ ...claims, aud: "other" }), expected))).toBe(true);
    expect(Option.isNone(checkIdToken(idToken({ ...claims, iss: "https://x" }), expected))).toBe(
      true,
    );
    expect(Option.isNone(checkIdToken(idToken({ ...claims, exp: NOW / 1000 - 1 }), expected))).toBe(
      true,
    );
    expect(Option.isNone(checkIdToken("not-a-jwt", expected))).toBe(true);
  });

  test("refreshes only when the token would not outlive a job", () => {
    const tokens: ChatGptTokens = {
      clientId: "oaiapp_123",
      hostId: "urn:uuid:1",
      accessToken: "a",
      refreshToken: "r",
      expiresAt: NOW + 3_600_000,
    };
    expect(chatGptNeedsRefresh(tokens, NOW)).toBe(false);
    const soon = { ...tokens, expiresAt: NOW + CHATGPT_REFRESH_MARGIN_MS - 1 };
    expect(chatGptNeedsRefresh(soon, NOW)).toBe(true);
    expect(chatGptNeedsRefresh({ ...soon, earliestRefreshAt: NOW + 1000 }, NOW)).toBe(false);
    expect(
      chatGptNeedsRefresh(
        { ...tokens, expiresAt: NOW + 30_000, earliestRefreshAt: NOW + 1000 },
        NOW,
      ),
    ).toBe(true);
  });

  test("normalizes earliest_refresh_at values", () => {
    expect(toEpochMs(1_800_000_000)).toBe(1_800_000_000_000);
    expect(toEpochMs(1_800_000_000_000)).toBe(1_800_000_000_000);
    expect(toEpochMs("2027-01-15T00:00:00Z")).toBe(Date.parse("2027-01-15T00:00:00Z"));
    expect(toEpochMs("nope")).toBeUndefined();
    expect(toEpochMs(undefined)).toBeUndefined();
  });
});

describe("openrouter oauth", () => {
  const session = newOpenRouterSession(
    OWNER,
    `https://app.example.com${connectCallbackPath("openrouter")}`,
    NOW,
  );

  test("callback URL points at the server callback and adds the session state", () => {
    const callback = new URL(session.redirectUri);
    expect(callback.pathname).toBe("/api/connect/callback/openrouter");
    expect(session.target.repoId).toBe(7);
    expect(callback.searchParams.get(OPENROUTER_STATE_PARAM)).toBe(session.state);
    const authorize = new URL(openRouterAuthorizeUrl(session));
    expect(authorize.origin + authorize.pathname).toBe("https://openrouter.ai/auth");
    expect(authorize.searchParams.get("callback_url")).toBe(session.redirectUri);
    expect(authorize.searchParams.get("code_challenge")).toBe(pkceChallenge(session.verifier));
  });

  test("reads the code only when the state matches", async () => {
    const back = new URL(session.redirectUri);
    back.searchParams.set("code", "or-code");
    expect(await Effect.runPromise(readOpenRouterCallback(session, back.toString()))).toBe(
      "or-code",
    );
    back.searchParams.set(OPENROUTER_STATE_PARAM, "forged");
    const exit = await Effect.runPromiseExit(readOpenRouterCallback(session, back.toString()));
    expect(Exit.isFailure(exit)).toBe(true);
  });
});

describe("connect helpers", () => {
  test("cookie names are per provider and cookie-safe", () => {
    expect(connectCookieName("chatgpt")).toBe("cucabot_connect_chatgpt");
    expect(connectCookieName("openrouter")).toBe("cucabot_connect_openrouter");
  });

  test("the loopback relay forwards only the ChatGPT callback, keeping its query", () => {
    expect(
      chatGptRelayLocation(
        "http://127.0.0.1:1455/auth/callback?code=c&state=s&client_id=x",
        "http://localhost:3000",
      ),
    ).toBe("http://localhost:3000/api/connect/callback/chatgpt?code=c&state=s&client_id=x");
    expect(chatGptRelayLocation("http://127.0.0.1:1455/other", "http://localhost:3000")).toBe(
      undefined,
    );
  });
});
