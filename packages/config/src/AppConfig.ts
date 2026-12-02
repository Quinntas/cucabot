import { Config, Context, Effect, Layer, Option, type Redacted } from "effect";

export type Role = "server" | "worker" | "all";

export interface GitHubAppSettings {
  readonly appId: string;
  readonly appSlug: string;
  readonly privateKey: Redacted.Redacted;
  readonly webhookSecret: Redacted.Redacted;
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted;
  readonly apiUrl: string;
}

export interface GoogleSettings {
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted;
}

export interface FallbackModelSettings {
  readonly spec: string;
  readonly fastSpec: Option.Option<string>;
  readonly apiKey: Option.Option<Redacted.Redacted>;
  readonly baseUrl: Option.Option<string>;
}

export interface AppConfigShape {
  readonly role: Role;
  readonly port: number;
  readonly publicUrl: string;
  readonly trustedOrigins: ReadonlyArray<string>;
  readonly databaseUrl: Redacted.Redacted;
  readonly authSecret: Redacted.Redacted;
  readonly encryptionKey: Redacted.Redacted;
  readonly cacheDir: string;
  readonly github: GitHubAppSettings;
  readonly google: Option.Option<GoogleSettings>;
  readonly fallbackModel: Option.Option<FallbackModelSettings>;
  readonly worker: {
    readonly concurrency: number;
    readonly pollIntervalMillis: number;
  };
}

const githubConfig: Config.Config<GitHubAppSettings> = Config.all({
  appId: Config.String("GITHUB_APP_ID"),
  appSlug: Config.String("GITHUB_APP_SLUG").pipe(Config.withDefault("cucabot")),
  privateKey: Config.Redacted("GITHUB_APP_PRIVATE_KEY"),
  webhookSecret: Config.Redacted("GITHUB_WEBHOOK_SECRET"),
  clientId: Config.String("GITHUB_CLIENT_ID"),
  clientSecret: Config.Redacted("GITHUB_CLIENT_SECRET"),
  apiUrl: Config.String("GITHUB_API_URL").pipe(Config.withDefault("https://api.github.com")),
});

const googleConfig: Config.Config<Option.Option<GoogleSettings>> = Config.option(
  Config.all({
    clientId: Config.String("GOOGLE_CLIENT_ID"),
    clientSecret: Config.Redacted("GOOGLE_CLIENT_SECRET"),
  }),
);

const fallbackModelConfig: Config.Config<Option.Option<FallbackModelSettings>> = Config.option(
  Config.all({
    spec: Config.String("CUCABOT_MODEL"),
    fastSpec: Config.option(Config.String("CUCABOT_FAST_MODEL")),
    apiKey: Config.option(Config.Redacted("CUCABOT_MODEL_API_KEY")),
    baseUrl: Config.option(Config.String("CUCABOT_MODEL_BASE_URL")),
  }),
);

export const appConfig: Config.Config<AppConfigShape> = Config.all({
  role: Config.Literals(["server", "worker", "all"], "CUCABOT_ROLE").pipe(
    Config.withDefault<Role>("all"),
  ),
  port: Config.Port("PORT").pipe(Config.withDefault(3000)),
  publicUrl: Config.String("PUBLIC_URL").pipe(
    Config.withDefault("http://localhost:3000"),
    Config.map((value) => value.trim().replace(/\/+$/, "")),
  ),
  trustedOrigins: Config.String("TRUSTED_ORIGINS").pipe(
    Config.withDefault(""),
    Config.map((value) =>
      value
        .split(",")
        .map((origin) => origin.trim().replace(/\/+$/, ""))
        .filter((origin) => origin.length > 0),
    ),
  ),
  databaseUrl: Config.Redacted("DATABASE_URL"),
  authSecret: Config.Redacted("BETTER_AUTH_SECRET"),
  encryptionKey: Config.Redacted("ENCRYPTION_KEY"),
  cacheDir: Config.String("CUCABOT_CACHE_DIR").pipe(Config.withDefault(".cache/cucabot")),
  github: githubConfig,
  google: googleConfig,
  fallbackModel: fallbackModelConfig,
  worker: Config.all({
    concurrency: Config.Int("WORKER_CONCURRENCY").pipe(Config.withDefault(4)),
    pollIntervalMillis: Config.Int("WORKER_POLL_INTERVAL_MS").pipe(Config.withDefault(1000)),
  }),
});

export class AppConfig extends Context.Service<AppConfig, AppConfigShape>()(
  "@cucabot/config/AppConfig",
) {
  static readonly layer = Layer.effect(
    AppConfig,
    Effect.gen(function* () {
      return yield* appConfig;
    }),
  );

  static readonly layerFrom = (shape: AppConfigShape) => Layer.succeed(AppConfig, shape);
}

export const botLogin = (config: AppConfigShape): string => `${config.github.appSlug}[bot]`;

export const isGoogleEnabled = (config: AppConfigShape): boolean => Option.isSome(config.google);
