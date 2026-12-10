import { agentRuns, Db, dbError, type DbError, jobs } from "@cucabot/db";
import { sql } from "drizzle-orm";
import { Clock, Context, Effect, Layer } from "effect";
import { monthStart } from "./metrics.ts";

/** Ready jobs waiting longer than this mean the worker is down or saturated. */
export const STALE_QUEUE_SECONDS = 10 * 60;

export interface HealthReport {
  readonly status: "ok" | "degraded" | "down";
  readonly checks: {
    readonly database: {
      readonly ok: boolean;
      readonly latencyMs: number;
    };
    readonly queue: {
      readonly ok: boolean;
      readonly ready: number;
      readonly running: number;
      readonly oldestReadySeconds: number | null;
    };
  };
}

export interface JobKindMetrics {
  readonly kind: string;
  readonly queued: number;
  readonly running: number;
  /** Jobs that failed for good in the last 24 hours. */
  readonly failed24h: number;
  /** Mean seconds from a job's scheduled time to a worker starting it (last hour). */
  readonly queueLagSeconds: number | null;
  /** Mean seconds a finished job ran (last hour). */
  readonly durationSeconds: number | null;
}

export interface RunKindMetrics {
  readonly kind: string;
  readonly succeeded: number;
  readonly failed: number;
  readonly skipped: number;
}

export interface MetricsSnapshot {
  readonly jobs: ReadonlyArray<JobKindMetrics>;
  readonly oldestReadySeconds: number | null;
  /** Agent runs in the last 24 hours, by kind and outcome. */
  readonly runs24h: ReadonlyArray<RunKindMetrics>;
  /** Failed runs in the last 24 hours whose error came from a model provider. */
  readonly llmErrors24h: number;
  /** LLM usage this UTC calendar month across every installation. */
  readonly month: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedInputTokens: number;
    readonly estimatedCostUsd: number;
  };
}

const num = (value: unknown): number => {
  const parsed = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
};

const numOrNull = (value: unknown): number | null =>
  value === null || value === undefined ? null : Math.round(num(value) * 1000) / 1000;

/** Pure: overall status from the checks (a database failure is `down`). */
export const healthStatus = (checks: HealthReport["checks"]): HealthReport["status"] =>
  !checks.database.ok ? "down" : checks.queue.ok ? "ok" : "degraded";

const escapeLabel = (value: string) =>
  value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n");

/** Pure: renders a snapshot in the Prometheus text exposition format. */
export const renderPrometheus = (snapshot: MetricsSnapshot): string => {
  const lines: Array<string> = [];
  const metric = (
    name: string,
    help: string,
    samples: ReadonlyArray<{
      readonly labels?: Readonly<Record<string, string>>;
      readonly value: number;
    }>,
  ) => {
    lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`);
    for (const sample of samples) {
      const labels = Object.entries(sample.labels ?? {});
      const rendered =
        labels.length === 0
          ? ""
          : `{${labels.map(([key, value]) => `${key}="${escapeLabel(value)}"`).join(",")}}`;
      lines.push(`${name}${rendered} ${sample.value}`);
    }
  };
  metric(
    "cucabot_jobs",
    "Jobs by kind and state (queued, running, failed in the last 24h).",
    snapshot.jobs.flatMap((job) => [
      { labels: { kind: job.kind, state: "queued" }, value: job.queued },
      { labels: { kind: job.kind, state: "running" }, value: job.running },
      { labels: { kind: job.kind, state: "failed_24h" }, value: job.failed24h },
    ]),
  );
  metric(
    "cucabot_job_queue_lag_seconds",
    "Mean seconds from a job's scheduled time to a worker starting it, last hour. For webhook-triggered kinds this is the webhook processing lag.",
    snapshot.jobs.flatMap((job) =>
      job.queueLagSeconds === null
        ? []
        : [{ labels: { kind: job.kind }, value: job.queueLagSeconds }],
    ),
  );
  metric(
    "cucabot_job_duration_seconds",
    "Mean seconds a finished job ran, last hour.",
    snapshot.jobs.flatMap((job) =>
      job.durationSeconds === null
        ? []
        : [{ labels: { kind: job.kind }, value: job.durationSeconds }],
    ),
  );
  metric(
    "cucabot_oldest_ready_job_seconds",
    "Age of the oldest job that is ready to run but not started (0 when none).",
    [{ value: snapshot.oldestReadySeconds ?? 0 }],
  );
  metric(
    "cucabot_agent_runs_24h",
    "Agent runs in the last 24 hours by kind and outcome.",
    snapshot.runs24h.flatMap((run) => [
      { labels: { kind: run.kind, status: "succeeded" }, value: run.succeeded },
      { labels: { kind: run.kind, status: "failed" }, value: run.failed },
      { labels: { kind: run.kind, status: "skipped" }, value: run.skipped },
    ]),
  );
  metric("cucabot_llm_errors_24h", "Failed runs in the last 24 hours caused by a model provider.", [
    { value: snapshot.llmErrors24h },
  ]);
  metric("cucabot_llm_tokens_month", "LLM tokens used this UTC calendar month.", [
    { labels: { type: "input" }, value: snapshot.month.inputTokens },
    { labels: { type: "output" }, value: snapshot.month.outputTokens },
    { labels: { type: "cached_input" }, value: snapshot.month.cachedInputTokens },
  ]);
  metric(
    "cucabot_llm_estimated_cost_usd_month",
    "Estimated LLM spend (USD) this UTC calendar month.",
    [{ value: snapshot.month.estimatedCostUsd }],
  );
  return `${lines.join("\n")}\n`;
};

/** Health checks and aggregate metrics for operators (no per-installation data). */
export class Operations extends Context.Service<
  Operations,
  {
    health(): Effect.Effect<HealthReport>;
    metrics(): Effect.Effect<MetricsSnapshot, DbError>;
  }
>()("@cucabot/insights/Operations") {
  static readonly layer = Layer.effect(
    Operations,
    Effect.gen(function* () {
      const db = yield* Db;

      const queueState = db
        .execute<{ ready: unknown; running: unknown; oldest: unknown }>(
          sql`select
                count(*) filter (where status = 'queued' and run_at <= now()) as ready,
                count(*) filter (where status = 'running') as running,
                extract(epoch from now() - min(run_at) filter (where status = 'queued' and run_at <= now())) as oldest
              from ${jobs}
              where status in ('queued', 'running')`,
          "objects",
        )
        .pipe(
          Effect.map(([row]) => ({
            ready: num(row?.ready),
            running: num(row?.running),
            oldestReadySeconds: numOrNull(row?.oldest),
          })),
          Effect.mapError(dbError),
        );

      const health = () =>
        Effect.gen(function* () {
          const startedAt = yield* Clock.currentTimeMillis;
          const queue = yield* Effect.result(queueState);
          if (queue._tag === "Failure") {
            yield* Effect.logWarning("Health check: database query failed", queue.failure.message);
          }
          const latencyMs = (yield* Clock.currentTimeMillis) - startedAt;
          const checks: HealthReport["checks"] =
            queue._tag === "Success"
              ? {
                  database: { ok: true, latencyMs },
                  queue: {
                    ok:
                      queue.success.oldestReadySeconds === null ||
                      queue.success.oldestReadySeconds < STALE_QUEUE_SECONDS,
                    ...queue.success,
                  },
                }
              : {
                  database: { ok: false, latencyMs },
                  queue: { ok: false, ready: 0, running: 0, oldestReadySeconds: null },
                };
          return { status: healthStatus(checks), checks };
        });

      const metrics = () =>
        Effect.gen(function* () {
          const jobRows = yield* db
            .execute<{
              kind: string;
              queued: unknown;
              running: unknown;
              failed: unknown;
              lag: unknown;
              duration: unknown;
            }>(
              sql`select kind,
                  count(*) filter (where status = 'queued') as queued,
                  count(*) filter (where status = 'running') as running,
                  count(*) filter (where status = 'failed' and finished_at > now() - interval '24 hours') as failed,
                  avg(extract(epoch from started_at - run_at)) filter (where started_at > now() - interval '1 hour') as lag,
                  avg(extract(epoch from finished_at - started_at)) filter (where status = 'done' and finished_at > now() - interval '1 hour') as duration
                from ${jobs}
                where status in ('queued', 'running')
                   or finished_at > now() - interval '24 hours'
                   or started_at > now() - interval '1 hour'
                group by kind
                order by kind`,
              "objects",
            )
            .pipe(Effect.mapError(dbError));
          const queue = yield* queueState;
          const runRows = yield* db
            .execute<{
              kind: string;
              succeeded: unknown;
              failed: unknown;
              skipped: unknown;
              llm_errors: unknown;
            }>(
              sql`select kind,
                  count(*) filter (where status = 'succeeded') as succeeded,
                  count(*) filter (where status = 'failed') as failed,
                  count(*) filter (where status = 'skipped') as skipped,
                  count(*) filter (where status = 'failed' and summary ilike '%LlmError%') as llm_errors
                from ${agentRuns}
                where created_at > now() - interval '24 hours'
                group by kind
                order by kind`,
              "objects",
            )
            .pipe(Effect.mapError(dbError));
          const since = monthStart(yield* Clock.currentTimeMillis);
          const [usage] = yield* db
            .execute<{
              input: unknown;
              output: unknown;
              cached: unknown;
              cost: unknown;
            }>(
              sql`select
                  sum(coalesce((details -> 'usage' ->> 'inputTokens')::numeric, 0)) as input,
                  sum(coalesce((details -> 'usage' ->> 'outputTokens')::numeric, 0)) as output,
                  sum(coalesce((details -> 'usage' ->> 'cachedInputTokens')::numeric, 0)) as cached,
                  sum(coalesce((details -> 'usage' ->> 'estimatedCostUsd')::numeric, 0)) as cost
                from ${agentRuns}
                where created_at >= ${since.toISOString()}`,
              "objects",
            )
            .pipe(Effect.mapError(dbError));
          return {
            jobs: jobRows.map((row) => ({
              kind: row.kind,
              queued: num(row.queued),
              running: num(row.running),
              failed24h: num(row.failed),
              queueLagSeconds: numOrNull(row.lag),
              durationSeconds: numOrNull(row.duration),
            })),
            oldestReadySeconds: queue.oldestReadySeconds,
            runs24h: runRows.map((row) => ({
              kind: row.kind,
              succeeded: num(row.succeeded),
              failed: num(row.failed),
              skipped: num(row.skipped),
            })),
            llmErrors24h: runRows.reduce((sum, row) => sum + num(row.llm_errors), 0),
            month: {
              inputTokens: num(usage?.input),
              outputTokens: num(usage?.output),
              cachedInputTokens: num(usage?.cached),
              estimatedCostUsd: Math.round(num(usage?.cost) * 10_000) / 10_000,
            },
          } satisfies MetricsSnapshot;
        });

      return Operations.of({ health, metrics });
    }),
  );
}
