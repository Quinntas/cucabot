# Job queue

All background work runs through a Postgres-backed queue (`packages/jobs`). Webhooks, the dashboard, the CLI, and schedules enqueue jobs. Worker processes (`CUCABOT_ROLE=worker` or `all`) claim and run them.

## Jobs

Every job is a tagged struct in `packages/jobs/src/Job.ts`, such as `ReviewPullRequest`, `IndexRepository`, `ExtractMemories`, `DryRunReview`, and `ReconcileOpenPulls`. Payloads are encoded with Effect Schema when enqueued and decoded when claimed. A payload that no longer decodes fails the job permanently.

Handlers live in `packages/automations/src/handlers/`, one file per group (`review.ts`, `pullAgents.ts`, `maintenance.ts`, `repository.ts`, `catchUp.ts`). `JobHandlers` is typed so that every job tag must have a handler.

## Enqueueing

`JobQueue.enqueue(job, options)` inserts a `queued` row:

| Option        | Effect                                                                                                                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `dedupeKey`   | While a job with the key is queued or running, a partial unique index drops a second one. For example, `review:<repo>:<pr>:<sha>` keeps one pending review per head commit. |
| `once`        | Skip the job if any job with the key ever existed. Schedules use it (`digest:<id>:<week>`, `reconcile:<id>:<hour>`).                                                                                           |
| `delay`       | Sets `run_at` in the future. Pushes wait `PUSH_REVIEW_DELAY`, so a burst of pushes ends in one review.                                                                                                        |
| `maxAttempts` | Defaults to 5.                                                                                                                                                                                               |

Reviews also go through `replaceReviews`: a new push cancels queued or running automatic reviews of older commits of the same pull request. Manual reviews and reviews triggered after CI are only dropped at publish time. Enqueueing a review checks that the pull request is still open, under a per-PR advisory lock.

## Claiming and running

```text
queued ──claim──▶ running ──success──▶ done
   ▲                 │
   │   retryable     ├──failure──▶ queued (run_at = now + backoff) ─┐
   └─────────────────┘                                             │
                     ├──NonRetryableError or attempts exhausted──▶ failed
                     └──merge/close──▶ cancelled
```

- **Claim.** `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)` moves up to `WORKER_CONCURRENCY` due jobs to `running`, bumps `attempts`, and sets `locked_at`. Several workers can poll the same table without blocking each other.
- **Heartbeat.** While a handler runs, the worker refreshes `locked_at` every 30 seconds. A heartbeat can report the claim as `cancelled` (the PR was merged or closed; the handler finishes on its own) or `lost` (another copy owns it). A lost claim interrupts the handler with `ClaimLostError`, so two workers never publish the same review.
- **Timeouts.** Each kind has a time limit (reviews 15 minutes, indexing 60, others 30). A timeout counts as a retryable failure.
- **Retries.** Failures retry with exponential backoff: 15 s, 30 s, 1 min, and so on, capped at 30 minutes. A handler fails with `NonRetryableError` when retrying cannot help, for example a spend cap set to pause or a plan limit.
- **Stale recovery.** A periodic sweep requeues `running` jobs whose heartbeat is older than 5 minutes (the worker crashed or lost the database). The sweep bumps the claim, so the old copy loses it even if it is still alive.

## Recording runs

Handlers wrap their work in `recorded(kind, job, effect)`, which writes an `agent_runs` row with the status, summary, model, token usage, and duration. These rows feed the dashboard's Activity page, Insights, the monthly spend total, and `/metrics`.

## Schedules

`packages/automations/src/schedules.ts` defines cron tasks that run in every worker:

| Cron         | Work                                                                                    |
| ------------ | --------------------------------------------------------------------------------------- |
| `0 9 * * 1`  | Weekly digest and dependency bundles                                                     |
| `0 3 * * *`  | Memory maintenance and shared-rules sync                                                 |
| `17 * * * *` | `ReconcileOpenPulls`: replays pull request events whose webhook deliveries never arrived |

Each schedule enqueues with a `once` key, so several workers firing the same cron insert one job. Workers also enqueue a reconcile pass at startup to catch up after downtime.

## Observability

`GET /health` reports database reachability and queue staleness (the oldest ready job). `GET /metrics` exposes Prometheus gauges for job counts by state, queue lag, job duration, LLM errors, and token spend. Set `METRICS_TOKEN` to require a bearer token.
