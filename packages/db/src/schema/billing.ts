import { bigint, boolean, index, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, timestampTz, updatedAt } from "./columns.ts";
import { installations } from "./tenancy.ts";

export type BillingPlanTier = "free" | "plus" | "pro" | "business";
export type BillingIntervalKind = "month" | "year";
export type BillingSubscriptionStatus =
  | "free"
  | "trialing"
  | "active"
  | "past_due"
  | "canceled"
  | "revoked"
  | "unpaid";

export type BillingFeatureOverrides = Readonly<Record<string, boolean>>;
export type BillingLimitOverrides = Readonly<Record<string, number | null>>;

export const installationBilling = pgTable(
  "installation_billing",
  {
    installationId: bigint("installation_id", { mode: "number" })
      .primaryKey()
      .references(() => installations.id, { onDelete: "cascade" }),
    plan: text("plan").$type<BillingPlanTier>().notNull().default("free"),
    billingInterval: text("billing_interval").$type<BillingIntervalKind>(),
    status: text("status").$type<BillingSubscriptionStatus>().notNull().default("free"),
    polarCustomerId: text("polar_customer_id"),
    polarSubscriptionId: text("polar_subscription_id"),
    polarProductId: text("polar_product_id"),
    currentPeriodStart: timestampTz("current_period_start"),
    currentPeriodEnd: timestampTz("current_period_end"),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    polarMetadataFeatures: jsonb("polar_metadata_features")
      .$type<BillingFeatureOverrides>()
      .notNull()
      .default({}),
    polarMetadataLimits: jsonb("polar_metadata_limits")
      .$type<BillingLimitOverrides>()
      .notNull()
      .default({}),
    planOverride: text("plan_override").$type<BillingPlanTier>(),
    customFeatures: jsonb("custom_features").$type<BillingFeatureOverrides>().notNull().default({}),
    customLimits: jsonb("custom_limits").$type<BillingLimitOverrides>().notNull().default({}),
    overrideNote: text("override_note"),
    overrideExpiresAt: timestampTz("override_expires_at"),
    overrideUpdatedBy: text("override_updated_by"),
    lastPolarEventAt: timestampTz("last_polar_event_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("installation_billing_polar_customer_idx").on(table.polarCustomerId),
    uniqueIndex("installation_billing_polar_subscription_idx").on(table.polarSubscriptionId),
  ],
);

export const billingWebhookEvents = pgTable("billing_webhook_events", {
  webhookId: text("webhook_id").primaryKey(),
  eventType: text("event_type").notNull(),
  installationId: bigint("installation_id", { mode: "number" }),
  receivedAt: createdAt(),
});
