import { JobQueue, type ScheduledTask } from "@cucabot/jobs";
import { Tenancy } from "@cucabot/tenancy";
import { Clock, Effect } from "effect";

/** Pure: ISO-8601 week label (e.g. `2026-W49`) used to make weekly jobs idempotent. */
export const isoWeek = (millis: number): string => {
  const date = new Date(millis);
  const day = (date.getUTCDay() + 6) % 7;
  const thursday = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - day + 3),
  );
  const firstThursday = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 4));
  const week =
    1 +
    Math.round(
      ((thursday.getTime() - firstThursday.getTime()) / 86_400_000 -
        3 +
        ((firstThursday.getUTCDay() + 6) % 7)) /
        7,
    );
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
};

export const isoDay = (millis: number): string => new Date(millis).toISOString().slice(0, 10);

/**
 * Enqueues a reconcile pass for every installation, which replays pull request
 * events GitHub never delivered (downtime, dropped webhooks). `label` makes the
 * pass idempotent: one per label and installation.
 */
export const enqueueReconcile = (label: string) =>
  Effect.gen(function* () {
    const tenancy = yield* Tenancy;
    const queue = yield* JobQueue;
    const installations = yield* tenancy.listInstallations();
    yield* Effect.forEach(
      installations,
      (installation) =>
        queue.enqueue(
          { _tag: "ReconcileOpenPulls", installationId: installation.id },
          { dedupeKey: `reconcile:${installation.id}:${label}`, once: true },
        ),
      { discard: true },
    );
  });

/** Pure: UTC hour label (e.g. `2026-12-09T14`). */
export const isoHour = (millis: number): string => new Date(millis).toISOString().slice(0, 13);

/** Recurring work: weekly dependency bundles and digests, daily memory and rules upkeep. */
export const makeSchedules = Effect.gen(function* () {
  const tenancy = yield* Tenancy;
  const queue = yield* JobQueue;

  const hourly = Effect.gen(function* () {
    const hour = isoHour(yield* Clock.currentTimeMillis);
    yield* enqueueReconcile(hour).pipe(
      Effect.provideService(Tenancy, tenancy),
      Effect.provideService(JobQueue, queue),
    );
  });

  const weekly = Effect.gen(function* () {
    const week = isoWeek(yield* Clock.currentTimeMillis);
    const installations = yield* tenancy.listInstallations();
    yield* Effect.forEach(
      installations,
      (installation) =>
        Effect.gen(function* () {
          yield* queue.enqueue(
            { _tag: "SendDigest", installationId: installation.id },
            { dedupeKey: `digest:${installation.id}:${week}`, once: true },
          );
          const repositories = (yield* tenancy.listRepositories(installation.id)).filter(
            (repository) => repository.enabled,
          );
          yield* Effect.forEach(
            repositories,
            (repository) =>
              queue.enqueue(
                {
                  _tag: "BundleDependencies",
                  installationId: installation.id,
                  repoId: repository.id,
                  owner: repository.owner,
                  repo: repository.name,
                },
                { dedupeKey: `bundle:${repository.id}:${week}`, once: true },
              ),
            { discard: true },
          );
        }),
      { discard: true },
    );
  });

  const daily = Effect.gen(function* () {
    const day = isoDay(yield* Clock.currentTimeMillis);
    const installations = yield* tenancy.listInstallations();
    yield* Effect.forEach(
      installations,
      (installation) =>
        Effect.all([
          queue.enqueue(
            { _tag: "MaintainMemories", installationId: installation.id },
            { dedupeKey: `memories:${installation.id}:${day}`, once: true },
          ),
          queue.enqueue(
            { _tag: "SyncSharedRules", installationId: installation.id },
            { dedupeKey: `rules:${installation.id}:${day}`, once: true },
          ),
        ]),
      { discard: true },
    );
  });

  const tasks: ReadonlyArray<ScheduledTask<never>> = [
    { name: "weekly", cron: "0 9 * * 1", run: weekly },
    { name: "daily", cron: "0 3 * * *", run: daily },
    { name: "hourly", cron: "17 * * * *", run: hourly },
  ];
  return tasks;
});
