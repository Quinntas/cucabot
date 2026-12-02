import { AppConfig } from "@cucabot/config";
import { createPolar, type models, type Polar, webhooks } from "@polar-sh/sdk/2026-10";
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { BillingError, BillingWebhookError } from "./errors.ts";

export type PolarCheckout = models.Checkout;
export type PolarSubscription = models.Subscription;
export type PolarWebhookEvent = Awaited<ReturnType<typeof webhooks.validateEvent>>;

export interface CreatePolarCheckoutInput {
  readonly productId: string;
  readonly externalCustomerId: string;
  readonly customerEmail: string;
  readonly customerName: string;
  readonly installationId: number;
  readonly successUrl: string;
  readonly returnUrl: string;
}

export interface CreatePolarPortalInput {
  readonly polarCustomerId: string | null;
  readonly externalCustomerId: string;
  readonly returnUrl: string;
}

const toBillingError = (prefix: string) => (cause: unknown) =>
  new BillingError({
    message: `${prefix}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

export class PolarClient extends Context.Service<
  PolarClient,
  {
    createCheckout(
      input: CreatePolarCheckoutInput,
    ): Effect.Effect<{ readonly url: string }, BillingError>;
    getCheckout(checkoutId: string): Effect.Effect<PolarCheckout, BillingError>;
    getSubscription(subscriptionId: string): Effect.Effect<PolarSubscription, BillingError>;
    createPortalSession(
      input: CreatePolarPortalInput,
    ): Effect.Effect<{ readonly url: string }, BillingError>;
    verifyWebhook(
      rawBody: string,
      headers: Readonly<Record<string, string>>,
    ): Effect.Effect<PolarWebhookEvent, BillingWebhookError>;
  }
>()("@cucabot/billing/PolarClient") {
  static readonly layer = Layer.effect(
    PolarClient,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const billing = config.billing;

      let cachedClient: Polar | null = null;
      const getClient = (): Effect.Effect<Polar, BillingError> =>
        Effect.gen(function* () {
          if (cachedClient !== null) {
            return cachedClient;
          }
          const token = billing?.polarAccessToken ?? Option.none();
          if (Option.isNone(token)) {
            return yield* new BillingError({
              message: "Polar billing is not configured (POLAR_ACCESS_TOKEN missing)",
            });
          }
          cachedClient = createPolar({
            accessToken: Redacted.value(token.value),
            environment: billing?.polarServer === "sandbox" ? "sandbox" : "production",
          });
          return cachedClient;
        });

      const createCheckout = (input: CreatePolarCheckoutInput) =>
        Effect.gen(function* () {
          const polar = yield* getClient();
          const checkout = yield* Effect.tryPromise({
            try: () =>
              polar.checkouts.create({
                products: [input.productId],
                external_customer_id: input.externalCustomerId,
                customer_email: input.customerEmail,
                customer_name: input.customerName,
                metadata: { installationId: String(input.installationId) },
                customer_metadata: { installationId: String(input.installationId) },
                success_url: input.successUrl,
                return_url: input.returnUrl,
              }),
            catch: toBillingError("Failed to create Polar checkout session"),
          });
          return { url: checkout.url };
        });

      const getCheckout = (checkoutId: string) =>
        Effect.gen(function* () {
          const polar = yield* getClient();
          return yield* Effect.tryPromise({
            try: () => polar.checkouts.get(checkoutId),
            catch: toBillingError("Failed to fetch Polar checkout"),
          });
        });

      const getSubscription = (subscriptionId: string) =>
        Effect.gen(function* () {
          const polar = yield* getClient();
          return yield* Effect.tryPromise({
            try: () => polar.subscriptions.get(subscriptionId),
            catch: toBillingError("Failed to fetch Polar subscription"),
          });
        });

      const createPortalSession = (input: CreatePolarPortalInput) =>
        Effect.gen(function* () {
          const polar = yield* getClient();
          const session = yield* Effect.tryPromise({
            try: () =>
              input.polarCustomerId !== null
                ? polar.customerSessions.create({
                    customer_id: input.polarCustomerId,
                    return_url: input.returnUrl,
                  })
                : polar.customerSessions.create({
                    external_customer_id: input.externalCustomerId,
                    return_url: input.returnUrl,
                  }),
            catch: toBillingError("Failed to create Polar customer portal session"),
          });
          return { url: session.customer_portal_url };
        });

      const verifyWebhook = (rawBody: string, headers: Readonly<Record<string, string>>) =>
        Effect.gen(function* () {
          const secret = billing?.polarWebhookSecret ?? Option.none();
          if (Option.isNone(secret)) {
            return yield* new BillingWebhookError({
              message: "Polar webhook secret is not configured",
            });
          }
          return yield* Effect.tryPromise({
            try: () => webhooks.validateEvent(rawBody, headers, Redacted.value(secret.value)),
            catch: (cause) =>
              new BillingWebhookError({
                message: cause instanceof Error ? cause.message : "Invalid Polar webhook signature",
              }),
          });
        });

      return PolarClient.of({
        createCheckout,
        getCheckout,
        getSubscription,
        createPortalSession,
        verifyWebhook,
      });
    }),
  );
}
