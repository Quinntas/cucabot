import type { AppConfigShape } from "@cucabot/config";
import { BRAND } from "@cucabot/contract";
import { account, session, user, verification } from "@cucabot/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/bun-sql";
import { Option, Redacted } from "effect";

/** Scope needed to call Vertex AI with the signed-in Google account. */
export const GOOGLE_CLOUD_SCOPE = "https://www.googleapis.com/auth/cloud-platform";

const googleProvider = (config: AppConfigShape) =>
  Option.match(config.google, {
    onNone: () => ({}),
    onSome: (google) => ({
      google: {
        clientId: google.clientId,
        clientSecret: Redacted.value(google.clientSecret),
        scope: ["openid", "email", "profile", GOOGLE_CLOUD_SCOPE],
        accessType: "offline" as const,
        prompt: "select_account consent" as const,
      },
    }),
  });

const buildTrustedOrigins = (config: AppConfigShape): Array<string> => {
  const origins = new Set<string>([config.publicUrl, ...config.trustedOrigins]);
  try {
    const parsed = new URL(config.publicUrl);
    if (
      parsed.protocol === "https:" &&
      !parsed.hostname.startsWith("www.") &&
      parsed.hostname !== "localhost"
    ) {
      origins.add(`${parsed.protocol}//www.${parsed.host}`);
    }
  } catch {
    // Ignore non-URL values.
  }
  return [...origins];
};

/**
 * Creates the Better Auth instance. GitHub sign-in uses the GitHub App's OAuth
 * credentials, so the user token carries the App's "Models" permission and can
 * call GitHub Models. Google sign-in requests offline access to Vertex AI.
 */
export const createBetterAuth = (config: AppConfigShape) =>
  betterAuth({
    appName: BRAND.displayName,
    baseURL: config.publicUrl,
    secret: Redacted.value(config.authSecret),
    trustedOrigins: buildTrustedOrigins(config),
    advanced: {
      useSecureCookies: config.publicUrl.startsWith("https://"),
    },
    database: drizzleAdapter(drizzle(Redacted.value(config.databaseUrl)), {
      provider: "pg",
      schema: { user, session, account, verification },
    }),
    socialProviders: {
      github: {
        clientId: config.github.clientId,
        clientSecret: Redacted.value(config.github.clientSecret),
      },
      ...googleProvider(config),
    },
    account: {
      encryptOAuthTokens: true,
      accountLinking: { enabled: true, trustedProviders: ["github", "google"] },
    },
  });

export type BetterAuthInstance = ReturnType<typeof createBetterAuth>;
