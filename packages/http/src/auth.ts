import { Auth } from "@cucabot/auth";
import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { errorResponse, UnauthorizedError, webHeaders } from "./respond.ts";

/** Mounts Better Auth (`/api/auth/*`): GitHub/Google sign-in, callbacks and sessions. */
export const AuthRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const auth = yield* Auth;
    const router = yield* HttpRouter.HttpRouter;
    yield* router.add("*", "/api/auth/*", (request) =>
      HttpServerRequest.toWeb(request).pipe(
        Effect.flatMap((webRequest) => auth.handler(webRequest)),
        Effect.map(HttpServerResponse.fromWeb),
        Effect.catch(errorResponse),
      ),
    );
  }),
);

/** The signed-in user, or `UnauthorizedError`. */
export const currentUser = (auth: Auth["Service"]) =>
  Effect.gen(function* () {
    const headers = yield* webHeaders;
    const session = yield* auth.session(headers);
    return yield* Option.match(session, {
      onNone: () => Effect.fail(new UnauthorizedError({ message: "Sign in required" })),
      onSome: Effect.succeed,
    });
  });
