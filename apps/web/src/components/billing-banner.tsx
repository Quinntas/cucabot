import { isPlanError } from "@cucabot/client";
import type { InstallationBillingView, PlanTier } from "@cucabot/contract";
import { Alert, AlertDescription, AlertTitle } from "@cucabot/ui/components/alert";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import { Progress } from "@cucabot/ui/components/progress";
import { useMutation } from "@tanstack/react-query";
import { Link, useRouteContext } from "@tanstack/react-router";
import { AlertTriangle, CreditCard, Lock } from "lucide-react";
import { toast } from "sonner";

export const TIER_DISPLAY: Readonly<Record<PlanTier, string>> = {
  free: "Free",
  plus: "Plus",
  pro: "Pro",
  business: "Business",
};

export function PlanTierBadge({
  tier,
  selfHosted = false,
}: {
  readonly tier: PlanTier;
  readonly selfHosted?: boolean;
}) {
  if (selfHosted) {
    return (
      <Badge variant="outline" className="text-[11px]">
        Self-hosted
      </Badge>
    );
  }
  const variant = tier === "free" ? "secondary" : tier === "plus" ? "outline" : "default";
  return (
    <Badge variant={variant} className="text-[11px]">
      {TIER_DISPLAY[tier]}
    </Badge>
  );
}

export function FeatureLockBadge({
  installationId,
  requiredTier,
}: {
  readonly installationId: number;
  readonly requiredTier: PlanTier;
}) {
  return (
    <Link
      to="/$installationId/billing"
      params={{ installationId }}
      className="inline-flex items-center"
      onClick={(event) => event.stopPropagation()}
    >
      <Badge
        variant="outline"
        className="gap-1 text-[11px] text-muted-foreground hover:text-foreground"
      >
        <Lock className="size-3" />
        {TIER_DISPLAY[requiredTier]}
      </Badge>
    </Link>
  );
}

export function LimitMeter({
  label,
  used,
  limit,
  hint,
}: {
  readonly label: string;
  readonly used: number;
  readonly limit: number | null;
  readonly hint?: string | undefined;
}) {
  const over = limit !== null && used > limit;
  const atCap = limit !== null && used >= limit;
  const percent =
    limit === null ? 0 : limit === 0 ? 100 : Math.min(100, Math.round((used / limit) * 100));

  return (
    <div className="flex flex-col gap-1.5 rounded-lg border p-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        <span
          className={`font-mono text-xs tabular-nums ${
            over
              ? "font-semibold text-destructive"
              : atCap
                ? "font-semibold text-amber-600 dark:text-amber-400"
                : ""
          }`}
        >
          {used.toLocaleString()} / {limit === null ? "Unlimited" : limit.toLocaleString()}
        </span>
      </div>
      {limit === null ? (
        <div className="h-2 rounded-full bg-muted/60" />
      ) : (
        <Progress value={percent} className="h-2" />
      )}
      {hint === undefined ? null : (
        <span className="text-[11px] text-muted-foreground">{hint}</span>
      )}
    </div>
  );
}

export function BillingStatusBanners({
  installationId,
  billing,
  isAdmin,
}: {
  readonly installationId: number;
  readonly billing: InstallationBillingView;
  readonly isAdmin: boolean;
}) {
  const { api } = useRouteContext({ from: "__root__" });
  const portal = useMutation({
    mutationFn: () => api.createBillingPortal(installationId),
    onSuccess: ({ url }) => {
      window.location.assign(url);
    },
    onError: (error) => toast.error(error.message),
  });

  if (billing.billingMode === "self_hosted") {
    return null;
  }

  const showPastDue = billing.status === "past_due";
  const showOverRepos = billing.overRepoLimit;
  if (!showPastDue && !showOverRepos) {
    return null;
  }

  return (
    <div className="flex flex-col gap-2 px-6 pt-4">
      {showPastDue ? (
        <Alert variant="destructive">
          <CreditCard className="size-4" />
          <AlertTitle>Payment past due</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>
              Your latest Polar payment failed. Paid features remain active during the retry window
              — update your payment method to avoid downgrading to Free.
            </span>
            {isAdmin && billing.hasPolarCustomer ? (
              <Button
                size="sm"
                variant="outline"
                disabled={portal.isPending}
                onClick={() => portal.mutate()}
              >
                Update payment method
              </Button>
            ) : (
              <Button size="sm" variant="outline" asChild>
                <Link to="/$installationId/billing" params={{ installationId }}>
                  View billing
                </Link>
              </Button>
            )}
          </AlertDescription>
        </Alert>
      ) : null}
      {showOverRepos ? (
        <Alert variant="destructive">
          <AlertTriangle className="size-4" />
          <AlertTitle>Repository limit exceeded</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {billing.usage.enabledRepos} repositories are enabled, but the{" "}
              {TIER_DISPLAY[billing.effectivePlan]} plan allows{" "}
              {billing.limits.maxEnabledRepos ?? 0}. Disable excess repositories or upgrade to
              resume pull request reviews.
            </span>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" asChild>
                <Link to="/$installationId/repositories" params={{ installationId }}>
                  Manage repositories
                </Link>
              </Button>
              <Button size="sm" asChild>
                <Link to="/$installationId/billing" params={{ installationId }}>
                  Upgrade plan
                </Link>
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

export const toastPlanAwareError = (error: unknown) => {
  if (isPlanError(error)) {
    toast.error(error.message);
    return;
  }
  toast.error(error instanceof Error ? error.message : String(error));
};
