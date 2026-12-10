import { Layer } from "effect";
import { ApiRoutes } from "./api.ts";
import { AuthRoutes } from "./auth.ts";
import { BillingRoutes } from "./billing.ts";
import { CliRoutes } from "./cli.ts";
import { DocsRoutes } from "./docs.ts";
import { OpsRoutes } from "./ops.ts";
import { WebhookRoutes } from "./webhooks.ts";

export * from "./api.ts";
export * from "./auth.ts";
export * from "./billing.ts";
export * from "./cli.ts";
export * from "./docs.ts";
export * from "./ops.ts";
export * from "./rateLimit.ts";
export * from "./respond.ts";
export * from "./runningJobs.ts";
export * from "./webhooks.ts";

/** Every HTTP route served by the API server. */
export const HttpRoutes = Layer.mergeAll(
  WebhookRoutes,
  AuthRoutes,
  ApiRoutes,
  BillingRoutes,
  CliRoutes,
  DocsRoutes,
  OpsRoutes,
);
