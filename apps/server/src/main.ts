import { makeJobHandlers, makeSchedules } from "@cucabot/automations";
import { AppConfig } from "@cucabot/config";
import { runMigrations } from "@cucabot/db";
import { HttpRoutes } from "@cucabot/http";
import { dispatch, runSchedules, runWorker } from "@cucabot/jobs";
import { BunHttpServer, BunRuntime } from "@effect/platform-bun";
import { Duration, Effect, Layer } from "effect";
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
    yield* Effect.logInfo(`Worker started with ${config.worker.concurrency} slots`);
  }),
);

/** `CUCABOT_ROLE` selects the HTTP server, the job worker, or both (default). */
const RolesLive = Layer.unwrap(
  Effect.gen(function* () {
    const { role } = yield* AppConfig;
    return Layer.mergeAll(
      role === "worker" ? Layer.empty : ServerLive,
      role === "server" ? Layer.empty : WorkerLive,
    );
  }),
);

const MainLive = RolesLive.pipe(Layer.provide(Migrations), Layer.provide(AppLayer));

Layer.launch(MainLive).pipe(BunRuntime.runMain);
