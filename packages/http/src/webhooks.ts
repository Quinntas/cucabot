import { Automations } from "@cucabot/automations";
import { Billing } from "@cucabot/billing";
import { Clock, Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { clientAddress, makeRateLimiter, RateLimitedError } from "./rateLimit.ts";
import { errorResponse } from "./respond.ts";

/** Webhook ingestion routes for GitHub App and Polar.sh billing events. */
export const WebhookRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const automations = yield* Automations;
    const billing = yield* Billing;
    const router = yield* HttpRouter.HttpRouter;
    // Only requests that fail signature checks count, so signed GitHub deliveries
    // are never limited. Checking an HMAC is cheap; the limit just slows guessing.
    const badSignatures = makeRateLimiter({ windowMillis: 60_000, limit: 20 });

    yield* router.add("POST", "/webhooks/github", (request) =>
      Effect.gen(function* () {
        const body = yield* request.text;
        const actions = yield* automations
          .ingest({
            event: request.headers["x-github-event"] ?? "",
            deliveryId: request.headers["x-github-delivery"] ?? "",
            signature: request.headers["x-hub-signature-256"],
            body,
          })
          .pipe(
            Effect.catchTag("WebhookError", (error) =>
              Effect.gen(function* () {
                // Without a forwarded address every caller would share one key, so skip it.
                const address = clientAddress(request.headers);
                if (
                  address !== "unknown" &&
                  !badSignatures.hit(address, yield* Clock.currentTimeMillis)
                ) {
                  return yield* new RateLimitedError({
                    message: "Too many invalid webhook signatures",
                  });
                }
                return yield* error;
              }),
            ),
          );
        return HttpServerResponse.jsonUnsafe({ accepted: true, actions }, { status: 202 });
      }).pipe(Effect.catch(errorResponse)),
    );

    yield* router.add("POST", "/webhooks/polar", (request) =>
      Effect.gen(function* () {
        const body = yield* request.text;
        const headers: Record<string, string> = {};
        for (const [key, value] of Object.entries(request.headers)) {
          if (typeof value === "string") {
            headers[key.toLowerCase()] = value;
          }
        }
        const result = yield* billing.handleWebhook(body, headers);
        return HttpServerResponse.jsonUnsafe({ received: true, ...result }, { status: 200 });
      }).pipe(Effect.catch(errorResponse)),
    );
  }),
);
