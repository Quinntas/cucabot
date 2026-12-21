import { Auth } from "@cucabot/auth";
import { Billing } from "@cucabot/billing";
import { AppConfig, isSuperAdmin } from "@cucabot/config";
import {
  CreateBusinessCheckoutInput,
  CreateCheckoutInput,
  ReconcileCheckoutInput,
  SetPlanOverrideInput,
} from "@cucabot/contract";
import { ForbiddenError } from "@cucabot/core";
import { Tenancy } from "@cucabot/tenancy";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";
import { currentUser } from "./auth.ts";
import { respond } from "./respond.ts";

const InstallationParams = Schema.Struct({ id: Schema.NumberFromString });
const body = <A>(schema: Schema.Codec<A, unknown>) => HttpServerRequest.schemaBodyJson(schema);

/** Billing routes for installations + super-admin custom plan overrides. */
export const BillingRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const appConfig = yield* AppConfig;
    const auth = yield* Auth;
    const tenancy = yield* Tenancy;
    const billing = yield* Billing;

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
