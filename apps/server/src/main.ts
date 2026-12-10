import { enqueueReconcile, isoHour, makeJobHandlers, makeSchedules } from "@cucabot/automations";
import { AppConfig } from "@cucabot/config";
import {
  CHATGPT_LOOPBACK_HOST,
  CHATGPT_LOOPBACK_PORT,
  chatGptRelayLocation,
} from "@cucabot/credentials";
import { runMigrations } from "@cucabot/db";
import { HttpRoutes } from "@cucabot/http";
import { dispatch, runSchedules, runWorker } from "@cucabot/jobs";
import { BunHttpServer, BunRuntime } from "@effect/platform-bun";
import { Cause, Clock, Duration, Effect, Layer, Option } from "effect";
import { HttpRouter } from "effect/http";
import { AppLayer } from "./layers.ts";

const Migrations = Layer.effectDiscard(runMigrations);

const isAbortError = (error: unknown): boolean =>
  (error instanceof Error && error.name === "AbortError") ||
  (typeof DOMException !== "undefined" &&
    error instanceof DOMException &&
    error.name === "AbortError");

const ServerLive = HttpRouter.serve(HttpRoutes).pipe(
  Layer.provide(
    Layer.unwrap(
      Effect.gen(function* () {
        const config = yield* AppConfig;
        yield* Effect.logInfo(`HTTP server listening on :${config.port}`);
        return BunHttpServer.layer({
          port: config.port,
          idleTimeout: 255,
          error(error) {
            if (isAbortError(error)) {
              return new Response(null, { status: 499 });
            }
            process.stderr.write(`Unhandled HTTP server error: ${String(error)}\n`);
            return new Response("Internal server error", { status: 500 });
          },
        });
      }),
    ),
  ),
);

/**
 * ChatGPT plan sign-in always redirects to 127.0.0.1:1455. When the browser
 * runs on this machine, listening there and forwarding to the connect callback
 * brings the user straight back to the dashboard (no paste step).
 */
const ChatGptRelayLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* AppConfig;
    if (config.chatgptCallbackRelay !== true) {
      return;
    }
    const started = yield* Effect.acquireRelease(
      Effect.try(() =>
        Bun.serve({
          hostname: CHATGPT_LOOPBACK_HOST,
          port: CHATGPT_LOOPBACK_PORT,
          fetch(request) {
            const location = chatGptRelayLocation(request.url, config.publicUrl);
            return location === undefined
              ? new Response("Not found", { status: 404 })
              : Response.redirect(location, 302);
          },
        }),
      ),
      (server) => Effect.sync(() => void server.stop(true)),
    ).pipe(Effect.option);
    yield* Option.isSome(started)
      ? Effect.logInfo(
          `ChatGPT sign-in relay listening on ${CHATGPT_LOOPBACK_HOST}:${CHATGPT_LOOPBACK_PORT}`,
        )
      : Effect.logWarning(
          `ChatGPT sign-in relay could not listen on ${CHATGPT_LOOPBACK_HOST}:${CHATGPT_LOOPBACK_PORT} (port in use?). Connecting ChatGPT falls back to pasting the redirected URL.`,
        );
  }),
);

const WorkerLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* AppConfig;
    const handlers = yield* makeJobHandlers;
    const schedules = yield* makeSchedules;
    yield* Effect.forkScoped(
      runWorker(dispatch(handlers), {
        concurrency: config.worker.concurrency,
        pollInterval: Duration.millis(config.worker.pollIntervalMillis),
      }),
    );
    yield* Effect.forkScoped(runSchedules(schedules));
    // Catch up on pull request events missed while the server was down.
    yield* Effect.forkScoped(
      enqueueReconcile(`startup:${isoHour(yield* Clock.currentTimeMillis)}`).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Cannot schedule the startup reconcile", Cause.pretty(cause)),
        ),
      ),
    );
    yield* Effect.logInfo(`Worker started with ${config.worker.concurrency} slots`);
  }),
);

/** `CUCABOT_ROLE` selects the HTTP server, the job worker, or both (default). */
const RolesLive = Layer.unwrap(
  Effect.gen(function* () {
    const { role } = yield* AppConfig;
    return Layer.mergeAll(
      role === "worker" ? Layer.empty : ServerLive,
      role === "worker" ? Layer.empty : ChatGptRelayLive,
      role === "server" ? Layer.empty : WorkerLive,
    );
  }),
);

const MainLive = RolesLive.pipe(Layer.provide(Migrations), Layer.provide(AppLayer));

Layer.launch(MainLive).pipe(BunRuntime.runMain);
