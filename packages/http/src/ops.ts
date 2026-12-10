import { AppConfig } from "@cucabot/config";
import { Operations, renderPrometheus } from "@cucabot/insights";
import { timingSafeEqual } from "node:crypto";
import { Effect, Layer, Option, Redacted } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { errorResponse } from "./respond.ts";

/** Pure: whether an `Authorization` header carries the expected bearer token. */
export const bearerMatches = (header: string | undefined, expected: string): boolean => {
  const presented = header?.startsWith("Bearer ") === true ? header.slice(7).trim() : "";
  const left = Buffer.from(presented);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
};

/**
 * Operator endpoints on the API server port (not proxied by the dashboard):
 * `GET /health` checks the database and job queue (503 when the database is down),
 * and `GET /metrics` serves aggregate Prometheus metrics, behind `METRICS_TOKEN`
 * when it is set.
 */
export const OpsRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const config = yield* AppConfig;
    const operations = yield* Operations;
    const metricsToken = Option.flatten(Option.fromNullishOr(config.metricsToken));

    yield* router.add("GET", "/health", () =>
      operations
        .health()
        .pipe(
          Effect.map((report) =>
            HttpServerResponse.jsonUnsafe(report, { status: report.status === "down" ? 503 : 200 }),
          ),
        ),
    );

    yield* router.add("GET", "/metrics", (request) =>
      Option.isSome(metricsToken) &&
      !bearerMatches(request.headers["authorization"], Redacted.value(metricsToken.value))
        ? Effect.succeed(HttpServerResponse.jsonUnsafe({ error: "Unauthorized" }, { status: 401 }))
        : operations.metrics().pipe(
            Effect.map((snapshot) =>
              HttpServerResponse.text(renderPrometheus(snapshot), {
                contentType: "text/plain; version=0.0.4; charset=utf-8",
              }),
            ),
            Effect.catch(errorResponse),
          ),
    );
  }),
);
