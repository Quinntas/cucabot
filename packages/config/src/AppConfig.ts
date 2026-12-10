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

export type PolarServerMode = "production" | "sandbox";

export interface PolarProductIds {
  readonly plusMonthly: Option.Option<string>;
  readonly plusYearly: Option.Option<string>;
  readonly proMonthly: Option.Option<string>;
  readonly proYearly: Option.Option<string>;
  readonly businessMonthly: Option.Option<string>;
  readonly businessYearly: Option.Option<string>;
}

export interface BillingSettings {
  readonly enabled: boolean;
  readonly polarAccessToken: Option.Option<Redacted.Redacted>;
  readonly polarWebhookSecret: Option.Option<Redacted.Redacted>;
  readonly polarServer: PolarServerMode;
  readonly products: PolarProductIds;
  readonly salesUrl: Option.Option<string>;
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
  readonly billing?: BillingSettings;
  readonly superAdminEmails?: ReadonlyArray<string>;
  /**
   * Listen on ChatGPT's fixed loopback callback (127.0.0.1:1455) and forward the
   * sign-in back to this server, so connecting a ChatGPT plan needs no paste
   * step. Only works when the browser runs on the same machine as the server.
   */
  readonly chatgptCallbackRelay?: boolean;
  /** When set, `GET /metrics` requires `Authorization: Bearer <token>`. */
  readonly metricsToken?: Option.Option<Redacted.Redacted>;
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

const optionalNonEmpty = (name: string): Config.Config<Option.Option<string>> =>
  Config.option(Config.String(name)).pipe(
    Config.map((value) =>
      Option.flatMap(value, (raw) => {
        const trimmed = raw.trim();
        return trimmed === "" ? Option.none() : Option.some(trimmed);
      }),
    ),
  );

const billingConfig: Config.Config<BillingSettings> = Config.all({
  enabledOverride: Config.option(Config.Boolean("BILLING_ENABLED")),
  polarAccessToken: Config.option(Config.Redacted("POLAR_ACCESS_TOKEN")),
  polarWebhookSecret: Config.option(Config.Redacted("POLAR_WEBHOOK_SECRET")),
  polarServer: Config.Literals(["production", "sandbox"], "POLAR_SERVER").pipe(
    Config.withDefault<PolarServerMode>("production"),
  ),
  products: Config.all({
    plusMonthly: optionalNonEmpty("POLAR_PRODUCT_PLUS_MONTHLY"),
    plusYearly: optionalNonEmpty("POLAR_PRODUCT_PLUS_YEARLY"),
    proMonthly: optionalNonEmpty("POLAR_PRODUCT_PRO_MONTHLY"),
    proYearly: optionalNonEmpty("POLAR_PRODUCT_PRO_YEARLY"),
    businessMonthly: optionalNonEmpty("POLAR_PRODUCT_BUSINESS_MONTHLY"),
    businessYearly: optionalNonEmpty("POLAR_PRODUCT_BUSINESS_YEARLY"),
  }),
  salesUrl: optionalNonEmpty("BILLING_SALES_URL"),
}).pipe(
  Config.map(({ enabledOverride, ...rest }) => ({
    ...rest,
    enabled: Option.getOrElse(enabledOverride, () => Option.isSome(rest.polarAccessToken)),
  })),
);

/** Pure: whether a public URL points at this machine (localhost or a loopback IP). */
export const isLoopbackUrl = (value: string): boolean => {
  try {
    const host = new URL(value).hostname;
    return host === "localhost" || host === "[::1]" || host.startsWith("127.");
  } catch {
    return false;
  }
};

const publicUrlConfig = Config.String("PUBLIC_URL").pipe(
  Config.withDefault("http://localhost:3000"),
  Config.map((value) => value.trim().replace(/\/+$/, "")),
);

export const appConfig: Config.Config<AppConfigShape> = Config.all({
  role: Config.Literals(["server", "worker", "all"], "CUCABOT_ROLE").pipe(
    Config.withDefault<Role>("all"),
  ),
  port: Config.Port("PORT").pipe(Config.withDefault(3000)),
  publicUrl: publicUrlConfig,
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
  billing: billingConfig,
  superAdminEmails: Config.String("SUPER_ADMIN_EMAILS").pipe(
    Config.withDefault(""),
    Config.map((value) =>
      value
        .split(",")
        .map((email) => email.trim().toLowerCase())
        .filter((email) => email.length > 0),
    ),
  ),
  chatgptCallbackRelay: Config.all({
    explicit: Config.option(Config.Boolean("CHATGPT_CALLBACK_RELAY")),
    publicUrl: publicUrlConfig,
  }).pipe(
    Config.map(({ explicit, publicUrl }) =>
      Option.getOrElse(explicit, () => isLoopbackUrl(publicUrl)),
    ),
  ),
  metricsToken: Config.option(Config.Redacted("METRICS_TOKEN")),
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

export const isBillingEnabled = (config: AppConfigShape): boolean =>
  config.billing?.enabled === true;

export const isSuperAdmin = (config: AppConfigShape, email: string): boolean => {
  const normalized = email.trim().toLowerCase();
  return (
    normalized.length > 0 &&
    (config.superAdminEmails ?? []).some((entry) => entry.toLowerCase() === normalized)
  );
};
