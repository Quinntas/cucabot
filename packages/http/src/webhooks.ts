import { Automations } from "@cucabot/automations";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { errorResponse } from "./respond.ts";

/** `POST /webhooks/github`: verified, routed and acknowledged quickly; heavy work runs in jobs. */
export const WebhookRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const automations = yield* Automations;
    const router = yield* HttpRouter.HttpRouter;
    yield* router.add("POST", "/webhooks/github", (request) =>
      Effect.gen(function* () {
        const body = yield* request.text;
        const actions = yield* automations.ingest({
          event: request.headers["x-github-event"] ?? "",
          deliveryId: request.headers["x-github-delivery"] ?? "",
          signature: request.headers["x-hub-signature-256"],
          body,
        });
        return HttpServerResponse.jsonUnsafe({ accepted: true, actions }, { status: 202 });
      }).pipe(Effect.catch(errorResponse)),
    );
  }),
);
