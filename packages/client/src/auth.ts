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
  client.signIn.social({ provider, callbackURL, errorCallbackURL: "/login?error=oauth" });

/** Links an additional provider to the signed-in user (e.g. Google for Vertex AI). */
export const linkAccount = (client: AuthClient, provider: SocialProvider, callbackURL: string) =>
  client.linkSocial({ provider, callbackURL });
