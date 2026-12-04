import { createAuthClient } from "better-auth/react";

export type SocialProvider = "github" | "google";

/** Better Auth client. Requests go to `/api/auth/*` on the current origin (proxied to the API). */
export const createCucabotAuthClient = (baseURL?: string) =>
  createAuthClient({
    ...(baseURL === undefined ? {} : { baseURL }),
    basePath: "/api/auth",
  });

export type AuthClient = ReturnType<typeof createCucabotAuthClient>;

/** Starts the OAuth redirect for signing in. */
export const signInWith = (client: AuthClient, provider: SocialProvider, callbackURL: string) =>
  client.signIn.social({
    provider,
    callbackURL,
    // Better Auth appends its own error query parameter on a failed callback.
    errorCallbackURL: `/login?${new URLSearchParams({ redirect: callbackURL })}`,
  });

/** Links an additional provider to the signed-in user (e.g. Google for Vertex AI). */
export const linkAccount = (client: AuthClient, provider: SocialProvider, callbackURL: string) =>
  client.linkSocial({ provider, callbackURL });
