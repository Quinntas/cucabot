import { PlanFeatureKey, PlanLimitKey, PlanTier, type PlanErrorPayload } from "@cucabot/contract";
import { Schema } from "effect";

export class PlanFeatureError extends Schema.TaggedError<PlanFeatureError>()("PlanFeatureError", {
  installationId: Schema.Number,
  feature: PlanFeatureKey,
  currentPlan: PlanTier,
  requiredPlan: PlanTier,
  message: Schema.String,
}) {}

export class PlanLimitError extends Schema.TaggedError<PlanLimitError>()("PlanLimitError", {
  installationId: Schema.Number,
  limit: PlanLimitKey,
  current: Schema.Number,
  allowed: Schema.Number,
  currentPlan: PlanTier,
  message: Schema.String,
}) {}

export class OverRepoLimitError extends Schema.TaggedError<OverRepoLimitError>()(
  "OverRepoLimitError",
  {
    installationId: Schema.Number,
    enabledRepos: Schema.Number,
    maxEnabledRepos: Schema.Number,
    currentPlan: PlanTier,
    message: Schema.String,
  },
) {}

export class BillingError extends Schema.TaggedError<BillingError>()("BillingError", {
  message: Schema.String,
}) {}

export class BillingWebhookError extends Schema.TaggedError<BillingWebhookError>()(
  "BillingWebhookError",
  {
    message: Schema.String,
  },
) {}

export type PlanGateError = PlanFeatureError | PlanLimitError | OverRepoLimitError;

export const billingUrlFor = (publicUrl: string, installationId: number): string =>
  `${publicUrl.replace(/\/+$/, "")}/${installationId}/billing`;

export const toPlanErrorPayload = (error: PlanGateError, publicUrl: string): PlanErrorPayload => {
  const billingUrl = billingUrlFor(publicUrl, error.installationId);
  switch (error._tag) {
    case "PlanFeatureError":
      return {
        error: error.message,
        code: "PLAN_FEATURE_LOCKED",
        currentPlan: error.currentPlan,
        requiredPlan: error.requiredPlan,
        feature: error.feature,
        billingUrl,
      };
    case "PlanLimitError":
      return {
        error: error.message,
        code: "PLAN_LIMIT_EXCEEDED",
        currentPlan: error.currentPlan,
        limit: error.limit,
        current: error.current,
        allowed: error.allowed,
        billingUrl,
      };
    case "OverRepoLimitError":
      return {
        error: error.message,
        code: "OVER_REPO_LIMIT",
        currentPlan: error.currentPlan,
        limit: "maxEnabledRepos",
        current: error.enabledRepos,
        allowed: error.maxEnabledRepos,
        billingUrl,
      };
  }
};
