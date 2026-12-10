import type { JobHandlers } from "@cucabot/jobs";
import { Effect } from "effect";
import { makeCatchUpHandlers } from "./handlers/catchUp.ts";
import { makeMaintenanceHandlers } from "./handlers/maintenance.ts";
import { makePullAgentHandlers } from "./handlers/pullAgents.ts";
import { makeRepositoryHandlers } from "./handlers/repository.ts";
import { makeReviewHandlers } from "./handlers/review.ts";

/**
 * Builds the handler for every job type. Each handler loads the repository
 * context, resolves the repo config from the base branch and delegates to the
 * feature packages; every run is recorded for insights.
 */
export const makeJobHandlers = Effect.gen(function* () {
  const handlers: JobHandlers<never> = {
    ...(yield* makeRepositoryHandlers),
    ...(yield* makeReviewHandlers),
    ...(yield* makePullAgentHandlers),
    ...(yield* makeMaintenanceHandlers),
    ...(yield* makeCatchUpHandlers),
  };
  return handlers;
});
