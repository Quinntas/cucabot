import { InvalidInputError, NotFoundError } from "@cucabot/core";
import type { HookDelivery } from "@cucabot/github";
import { monthStart, spendStatus } from "@cucabot/insights";
import { AUDIT_PAGE_MAX, decodeAuditCursor, encodeAuditCursor } from "@cucabot/tenancy";
import { Clock, Effect, Layer } from "effect";
import { HttpServerRequest } from "effect/http";
import { respond } from "../respond.ts";
import { AuditLogQuery, DeliveryParams, InstallationParams, makeApiContext } from "./shared.ts";

const AUDIT_PAGE_DEFAULT = 50;

/** Pure: a GitHub webhook delivery as the dashboard shows it. */
export const deliveryView = (delivery: HookDelivery) => ({
  id: delivery.id,
  guid: delivery.guid,
  deliveredAt: delivery.delivered_at,
  redelivery: delivery.redelivery,
  status: delivery.status,
  statusCode: delivery.status_code,
  ok: delivery.status_code >= 200 && delivery.status_code < 300,
  event: delivery.event,
  action: delivery.action,
  repositoryId: delivery.repository_id,
  durationSeconds: delivery.duration,
});

/** Operations for admins: audit log, webhook deliveries, and LLM spend. */
export const AdminRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const { router, tenancy, insights, github, authorize, audit, auditLog } = yield* makeApiContext;

    yield* router.add(
      "GET",
      "/api/installations/:id/audit-log",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams, "admin");
          const query = yield* HttpServerRequest.schemaSearchParams(AuditLogQuery);
          const limit = Math.min(AUDIT_PAGE_MAX, Math.max(1, query.limit ?? AUDIT_PAGE_DEFAULT));
          const before = query.before === undefined ? undefined : decodeAuditCursor(query.before);
          if (query.before !== undefined && before === undefined) {
            return yield* new InvalidInputError({
              message: "`before` must be the `nextBefore` value of the previous page",
            });
          }
          const entries = yield* auditLog.list(params.id, {
            limit,
            ...(before === undefined ? {} : { before }),
          });
          const last = entries.at(-1);
          return {
            entries: entries.map((entry) => ({
              id: entry.id,
              repoId: entry.repoId,
              actorName: entry.actorName,
              action: entry.action,
              target: entry.target,
              details: entry.details,
              createdAt: entry.createdAt.toISOString(),
            })),
            nextBefore:
              entries.length === limit && last !== undefined ? encodeAuditCursor(last) : null,
          };
        }),
      ),
    );

    /** The App's most recent deliveries, narrowed to this installation. */
    const installationDeliveries = (installationId: number) =>
      github.app
        .listHookDeliveries(100)
        .pipe(
          Effect.map((deliveries) =>
            deliveries.filter((delivery) => delivery.installation_id === installationId),
          ),
        );

    yield* router.add(
      "GET",
      "/api/installations/:id/webhook-deliveries",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams, "admin");
          return (yield* installationDeliveries(params.id)).map(deliveryView);
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/webhook-deliveries/:deliveryId/redeliver",
      respond(
        Effect.gen(function* () {
          const { session, params } = yield* authorize(DeliveryParams, "admin");
          // Only deliveries for this installation may be redelivered by its admins.
          const delivery = yield* github.app
            .getHookDelivery(params.deliveryId)
            .pipe(
              Effect.catchTag("GitHubError", () =>
                Effect.fail(
                  new NotFoundError({ entity: "delivery", id: String(params.deliveryId) }),
                ),
              ),
            );
          if (delivery.installation_id !== params.id) {
            return yield* new NotFoundError({
              entity: "delivery",
              id: String(params.deliveryId),
            });
          }
          yield* github.app.redeliverHookDelivery(params.deliveryId);
          yield* audit(session, {
            installationId: params.id,
            action: "webhook.redeliver",
            target: `${delivery.event}${delivery.action === null ? "" : `.${delivery.action}`}`,
            details: { deliveryId: delivery.id, guid: delivery.guid },
          });
          return { redelivered: true };
        }),
        202,
      ),
    );

    yield* router.add(
      "GET",
      "/api/installations/:id/spend",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams);
          const [settings, spent] = yield* Effect.all([
            tenancy.settings(params.id),
            insights.monthlySpend(params.id),
          ]);
          const since = monthStart(yield* Clock.currentTimeMillis).toISOString();
          return { ...spendStatus(spent, settings.spend), since };
        }),
      ),
    );
  }),
);
