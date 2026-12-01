import { Layer } from "effect";
import { ApiRoutes } from "./api.ts";
import { AuthRoutes } from "./auth.ts";
import { WebhookRoutes } from "./webhooks.ts";

export * from "./api.ts";
export * from "./auth.ts";
export * from "./respond.ts";
export * from "./webhooks.ts";

/** Every HTTP route served by cucabot. */
export const HttpRoutes = Layer.mergeAll(WebhookRoutes, AuthRoutes, ApiRoutes);
