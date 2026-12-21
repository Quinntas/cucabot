import { AppConfig, isBillingEnabled } from "@cucabot/config";
import {
  BRAND,
  type AdminInstallationBillingView,
  type AdminRevenueMetrics,
  type BillingInterval,
  type BusinessCheckoutView,
  type CreateBusinessCheckoutInput,
  type InstallationBillingView,
  type PaidSelfServeTier,
  type PlanTier,
  type SetPlanOverrideInput,
  type SubscriptionStatus,
} from "@cucabot/contract";
import { InvalidInputError, NotFoundError } from "@cucabot/core";
import {
  billingWebhookEvents,
  Db,
  dbError,
  type DbError,
  installationBilling,
  installations,
} from "@cucabot/db";
import { asc, count, eq } from "drizzle-orm";
import { Clock, Context, Effect, Layer, Option } from "effect";
import {
  buildCatalogItems,
  businessProductMetadata,
  installationIdFromSubscription,
  planFromSubscription,
  externalCustomerIdFor,
  matchProductToPlan,
  parseExternalCustomerId,
  parsePolarMetadata,
  productIdFor,
  sanitizePartialFeatures,
  sanitizePartialLimits,
} from "./catalog.ts";
import { Entitlements } from "./Entitlements.ts";
import { BillingError, type BillingWebhookError, billingUrlFor } from "./errors.ts";
import { PolarClient, type PolarSubscription } from "./PolarClient.ts";
import { revenueSummary } from "./revenue.ts";

const normalizePolarStatus = (status: string, revoked: boolean): SubscriptionStatus => {
  if (revoked) {
    return "revoked";
  }
  switch (status) {
    case "trialing":
    case "active":
    case "past_due":
    case "canceled":
    case "unpaid":
      return status;
    default:
      return "free";
  }
};

const normalizeInterval = (interval: string | null | undefined): BillingInterval | null =>
  interval === "month" || interval === "year" ? interval : null;

const parseIsoDate = (value: string | null | undefined): Date | null => {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export interface WebhookResult {
  readonly handled: boolean;
  readonly duplicate: boolean;
  readonly eventType: string;
  readonly installationId: number | null;
}

export class Billing extends Context.Service<
  Billing,
  {
    getSummary(installationId: number): Effect.Effect<InstallationBillingView, DbError>;
    createCheckout(input: {
      readonly installationId: number;
      readonly tier: PaidSelfServeTier;
      readonly interval: BillingInterval;
      readonly customerEmail: string;
    }): Effect.Effect<{ readonly url: string }, BillingError | DbError | NotFoundError>;
    createPortalSession(
      installationId: number,
    ): Effect.Effect<{ readonly url: string }, BillingError | DbError | NotFoundError>;
    reconcileCheckout(
      installationId: number,
      checkoutId: string,
    ): Effect.Effect<InstallationBillingView, BillingError | DbError | InvalidInputError>;
    handleWebhook(
      rawBody: string,
      headers: Readonly<Record<string, string>>,
    ): Effect.Effect<WebhookResult, BillingWebhookError | BillingError | DbError>;
    listAdminInstallations(): Effect.Effect<ReadonlyArray<AdminInstallationBillingView>, DbError>;
    /** Super-admin: company revenue (MRR, paying installations, plan mix) from billing rows. */
    revenue(): Effect.Effect<AdminRevenueMetrics, DbError>;
    /**
     * Super-admin: creates a private Polar product for one installation's Business deal and a
     * permanent checkout link for it. The webhook then moves the installation to Business.
     */
    createBusinessCheckout(
      installationId: number,
      input: CreateBusinessCheckoutInput,
      operatorEmail: string,
    ): Effect.Effect<BusinessCheckoutView, BillingError | DbError | NotFoundError>;
    setOverride(
      installationId: number,
      input: SetPlanOverrideInput,
      operatorEmail: string,
    ): Effect.Effect<AdminInstallationBillingView, DbError | NotFoundError | InvalidInputError>;
    clearOverride(
      installationId: number,
      operatorEmail: string,
    ): Effect.Effect<AdminInstallationBillingView, DbError | NotFoundError>;
  }
>()("@cucabot/billing/Billing") {
  static readonly layer = Layer.effect(
    Billing,
    Effect.gen(function* () {
      const db = yield* Db;
      const appConfig = yield* AppConfig;
      const entitlements = yield* Entitlements;
      const polar = yield* PolarClient;

      const billingEnabled = isBillingEnabled(appConfig);
      const products = appConfig.billing?.products;
      const salesUrl = Option.getOrNull(appConfig.billing?.salesUrl ?? Option.none());

      const findInstallation = (installationId: number) =>
        db
          .select()
          .from(installations)
          .where(eq(installations.id, installationId))
          .limit(1)
          .pipe(
            Effect.map((rows) => Option.fromNullishOr(rows[0])),
            Effect.mapError(dbError),
          );

      const getSummary = (
        installationId: number,
      ): Effect.Effect<InstallationBillingView, DbError> =>
        Effect.gen(function* () {
          const data = yield* entitlements.get(installationId);
          return {
            installationId,
            billingMode: data.resolved.billingMode,
            basePlan: data.resolved.basePlan,
            effectivePlan: data.resolved.effectivePlan,
            status: data.resolved.status,
            billingInterval: data.resolved.billingInterval,
            cancelAtPeriodEnd: data.resolved.cancelAtPeriodEnd,
            currentPeriodStart: data.resolved.currentPeriodStart?.toISOString() ?? null,
            currentPeriodEnd: data.resolved.currentPeriodEnd?.toISOString() ?? null,
            hasPolarCustomer: data.resolved.hasPolarCustomer,
            overRepoLimit: data.overRepoLimit,
            features: data.resolved.features,
            limits: data.resolved.limits,
            usage: data.usage,
            override: data.resolved.override,
            salesUrl,
            catalog: [...buildCatalogItems(products)],
          } satisfies InstallationBillingView;
        });

      const resolveInstallationForSubscription = (
        subscription: PolarSubscription,
      ): Effect.Effect<number | null, DbError> =>
        Effect.gen(function* () {
          const fromMetadata = installationIdFromSubscription(subscription);
          if (fromMetadata !== null) {
            return fromMetadata;
          }
          const bySub = yield* db
            .select({ installationId: installationBilling.installationId })
            .from(installationBilling)
            .where(eq(installationBilling.polarSubscriptionId, subscription.id))
            .limit(1)
            .pipe(Effect.mapError(dbError));
          if (bySub[0] !== undefined) {
            return bySub[0].installationId;
          }
          const byCustomer = yield* db
            .select({ installationId: installationBilling.installationId })
            .from(installationBilling)
            .where(eq(installationBilling.polarCustomerId, subscription.customer_id))
            .limit(1)
            .pipe(Effect.mapError(dbError));
          return byCustomer[0]?.installationId ?? null;
        });

      const syncSubscription = (
        subscription: PolarSubscription,
        revoked: boolean,
        eventTimestamp?: Date,
      ): Effect.Effect<number | null, DbError> =>
        Effect.gen(function* () {
          const installationId = yield* resolveInstallationForSubscription(subscription);
          if (installationId === null) {
            yield* Effect.logWarning(
              `Polar subscription ${subscription.id} could not be matched to an installation`,
            );
            return null;
          }

          const installation = yield* findInstallation(installationId);
          if (Option.isNone(installation)) {
            yield* Effect.logWarning(
              `Polar subscription ${subscription.id} references unknown installation ${installationId}`,
            );
            return null;
          }

          const existingRows = yield* db
            .select()
            .from(installationBilling)
            .where(eq(installationBilling.installationId, installationId))
            .limit(1)
            .pipe(Effect.mapError(dbError));
          const existing = existingRows[0];

          const effectiveTimestamp =
            eventTimestamp ??
            parseIsoDate(subscription.modified_at) ??
            parseIsoDate(subscription.created_at) ??
            new Date();

          if (
            existing?.lastPolarEventAt !== null &&
            existing?.lastPolarEventAt !== undefined &&
            existing.polarSubscriptionId === subscription.id &&
            effectiveTimestamp.getTime() < existing.lastPolarEventAt.getTime()
          ) {
            return installationId;
          }

          const plan = planFromSubscription(subscription, products, existing?.plan);
          const tier: PlanTier = plan.tier;
          const matchedProduct = matchProductToPlan(products, subscription.product_id);
          const interval =
            normalizeInterval(subscription.recurring_interval) ??
            matchedProduct?.interval ??
            existing?.billingInterval ??
            null;
          const status = normalizePolarStatus(subscription.status, revoked);

          const mergedPolarFeatures = plan.features;
          const mergedPolarLimits = plan.limits;

          const currentPeriodStart = parseIsoDate(subscription.current_period_start);
          const currentPeriodEnd = parseIsoDate(subscription.current_period_end);

          yield* db
            .insert(installationBilling)
            .values({
              installationId,
              plan: tier,
              billingInterval: interval,
              status,
              polarCustomerId: subscription.customer_id,
              polarSubscriptionId: subscription.id,
              polarProductId: subscription.product_id,
              currentPeriodStart,
              currentPeriodEnd,
              cancelAtPeriodEnd: subscription.cancel_at_period_end,
              polarMetadataFeatures: mergedPolarFeatures,
              polarMetadataLimits: mergedPolarLimits,
              lastPolarEventAt: effectiveTimestamp,
            })
            .onConflictDoUpdate({
              target: installationBilling.installationId,
              set: {
                plan: tier,
                billingInterval: interval,
                status,
                polarCustomerId: subscription.customer_id,
                polarSubscriptionId: subscription.id,
                polarProductId: subscription.product_id,
                currentPeriodStart,
                currentPeriodEnd,
                cancelAtPeriodEnd: subscription.cancel_at_period_end,
                polarMetadataFeatures: mergedPolarFeatures,
                polarMetadataLimits: mergedPolarLimits,
                lastPolarEventAt: effectiveTimestamp,
              },
            })
            .pipe(Effect.asVoid, Effect.mapError(dbError));

          return installationId;
        });

      const createCheckout = (input: {
        readonly installationId: number;
        readonly tier: PaidSelfServeTier;
        readonly interval: BillingInterval;
        readonly customerEmail: string;
      }) =>
        Effect.gen(function* () {
          if (!billingEnabled) {
            return yield* new BillingError({
              message: "Billing is disabled in self-hosted mode.",
            });
          }
          const installation = yield* findInstallation(input.installationId);
          if (Option.isNone(installation)) {
            return yield* new NotFoundError({
              entity: "installation",
              id: String(input.installationId),
            });
          }
          const product = productIdFor(products, input.tier, input.interval);
          if (Option.isNone(product)) {
            return yield* new BillingError({
              message: `No Polar product configured for ${input.tier} (${input.interval}).`,
            });
          }
          const baseUrl = billingUrlFor(appConfig.publicUrl, input.installationId);
          return yield* polar.createCheckout({
            productId: product.value,
            externalCustomerId: externalCustomerIdFor(input.installationId),
            customerEmail: input.customerEmail,
            customerName: installation.value.accountLogin,
            installationId: input.installationId,
            successUrl: `${baseUrl}?checkout=success&checkout_id={CHECKOUT_ID}`,
            returnUrl: baseUrl,
          });
        });

      const createPortalSession = (installationId: number) =>
        Effect.gen(function* () {
          if (!billingEnabled) {
            return yield* new BillingError({
              message: "Billing is disabled in self-hosted mode.",
            });
          }
          const installation = yield* findInstallation(installationId);
          if (Option.isNone(installation)) {
            return yield* new NotFoundError({
              entity: "installation",
              id: String(installationId),
            });
          }
          const rows = yield* db
            .select({ polarCustomerId: installationBilling.polarCustomerId })
            .from(installationBilling)
            .where(eq(installationBilling.installationId, installationId))
            .limit(1)
            .pipe(Effect.mapError(dbError));
          const polarCustomerId = rows[0]?.polarCustomerId ?? null;
          return yield* polar.createPortalSession({
            polarCustomerId,
            externalCustomerId: externalCustomerIdFor(installationId),
            returnUrl: billingUrlFor(appConfig.publicUrl, installationId),
          });
        });

      const reconcileCheckout = (installationId: number, checkoutId: string) =>
        Effect.gen(function* () {
          if (!billingEnabled) {
            return yield* getSummary(installationId);
          }
          const checkout = yield* polar.getCheckout(checkoutId);
          const meta = parsePolarMetadata(checkout.metadata);
          const extId = parseExternalCustomerId(checkout.external_customer_id);
          const checkoutInstId = meta.installationId ?? extId;
          if (checkoutInstId !== installationId) {
            return yield* new InvalidInputError({
              message: "Checkout session does not belong to this installation.",
            });
          }
          if (checkout.subscription_id !== null && checkout.subscription_id !== undefined) {
            const subscription = yield* polar.getSubscription(checkout.subscription_id);
            yield* syncSubscription(subscription, false);
          }
          return yield* getSummary(installationId);
        });

      const handleWebhook = (
        rawBody: string,
        headers: Readonly<Record<string, string>>,
      ): Effect.Effect<WebhookResult, BillingWebhookError | BillingError | DbError> =>
        Effect.gen(function* () {
          const event = yield* polar.verifyWebhook(rawBody, headers);
          const webhookId = headers["webhook-id"]?.trim() ?? "";
          if (webhookId !== "") {
            const inserted = yield* db
              .insert(billingWebhookEvents)
              .values({ webhookId, eventType: event.type })
              .onConflictDoNothing()
              .returning({ webhookId: billingWebhookEvents.webhookId })
              .pipe(Effect.mapError(dbError));
            if (inserted.length === 0) {
              return {
                handled: false,
                duplicate: true,
                eventType: event.type,
                installationId: null,
              };
            }
          }

          const eventTime = parseIsoDate(event.timestamp) ?? new Date();
          let installationId: number | null = null;
          let handled = false;

          if (
            event.type === "subscription.created" ||
            event.type === "subscription.updated" ||
            event.type === "subscription.active" ||
            event.type === "subscription.canceled" ||
            event.type === "subscription.uncanceled" ||
            event.type === "subscription.past_due" ||
            event.type === "subscription.cycled" ||
            event.type === "subscription.paused" ||
            event.type === "subscription.resumed" ||
            event.type === "subscription.migrated"
          ) {
            installationId = yield* syncSubscription(event.data, false, eventTime);
            handled = true;
          } else if (event.type === "subscription.revoked") {
            installationId = yield* syncSubscription(event.data, true, eventTime);
            handled = true;
          } else if (event.type === "order.paid") {
            const subId = event.data.subscription_id;
            if (subId !== null && subId !== undefined) {
              const sub = yield* polar.getSubscription(subId);
              installationId = yield* syncSubscription(sub, false, eventTime);
              handled = true;
            }
          }

          if (webhookId !== "" && installationId !== null) {
            yield* db
              .update(billingWebhookEvents)
              .set({ installationId })
              .where(eq(billingWebhookEvents.webhookId, webhookId))
              .pipe(Effect.asVoid, Effect.ignore);
          }

          return { handled, duplicate: false, eventType: event.type, installationId };
        });

      const toAdminView = (
        installation: typeof installations.$inferSelect,
      ): Effect.Effect<AdminInstallationBillingView, DbError> =>
        Effect.gen(function* () {
          const data = yield* entitlements.get(installation.id);
          return {
            installationId: installation.id,
            accountLogin: installation.accountLogin,
            accountType: installation.accountType,
            suspended: installation.suspended,
            basePlan: data.resolved.basePlan,
            effectivePlan: data.resolved.effectivePlan,
            status: data.resolved.status,
            billingInterval: data.resolved.billingInterval,
            polarCustomerId: data.row?.polarCustomerId ?? null,
            polarSubscriptionId: data.row?.polarSubscriptionId ?? null,
            polarSubscriptionUrl:
              data.row?.polarSubscriptionId === null || data.row?.polarSubscriptionId === undefined
                ? null
                : Option.getOrNull(
                    yield* polar.subscriptionDashboardUrl(data.row.polarSubscriptionId),
                  ),
            currentPeriodEnd: data.resolved.currentPeriodEnd?.toISOString() ?? null,
            cancelAtPeriodEnd: data.resolved.cancelAtPeriodEnd,
            override: data.resolved.override,
            limits: data.resolved.limits,
            features: data.resolved.features,
            usage: data.usage,
          } satisfies AdminInstallationBillingView;
        });

      const listAdminInstallations = () =>
        Effect.gen(function* () {
          const rows = yield* db
            .select()
            .from(installations)
            .orderBy(asc(installations.accountLogin))
            .pipe(Effect.mapError(dbError));
          return yield* Effect.forEach(rows, toAdminView, { concurrency: 4 });
        });

      const revenue = () =>
        Effect.gen(function* () {
          const [rows, totals] = yield* Effect.all(
            [
              db.select().from(installationBilling),
              db.select({ total: count() }).from(installations),
            ],
            { concurrency: 2 },
          ).pipe(Effect.mapError(dbError));
          const now = new Date(yield* Clock.currentTimeMillis);
          return revenueSummary(rows, totals[0]?.total ?? 0, now, billingEnabled);
        });

      const createBusinessCheckout = (
        installationId: number,
        input: CreateBusinessCheckoutInput,
        operatorEmail: string,
      ) =>
        Effect.gen(function* () {
          if (!billingEnabled) {
            return yield* new BillingError({
              message: "Billing is disabled in self-hosted mode.",
            });
          }
          const installation = yield* findInstallation(installationId);
          if (Option.isNone(installation)) {
            return yield* new NotFoundError({ entity: "installation", id: String(installationId) });
          }
          const login = installation.value.accountLogin;
          const metadata = businessProductMetadata(
            installationId,
            sanitizePartialLimits(input.limits),
          );
          const product = yield* polar.createPrivateProduct({
            name: `${BRAND.displayName} Business – ${login}`,
            description: `${BRAND.displayName} Business for ${login} (installation #${installationId}).`,
            priceCents: input.priceCents,
            interval: input.interval,
            trialDays: input.trialDays,
            metadata,
          });
          const baseUrl = billingUrlFor(appConfig.publicUrl, installationId);
          const link = yield* polar.createCheckoutLink({
            productId: product.id,
            label: `Business – ${login}`,
            metadata: { installationId: String(installationId) },
            successUrl: `${baseUrl}?checkout=success&checkout_id={CHECKOUT_ID}`,
            returnUrl: baseUrl,
          });
          yield* Effect.logInfo(
            `${operatorEmail} created Business checkout ${link.id} (product ${product.id}) for installation ${installationId}`,
          );
          return { url: link.url, productId: product.id, productName: product.name };
        });

      const setOverride = (
        installationId: number,
        input: SetPlanOverrideInput,
        operatorEmail: string,
      ) =>
        Effect.gen(function* () {
          const installation = yield* findInstallation(installationId);
          if (Option.isNone(installation)) {
            return yield* new NotFoundError({
              entity: "installation",
              id: String(installationId),
            });
          }

          let expiresAt: Date | null | undefined = undefined;
          if (input.expiresAt !== undefined) {
            if (input.expiresAt === null || input.expiresAt === "") {
              expiresAt = null;
            } else {
              const parsed = parseIsoDate(input.expiresAt);
              if (parsed === null) {
                return yield* new InvalidInputError({
                  message: "override expiresAt must be a valid ISO-8601 timestamp",
                });
              }
              expiresAt = parsed;
            }
          }

          const customFeatures =
            input.customFeatures === undefined
              ? undefined
              : sanitizePartialFeatures(input.customFeatures);
          const customLimits =
            input.customLimits === undefined
              ? undefined
              : sanitizePartialLimits(input.customLimits);

          yield* db
            .insert(installationBilling)
            .values({
              installationId,
              planOverride: input.planOverride ?? null,
              customFeatures: customFeatures ?? {},
              customLimits: customLimits ?? {},
              overrideNote: input.note ?? null,
              overrideExpiresAt: expiresAt ?? null,
              overrideUpdatedBy: operatorEmail,
            })
            .onConflictDoUpdate({
              target: installationBilling.installationId,
              set: {
                ...(input.planOverride === undefined ? {} : { planOverride: input.planOverride }),
                ...(customFeatures === undefined ? {} : { customFeatures }),
                ...(customLimits === undefined ? {} : { customLimits }),
                ...(input.note === undefined ? {} : { overrideNote: input.note }),
                ...(expiresAt === undefined ? {} : { overrideExpiresAt: expiresAt }),
                overrideUpdatedBy: operatorEmail,
              },
            })
            .pipe(Effect.asVoid, Effect.mapError(dbError));

          return yield* toAdminView(installation.value);
        });

      const clearOverride = (installationId: number, operatorEmail: string) =>
        Effect.gen(function* () {
          const installation = yield* findInstallation(installationId);
          if (Option.isNone(installation)) {
            return yield* new NotFoundError({
              entity: "installation",
              id: String(installationId),
            });
          }

          yield* db
            .update(installationBilling)
            .set({
              planOverride: null,
              customFeatures: {},
              customLimits: {},
              overrideNote: null,
              overrideExpiresAt: null,
              overrideUpdatedBy: operatorEmail,
            })
            .where(eq(installationBilling.installationId, installationId))
            .pipe(Effect.asVoid, Effect.mapError(dbError));

          return yield* toAdminView(installation.value);
        });

      return Billing.of({
        getSummary,
        createCheckout,
        createPortalSession,
        reconcileCheckout,
        handleWebhook,
        listAdminInstallations,
        revenue,
        createBusinessCheckout,
        setOverride,
        clearOverride,
      });
    }),
  );
}
