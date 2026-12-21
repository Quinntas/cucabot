import { Auth } from "@cucabot/auth";
import { Billing } from "@cucabot/billing";
import { AppConfig, isSuperAdmin } from "@cucabot/config";
import {
  type AdminMetricsView,
  type AdminRevenueMetrics,
  CreateBusinessCheckoutInput,
  CreateCheckoutInput,
  ReconcileCheckoutInput,
  SetPlanOverrideInput,
} from "@cucabot/contract";
import { ForbiddenError } from "@cucabot/core";
import {
  CompanyMetrics,
  type CompanySnapshot,
  type HealthReport,
  type MetricsSnapshot,
  Operations,
} from "@cucabot/insights";
import { Tenancy } from "@cucabot/tenancy";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";
import { currentUser } from "./auth.ts";
import { respond } from "./respond.ts";

const InstallationParams = Schema.Struct({ id: Schema.NumberFromString });
const body = <A>(schema: Schema.Codec<A, unknown>) => HttpServerRequest.schemaBodyJson(schema);

/** Pure: the super-admin metrics page's view from company, revenue and operations data. */
export const adminMetricsView = (
  company: CompanySnapshot,
  revenue: AdminRevenueMetrics,
  health: HealthReport,
  ops: MetricsSnapshot,
): AdminMetricsView => ({
  ...company,
  revenue,
  // Self-hosted installations all run on Business.
  topInstallations: company.topInstallations.map((row) =>
    revenue.billingEnabled ? row : { ...row, plan: "business" },
  ),
  service: {
    status: health.status,
    databaseLatencyMs: health.checks.database.latencyMs,
    queueReady: health.checks.queue.ready,
    queueRunning: health.checks.queue.running,
    oldestReadySeconds: health.checks.queue.oldestReadySeconds,
    failedJobs24h: ops.jobs.reduce((sum, job) => sum + job.failed24h, 0),
    runs24h: ops.runs24h.reduce((sum, run) => sum + run.succeeded + run.failed + run.skipped, 0),
    failedRuns24h: ops.runs24h.reduce((sum, run) => sum + run.failed, 0),
    llmErrors24h: ops.llmErrors24h,
  },
});

/** Billing routes for installations, plus the super-admin console: plan overrides and metrics. */
export const BillingRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const appConfig = yield* AppConfig;
    const auth = yield* Auth;
    const tenancy = yield* Tenancy;
    const billing = yield* Billing;
    const company = yield* CompanyMetrics;
    const operations = yield* Operations;

    const user = currentUser(auth);

    const authorize = (role?: "admin") =>
      Effect.gen(function* () {
        const session = yield* user;
        const params = yield* HttpRouter.schemaPathParams(InstallationParams);
        yield* tenancy.requireMember(session.userId, params.id, role);
        return { session, params };
      });

    const requireSuperAdmin = Effect.gen(function* () {
      const session = yield* user;
      if (!isSuperAdmin(appConfig, session.email)) {
        return yield* new ForbiddenError({ message: "Super-admin access required" });
      }
      return session;
    });

    // ── Installation Billing ──────────────────────────────────────────────

    yield* router.add(
      "GET",
      "/api/installations/:id/billing",
      respond(authorize().pipe(Effect.flatMap(({ params }) => billing.getSummary(params.id)))),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/billing/checkout",
      respond(
        Effect.gen(function* () {
          const { params, session } = yield* authorize("admin");
          const input = yield* body(CreateCheckoutInput);
          return yield* billing.createCheckout({
            installationId: params.id,
            tier: input.tier,
            interval: input.interval,
            customerEmail: session.email,
          });
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/billing/portal",
      respond(
        authorize("admin").pipe(
          Effect.flatMap(({ params }) => billing.createPortalSession(params.id)),
        ),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/billing/reconcile",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize("admin");
          const input = yield* body(ReconcileCheckoutInput);
          return yield* billing.reconcileCheckout(params.id, input.checkoutId);
        }),
      ),
    );

    // ── Super-Admin Company Metrics ───────────────────────────────────────

    yield* router.add(
      "GET",
      "/api/admin/metrics",
      respond(
        Effect.gen(function* () {
          yield* requireSuperAdmin;
          const [snapshot, revenue, health, ops] = yield* Effect.all(
            [company.snapshot(), billing.revenue(), operations.health(), operations.metrics()],
            { concurrency: "unbounded" },
          );
          return adminMetricsView(snapshot, revenue, health, ops);
        }),
      ),
    );

    // ── Super-Admin Plan Overrides ────────────────────────────────────────

    yield* router.add(
      "GET",
      "/api/admin/installations",
      respond(requireSuperAdmin.pipe(Effect.andThen(billing.listAdminInstallations()))),
    );

    yield* router.add(
      "PUT",
      "/api/admin/installations/:id/plan",
      respond(
        Effect.gen(function* () {
          const session = yield* requireSuperAdmin;
          const params = yield* HttpRouter.schemaPathParams(InstallationParams);
          const input = yield* body(SetPlanOverrideInput);
          return yield* billing.setOverride(params.id, input, session.email);
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/admin/installations/:id/business-checkout",
      respond(
        Effect.gen(function* () {
          const session = yield* requireSuperAdmin;
          const params = yield* HttpRouter.schemaPathParams(InstallationParams);
          const input = yield* body(CreateBusinessCheckoutInput);
          return yield* billing.createBusinessCheckout(params.id, input, session.email);
        }),
      ),
    );

    yield* router.add(
      "DELETE",
      "/api/admin/installations/:id/plan",
      respond(
        Effect.gen(function* () {
          const session = yield* requireSuperAdmin;
          const params = yield* HttpRouter.schemaPathParams(InstallationParams);
          return yield* billing.clearOverride(params.id, session.email);
        }),
      ),
    );
  }),
);
