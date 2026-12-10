import {
  OverRepoLimitError,
  PlanFeatureError,
  PlanLimitError,
  toPlanErrorPayload,
} from "@cucabot/billing";
import { Cause, Effect, Predicate, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

export class UnauthorizedError extends Schema.TaggedError<UnauthorizedError>()(
  "UnauthorizedError",
  {
    message: Schema.String,
  },
) {}

const STATUS_BY_TAG: Readonly<Record<string, number>> = {
  UnauthorizedError: 401,
  RateLimitedError: 429,
  WebhookError: 401,
  BillingWebhookError: 401,
  PlanFeatureError: 402,
  PlanLimitError: 402,
  SpendCapError: 402,
  OverRepoLimitError: 402,
  ForbiddenError: 403,
  NotFoundError: 404,
  InvalidInputError: 400,
  BillingError: 400,
  CredentialError: 400,
  InvalidRepoConfigError: 400,
  HttpServerError: 400,
  LlmError: 502,
};

const messageOf = (error: unknown): string =>
  Predicate.hasProperty(error, "message") && Predicate.isString(error.message)
    ? error.message
    : "Request failed";

/** Pure: maps a failure to an HTTP status (500 for anything unexpected). */
export const statusFor = (error: unknown): number => {
  if (Schema.isSchemaError(error)) {
    return 400;
  }
  return Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag)
    ? (STATUS_BY_TAG[error._tag] ?? 500)
    : 500;
};

export const errorResponse = (error: unknown) => {
  if (
    error instanceof PlanFeatureError ||
    error instanceof PlanLimitError ||
    error instanceof OverRepoLimitError
  ) {
    return Effect.succeed(
      HttpServerResponse.jsonUnsafe(toPlanErrorPayload(error, ""), { status: 402 }),
    );
  }
  const status = statusFor(error);
  const message = status === 500 ? "Internal server error" : messageOf(error);
  return (status === 500 ? Effect.logError("Request failed", error) : Effect.void).pipe(
    Effect.as(HttpServerResponse.jsonUnsafe({ error: message }, { status })),
  );
};

/** Runs a handler, encoding its value as JSON and its failures as error responses. */
export const respond = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  status = 200,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R> =>
  effect.pipe(
    Effect.map((body) => HttpServerResponse.jsonUnsafe(body, { status })),
    Effect.catch(errorResponse),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logError("Unhandled defect", Cause.pretty(cause)).pipe(
            Effect.as(
              HttpServerResponse.jsonUnsafe({ error: "Internal server error" }, { status: 500 }),
            ),
          ),
    ),
  );

/** Like `respond`, for handlers that build their own response (cookies, redirects). */
export const respondWith = <E, R>(
  effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R> =>
  effect.pipe(
    Effect.catch(errorResponse),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logError("Unhandled defect", Cause.pretty(cause)).pipe(
            Effect.as(
              HttpServerResponse.jsonUnsafe({ error: "Internal server error" }, { status: 500 }),
            ),
          ),
    ),
  );

/** Pure: the user-facing message of a failure, or `undefined` for unexpected ones (500s). */
export const publicMessage = (error: unknown): string | undefined =>
  statusFor(error) === 500 ? undefined : messageOf(error);

/** Converts the current request headers into Web `Headers`. */
export const webHeaders = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  return new Headers(Object.entries(request.headers));
});
