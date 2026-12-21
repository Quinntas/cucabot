import {
  agentRuns,
  Db,
  dbError,
  type DbError,
  findings,
  installationBilling,
  installationMembers,
  installations,
  pullRequests,
  repositories,
  session,
  user,
} from "@cucabot/db";
import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { Clock, Context, Effect, Layer } from "effect";
import { monthStart } from "./metrics.ts";

const DAY = 24 * 60 * 60 * 1000;
/** Days in each comparison window: this one against the one before it. */
export const COMPANY_WINDOW_DAYS = 30;
/** Weeks in the growth series, the current (partial) week included. */
export const COMPANY_WEEKS = 12;
const TOP_INSTALLATIONS = 10;

export interface CompanyWeek {
  readonly week: string;
  readonly newUsers: number;
  readonly totalUsers: number;
  readonly newInstallations: number;
  readonly totalInstallations: number;
  readonly activeInstallations: number;
  readonly reviews: number;
  readonly agentRuns: number;
  readonly llmCostUsd: number;
}

export interface CompanyTopInstallation {
  readonly installationId: number;
  readonly accountLogin: string;
  /** Effective tier from the billing row (override, then paid plan, else free). */
  readonly plan: "free" | "plus" | "pro" | "business";
  readonly reviews30d: number;
  readonly agentRuns30d: number;
  readonly llmCost30dUsd: number;
  readonly lastActiveAt: string | null;
}

/** Company-wide aggregates for operators, across every installation. */
export interface CompanySnapshot {
  readonly generatedAt: string;
  readonly windowDays: number;
  readonly users: {
    readonly total: number;
    readonly new30d: number;
    readonly newPrev30d: number;
    readonly newGrowth: number | null;
    readonly active1d: number;
    readonly active7d: number;
    readonly active30d: number;
    readonly stickiness: number | null;
  };
  readonly installations: {
    readonly total: number;
    readonly organizations: number;
    readonly personal: number;
    readonly suspended: number;
    readonly new30d: number;
    readonly newPrev30d: number;
    readonly newGrowth: number | null;
    readonly active30d: number;
    readonly activePrev30d: number;
    readonly activeGrowth: number | null;
    readonly activationRate: number | null;
    readonly members: number;
    readonly avgMembers: number | null;
    readonly repositories: number;
    readonly enabledRepositories: number;
    readonly indexedRepositories: number;
  };
  readonly usage: {
    readonly reviews30d: number;
    readonly reviewsPrev30d: number;
    readonly reviewsGrowth: number | null;
    readonly pullRequestsReviewed30d: number;
    readonly findings30d: number;
    readonly findingsActedOn30d: number;
    readonly actedOnRate: number | null;
    readonly agentRuns30d: number;
    readonly failedRuns30d: number;
    readonly failureRate: number | null;
    readonly avgReviewSeconds: number | null;
    readonly inputTokens30d: number;
    readonly outputTokens30d: number;
    readonly llmCost30dUsd: number;
    readonly llmCostPrev30dUsd: number;
    readonly llmCostGrowth: number | null;
    readonly llmCostMonthUsd: number;
    readonly costPerReviewUsd: number | null;
  };
  readonly weekly: ReadonlyArray<CompanyWeek>;
  readonly topInstallations: ReadonlyArray<CompanyTopInstallation>;
}

const num = (value: unknown): number => {
  const parsed = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
};

const money = (value: unknown): number => Math.round(num(value) * 10_000) / 10_000;

/** Pure: the change from `previous` to `current` as a ratio; null when `previous` is 0. */
export const growthRate = (current: number, previous: number): number | null =>
  previous === 0 ? null : (current - previous) / previous;

/** Pure: `part / whole`, or null when `whole` is 0. */
export const ratioOrNull = (part: number, whole: number): number | null =>
  whole === 0 ? null : part / whole;

/** Pure: the Monday (UTC) starting the week that contains `millis`. */
export const weekStart = (millis: number): Date => {
  const date = new Date(millis);
  const sinceMonday = (date.getUTCDay() + 6) % 7;
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - sinceMonday),
  );
};

/** Pure: `count` week keys (`YYYY-MM-DD` Mondays, UTC), oldest first, ending with this week. */
export const weekKeys = (now: number, count: number): ReadonlyArray<string> => {
  const current = weekStart(now).getTime();
  return Array.from({ length: count }, (_, index) =>
    new Date(current - (count - 1 - index) * 7 * DAY).toISOString().slice(0, 10),
  );
};

export interface WeeklyRunRow {
  readonly week: string;
  readonly reviews: number;
  readonly runs: number;
  readonly active: number;
  readonly cost: number;
}

/**
 * Pure: fills the weekly series, with zeros for quiet weeks. Running totals start from the
 * users and installations created before the first week.
 */
export const buildWeeklySeries = (
  weeks: ReadonlyArray<string>,
  before: { readonly users: number; readonly installations: number },
  newUsers: ReadonlyMap<string, number>,
  newInstallations: ReadonlyMap<string, number>,
  runs: ReadonlyMap<string, WeeklyRunRow>,
): ReadonlyArray<CompanyWeek> => {
  let totalUsers = before.users;
  let totalInstallations = before.installations;
  return weeks.map((week) => {
    const users = newUsers.get(week) ?? 0;
    const installs = newInstallations.get(week) ?? 0;
    totalUsers += users;
    totalInstallations += installs;
    const run = runs.get(week);
    return {
      week,
      newUsers: users,
      totalUsers,
      newInstallations: installs,
      totalInstallations,
      activeInstallations: run?.active ?? 0,
      reviews: run?.reviews ?? 0,
      agentRuns: run?.runs ?? 0,
      llmCostUsd: money(run?.cost),
    };
  });
};

const asTier = (value: unknown): CompanyTopInstallation["plan"] =>
  value === "plus" || value === "pro" || value === "business" ? value : "free";

const usd = sql`coalesce((${agentRuns.details} -> 'usage' ->> 'estimatedCostUsd')::numeric, 0)`;
const inputTokens = sql`coalesce((${agentRuns.details} -> 'usage' ->> 'inputTokens')::numeric, 0)`;
const outputTokens = sql`coalesce((${agentRuns.details} -> 'usage' ->> 'outputTokens')::numeric, 0)`;
/** `YYYY-MM-DD` of the UTC Monday starting the week of a timestamp column. */
const weekOf = (column: SQLWrapper) =>
  sql`to_char(date_trunc('week', ${column} at time zone 'UTC'), 'YYYY-MM-DD')`;
const isReview = sql`${agentRuns.kind} = 'review' and ${agentRuns.status} = 'succeeded'`;

/** Company KPIs for super-admins: user and installation growth, activity and LLM spend. */
export class CompanyMetrics extends Context.Service<
  CompanyMetrics,
  { snapshot(): Effect.Effect<CompanySnapshot, DbError> }
>()("@cucabot/insights/CompanyMetrics") {
  static readonly layer = Layer.effect(
    CompanyMetrics,
    Effect.gen(function* () {
      const db = yield* Db;
      const rows = <Row extends Record<string, unknown>>(query: SQL) =>
        db.execute<Row>(query, "objects").pipe(Effect.mapError(dbError));

      const snapshot = Effect.fn("CompanyMetrics.snapshot")(function* () {
        const now = yield* Clock.currentTimeMillis;
        const current = new Date(now - COMPANY_WINDOW_DAYS * DAY).toISOString();
        const previous = new Date(now - 2 * COMPANY_WINDOW_DAYS * DAY).toISOString();
        const day = new Date(now - DAY).toISOString();
        const week = new Date(now - 7 * DAY).toISOString();
        // Always inside the two windows: a month started at most 31 days ago.
        const month = monthStart(now).toISOString();
        const weeks = weekKeys(now, COMPANY_WEEKS);
        const firstWeek = `${weeks[0] ?? ""}T00:00:00.000Z`;

        const [
          [people],
          [active],
          [tenants],
          [footprint],
          [activity],
          [quality],
          weeklyUsers,
          weeklyInstallations,
          weeklyRuns,
          top,
        ] = yield* Effect.all(
          [
            rows<{ total: unknown; cur: unknown; prev: unknown; before: unknown }>(
              sql`select count(*) as total,
                  count(*) filter (where ${user.createdAt} >= ${current}) as cur,
                  count(*) filter (where ${user.createdAt} >= ${previous} and ${user.createdAt} < ${current}) as prev,
                  count(*) filter (where ${user.createdAt} < ${firstWeek}) as before
                from ${user}`,
            ),
            rows<{ d1: unknown; d7: unknown; d30: unknown }>(
              sql`select count(distinct ${session.userId}) filter (where ${session.updatedAt} >= ${day}) as d1,
                  count(distinct ${session.userId}) filter (where ${session.updatedAt} >= ${week}) as d7,
                  count(distinct ${session.userId}) as d30
                from ${session}
                where ${session.updatedAt} >= ${current}`,
            ),
            rows<{
              total: unknown;
              orgs: unknown;
              suspended: unknown;
              cur: unknown;
              prev: unknown;
              before: unknown;
            }>(
              sql`select count(*) as total,
                  count(*) filter (where ${installations.accountType} = 'Organization') as orgs,
                  count(*) filter (where ${installations.suspended}) as suspended,
                  count(*) filter (where ${installations.createdAt} >= ${current}) as cur,
                  count(*) filter (where ${installations.createdAt} >= ${previous} and ${installations.createdAt} < ${current}) as prev,
                  count(*) filter (where ${installations.createdAt} < ${firstWeek}) as before
                from ${installations}`,
            ),
            rows<{ members: unknown; repos: unknown; enabled: unknown; indexed: unknown }>(
              sql`select (select count(*) from ${installationMembers}) as members,
                  count(*) as repos,
                  count(*) filter (where ${repositories.enabled}) as enabled,
                  count(*) filter (where ${repositories.indexedAt} is not null) as indexed
                from ${repositories}`,
            ),
            rows<{
              active_cur: unknown;
              active_prev: unknown;
              reviews_cur: unknown;
              reviews_prev: unknown;
              runs_cur: unknown;
              succeeded_cur: unknown;
              failed_cur: unknown;
              review_ms: unknown;
              input_cur: unknown;
              output_cur: unknown;
              cost_cur: unknown;
              cost_prev: unknown;
              cost_month: unknown;
            }>(
              sql`select
                  count(distinct ${agentRuns.installationId}) filter (where ${agentRuns.createdAt} >= ${current}) as active_cur,
                  count(distinct ${agentRuns.installationId}) filter (where ${agentRuns.createdAt} < ${current}) as active_prev,
                  count(*) filter (where ${isReview} and ${agentRuns.createdAt} >= ${current}) as reviews_cur,
                  count(*) filter (where ${isReview} and ${agentRuns.createdAt} < ${current}) as reviews_prev,
                  count(*) filter (where ${agentRuns.createdAt} >= ${current}) as runs_cur,
                  count(*) filter (where ${agentRuns.status} = 'succeeded' and ${agentRuns.createdAt} >= ${current}) as succeeded_cur,
                  count(*) filter (where ${agentRuns.status} = 'failed' and ${agentRuns.createdAt} >= ${current}) as failed_cur,
                  avg(${agentRuns.durationMillis}) filter (where ${isReview} and ${agentRuns.createdAt} >= ${current}) as review_ms,
                  sum(${inputTokens}) filter (where ${agentRuns.createdAt} >= ${current}) as input_cur,
                  sum(${outputTokens}) filter (where ${agentRuns.createdAt} >= ${current}) as output_cur,
                  sum(${usd}) filter (where ${agentRuns.createdAt} >= ${current}) as cost_cur,
                  sum(${usd}) filter (where ${agentRuns.createdAt} < ${current}) as cost_prev,
                  sum(${usd}) filter (where ${agentRuns.createdAt} >= ${month}) as cost_month
                from ${agentRuns}
                where ${agentRuns.createdAt} >= ${previous}`,
            ),
            rows<{ prs: unknown; raised: unknown; acted: unknown; dismissed: unknown }>(
              sql`select
                  (select count(*) from ${pullRequests} where ${pullRequests.firstReviewAt} >= ${current}) as prs,
                  count(*) as raised,
                  count(*) filter (where ${findings.status} in ('fixed', 'resolved')) as acted,
                  count(*) filter (where ${findings.status} = 'dismissed') as dismissed
                from ${findings}
                where ${findings.createdAt} >= ${current}`,
            ),
            rows<{ week: string; count: unknown }>(
              sql`select ${weekOf(user.createdAt)} as week, count(*) as count
                from ${user}
                where ${user.createdAt} >= ${firstWeek}
                group by 1`,
            ),
            rows<{ week: string; count: unknown }>(
              sql`select ${weekOf(installations.createdAt)} as week, count(*) as count
                from ${installations}
                where ${installations.createdAt} >= ${firstWeek}
                group by 1`,
            ),
            rows<{ week: string; reviews: unknown; runs: unknown; active: unknown; cost: unknown }>(
              sql`select ${weekOf(agentRuns.createdAt)} as week,
                  count(*) filter (where ${isReview}) as reviews,
                  count(*) as runs,
                  count(distinct ${agentRuns.installationId}) as active,
                  sum(${usd}) as cost
                from ${agentRuns}
                where ${agentRuns.createdAt} >= ${firstWeek}
                group by 1`,
            ),
            rows<{
              id: unknown;
              login: string;
              plan: unknown;
              reviews: unknown;
              runs: unknown;
              cost: unknown;
              last: unknown;
            }>(
              sql`select ${installations.id} as id,
                  ${installations.accountLogin} as login,
                  case
                    when ${installationBilling.planOverride} is not null
                      and (${installationBilling.overrideExpiresAt} is null or ${installationBilling.overrideExpiresAt} > now())
                      then ${installationBilling.planOverride}
                    when ${installationBilling.status} in ('active', 'trialing', 'past_due')
                      then ${installationBilling.plan}
                    else 'free'
                  end as plan,
                  count(*) filter (where ${isReview}) as reviews,
                  count(*) as runs,
                  sum(${usd}) as cost,
                  max(${agentRuns.createdAt}) as last
                from ${agentRuns}
                inner join ${installations} on ${installations.id} = ${agentRuns.installationId}
                left join ${installationBilling} on ${installationBilling.installationId} = ${installations.id}
                where ${agentRuns.createdAt} >= ${current}
                group by 1, 2, 3
                order by runs desc, cost desc
                limit ${TOP_INSTALLATIONS}`,
            ),
          ],
          { concurrency: 4 },
        );

        const users = {
          total: num(people?.total),
          new30d: num(people?.cur),
          newPrev30d: num(people?.prev),
        };
        const installs = {
          total: num(tenants?.total),
          organizations: num(tenants?.orgs),
          new30d: num(tenants?.cur),
          newPrev30d: num(tenants?.prev),
        };
        const active30d = num(active?.d30);
        const activeInstalls = num(activity?.active_cur);
        const activePrevInstalls = num(activity?.active_prev);
        const members = num(footprint?.members);
        const reviews30d = num(activity?.reviews_cur);
        const reviewsPrev30d = num(activity?.reviews_prev);
        const succeeded = num(activity?.succeeded_cur);
        const failed = num(activity?.failed_cur);
        const cost30d = money(activity?.cost_cur);
        const costPrev30d = money(activity?.cost_prev);
        const acted = num(quality?.acted);
        const reviewMs = activity?.review_ms;

        return {
          generatedAt: new Date(now).toISOString(),
          windowDays: COMPANY_WINDOW_DAYS,
          users: {
            ...users,
            newGrowth: growthRate(users.new30d, users.newPrev30d),
            active1d: num(active?.d1),
            active7d: num(active?.d7),
            active30d,
            stickiness: ratioOrNull(num(active?.d1), active30d),
          },
          installations: {
            ...installs,
            personal: installs.total - installs.organizations,
            suspended: num(tenants?.suspended),
            newGrowth: growthRate(installs.new30d, installs.newPrev30d),
            active30d: activeInstalls,
            activePrev30d: activePrevInstalls,
            activeGrowth: growthRate(activeInstalls, activePrevInstalls),
            activationRate: ratioOrNull(activeInstalls, installs.total),
            members,
            avgMembers: ratioOrNull(members, installs.total),
            repositories: num(footprint?.repos),
            enabledRepositories: num(footprint?.enabled),
            indexedRepositories: num(footprint?.indexed),
          },
          usage: {
            reviews30d,
            reviewsPrev30d,
            reviewsGrowth: growthRate(reviews30d, reviewsPrev30d),
            pullRequestsReviewed30d: num(quality?.prs),
            findings30d: num(quality?.raised),
            findingsActedOn30d: acted,
            actedOnRate: ratioOrNull(acted, acted + num(quality?.dismissed)),
            agentRuns30d: num(activity?.runs_cur),
            failedRuns30d: failed,
            failureRate: ratioOrNull(failed, succeeded + failed),
            avgReviewSeconds:
              reviewMs === null || reviewMs === undefined
                ? null
                : Math.round(num(reviewMs) / 100) / 10,
            inputTokens30d: num(activity?.input_cur),
            outputTokens30d: num(activity?.output_cur),
            llmCost30dUsd: cost30d,
            llmCostPrev30dUsd: costPrev30d,
            llmCostGrowth: growthRate(cost30d, costPrev30d),
            llmCostMonthUsd: money(activity?.cost_month),
            costPerReviewUsd:
              reviews30d === 0 ? null : Math.round((cost30d / reviews30d) * 10_000) / 10_000,
          },
          weekly: buildWeeklySeries(
            weeks,
            { users: num(people?.before), installations: num(tenants?.before) },
            new Map(weeklyUsers.map((row) => [row.week, num(row.count)])),
            new Map(weeklyInstallations.map((row) => [row.week, num(row.count)])),
            new Map(
              weeklyRuns.map((row) => [
                row.week,
                {
                  week: row.week,
                  reviews: num(row.reviews),
                  runs: num(row.runs),
                  active: num(row.active),
                  cost: num(row.cost),
                },
              ]),
            ),
          ),
          topInstallations: top.map((row) => ({
            installationId: num(row.id),
            accountLogin: row.login,
            plan: asTier(row.plan),
            reviews30d: num(row.reviews),
            agentRuns30d: num(row.runs),
            llmCost30dUsd: money(row.cost),
            lastActiveAt:
              row.last instanceof Date
                ? row.last.toISOString()
                : typeof row.last === "string"
                  ? new Date(row.last).toISOString()
                  : null,
          })),
        } satisfies CompanySnapshot;
      });

      return CompanyMetrics.of({ snapshot });
    }),
  );
}
