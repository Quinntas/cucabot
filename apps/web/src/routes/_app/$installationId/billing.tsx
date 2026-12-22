import { formatTimestamp, queryKeys } from "@cucabot/client";
import {
  type BillingInterval,
  BRAND,
  contactMailto,
  type PaidSelfServeTier,
  type PlanCatalogItem,
  type PlanFeatureKey,
  type PlanLimits,
} from "@cucabot/contract";
import { Alert, AlertDescription, AlertTitle } from "@cucabot/ui/components/alert";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import { Spinner } from "@cucabot/ui/components/spinner";
import { ToggleGroup, ToggleGroupItem } from "@cucabot/ui/components/toggle-group";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Check, CreditCard, ExternalLink, Mail, Server, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";
import { LimitMeter, PlanTierBadge, TIER_DISPLAY } from "#components/billing-banner";
import { Page, PageHeader } from "#components/page";

interface BillingSearch {
  readonly checkout?: string;
  readonly checkout_id?: string;
}

export const Route = createFileRoute("/_app/$installationId/billing")({
  validateSearch: (raw: Record<string, unknown>): BillingSearch => ({
    ...(typeof raw["checkout"] === "string" ? { checkout: raw["checkout"] } : {}),
    ...(typeof raw["checkout_id"] === "string" ? { checkout_id: raw["checkout_id"] } : {}),
  }),
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(context.queries.billing(params.installationId)),
  head: () => ({ meta: [{ title: "Billing & Plan · cucabot" }] }),
  component: BillingPage,
});

const HIGHLIGHT_FEATURES: ReadonlyArray<{ readonly key: PlanFeatureKey; readonly label: string }> =
  [
    { key: "reviewFixer", label: "Review Fixer (`fix this`)" },
    { key: "releaseNotes", label: "Release Notes generator" },
    { key: "threadAutoReply", label: "Auto review thread follow-ups" },
    { key: "ciTokens", label: "Headless CI tokens" },
    { key: "slackDigest", label: "Weekly Slack digest" },
    { key: "hostedFallbackModel", label: "Hosted fallback model" },
    { key: "ciFixer", label: "CI Fixer agent" },
    { key: "dependencyBundler", label: "Dependency Bundler agent" },
    { key: "complianceScan", label: "SOC 2 Compliance scan" },
    { key: "sharedRules", label: "Shared rules repository sync" },
    { key: "orgMemoryNorms", label: "Org-wide memory norms" },
    { key: "jiraIntegration", label: "Jira, ClickUp & Notion integrations" },
  ];

const formatLimit = (value: number | null, suffix = ""): string =>
  value === null ? "Unlimited" : `${value.toLocaleString()}${suffix}`;

const statusBadgeVariant = (
  status: string,
): "default" | "secondary" | "destructive" | "outline" => {
  if (status === "active" || status === "trialing") {
    return "default";
  }
  if (status === "past_due" || status === "unpaid") {
    return "destructive";
  }
  return "secondary";
};

function PlanLimitSummary({ limits }: { readonly limits: PlanLimits }) {
  return (
    <ul className="space-y-1.5 text-xs text-muted-foreground">
      <li className="flex justify-between gap-2">
        <span>Enabled repos</span>
        <span className="font-mono text-foreground">{formatLimit(limits.maxEnabledRepos)}</span>
      </li>
      <li className="flex justify-between gap-2">
        <span>Members</span>
        <span className="font-mono text-foreground">{formatLimit(limits.maxMembers)}</span>
      </li>
      <li className="flex justify-between gap-2">
        <span>Reviews / month</span>
        <span className="font-mono text-foreground">{formatLimit(limits.reviewsPerMonth)}</span>
      </li>
      <li className="flex justify-between gap-2">
        <span>Agent runs / month</span>
        <span className="font-mono text-foreground">{formatLimit(limits.agentRunsPerMonth)}</span>
      </li>
      <li className="flex justify-between gap-2">
        <span>Insights history</span>
        <span className="font-mono text-foreground">
          {formatLimit(limits.insightsHistoryDays, "d")}
        </span>
      </li>
      <li className="flex justify-between gap-2">
        <span>Custom guidelines</span>
        <span className="font-mono text-foreground">{formatLimit(limits.maxCustomGuidelines)}</span>
      </li>
      <li className="flex justify-between gap-2">
        <span>Changed lines / review</span>
        <span className="font-mono text-foreground">
          {formatLimit(limits.maxChangedLinesPerReview)}
        </span>
      </li>
      {limits.hostedModelRunsPerMonth === 0 ? null : (
        <li className="flex justify-between gap-2">
          <span>Hosted model runs / month</span>
          <span className="font-mono text-foreground">
            {formatLimit(limits.hostedModelRunsPerMonth)}
          </span>
        </li>
      )}
    </ul>
  );
}

function PlanCard({
  item,
  interval,
  isCurrent,
  isAdmin,
  hasPolarCustomer,
  salesUrl,
  checkoutPending,
  onCheckout,
  onOpenPortal,
}: {
  readonly item: PlanCatalogItem;
  readonly interval: BillingInterval;
  readonly isCurrent: boolean;
  readonly isAdmin: boolean;
  readonly hasPolarCustomer: boolean;
  readonly salesUrl: string | null;
  readonly checkoutPending: boolean;
  readonly onCheckout: (tier: PaidSelfServeTier) => void;
  readonly onOpenPortal: () => void;
}) {
  const price = interval === "year" ? item.yearlyPriceUsd : item.monthlyPriceUsd;
  const priceLabel = item.contactSales
    ? "Custom"
    : price === 0
      ? "$0"
      : price === null
        ? "Custom"
        : `$${price}`;
  const periodLabel =
    item.contactSales || price === 0 || price === null ? "" : interval === "year" ? "/yr" : "/mo";

  const includedFeatures = HIGHLIGHT_FEATURES.filter((feature) => item.features[feature.key]);

  return (
    <Card
      className={`flex flex-col justify-between ${isCurrent ? "border-primary ring-1 ring-primary/30" : ""}`}
    >
      <CardHeader className="gap-3">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base">{item.name}</CardTitle>
          {isCurrent ? <Badge>Current plan</Badge> : null}
        </div>
        <div className="flex items-baseline gap-1">
          <span className="text-2xl font-semibold tracking-tight">{priceLabel}</span>
          {periodLabel === "" ? null : (
            <span className="text-xs text-muted-foreground">{periodLabel}</span>
          )}
        </div>
        <CardDescription>{item.tagline}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-4">
        <PlanLimitSummary limits={item.limits} />
        <div className="border-t pt-3">
          <div className="mb-2 text-xs font-medium text-foreground">
            {item.tier === "free" ? "Includes core features" : "Unlocks"}
          </div>
          {item.tier === "free" ? (
            <ul className="space-y-1.5 text-xs text-muted-foreground">
              <li className="flex items-center gap-2">
                <Check className="size-3.5 shrink-0 text-primary" />
                PR reviews, summaries & secret scan
              </li>
              <li className="flex items-center gap-2">
                <Check className="size-3.5 shrink-0 text-primary" />
                Code graph, repo memory & guidelines
              </li>
              <li className="flex items-center gap-2">
                <Check className="size-3.5 shrink-0 text-primary" />
                Private repos, local CLI & PR Q&A
              </li>
            </ul>
          ) : (
            <ul className="space-y-1.5 text-xs text-muted-foreground">
              {includedFeatures.map((feature) => (
                <li key={feature.key} className="flex items-center gap-2">
                  <Check className="size-3.5 shrink-0 text-primary" />
                  <span>{feature.label}</span>
                </li>
              ))}
              {item.tier === "business" ? (
                <li className="flex items-center gap-2">
                  <Check className="size-3.5 shrink-0 text-primary" />
                  <span>Custom limits & per-installation overrides</span>
                </li>
              ) : null}
            </ul>
          )}
        </div>
      </CardContent>
      <CardFooter>
        {item.contactSales ? (
          <Button variant="outline" className="w-full" asChild>
            <a
              href={salesUrl ?? contactMailto(`${BRAND.displayName} Business plan`)}
              target="_blank"
              rel="noreferrer"
            >
              <Mail />
              Contact sales
            </a>
          </Button>
        ) : item.tier === "free" ? (
          isCurrent ? (
            <Button variant="secondary" className="w-full" disabled>
              Current plan
            </Button>
          ) : hasPolarCustomer ? (
            <AdminButton
              isAdmin={isAdmin}
              variant="outline"
              className="w-full"
              onClick={onOpenPortal}
            >
              Manage in Polar
            </AdminButton>
          ) : (
            <Button variant="secondary" className="w-full" disabled>
              Free tier
            </Button>
          )
        ) : item.tier === "plus" || item.tier === "pro" ? (
          <AdminButton
            isAdmin={isAdmin}
            className="w-full"
            variant={isCurrent ? "secondary" : "default"}
            disabled={isCurrent || checkoutPending || !item.checkoutAvailable[interval]}
            onClick={() => {
              if (item.tier === "plus" || item.tier === "pro") {
                onCheckout(item.tier);
              }
            }}
          >
            {checkoutPending ? <Spinner /> : <Sparkles />}
            {isCurrent
              ? "Current plan"
              : !item.checkoutAvailable[interval]
                ? "Not configured"
                : `Upgrade to ${item.name}`}
          </AdminButton>
        ) : null}
      </CardFooter>
    </Card>
  );
}

function BillingPage() {
  const { installationId } = Route.useParams();
  const search = Route.useSearch();
  const { api, queries, isAdmin } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: billing } = useSuspenseQuery(queries.billing(installationId));
  const [interval, setInterval] = useState<BillingInterval>(billing.billingInterval ?? "month");
  const reconciledRef = useRef<string | null>(null);

  const reconcile = useMutation({
    mutationFn: (checkoutId: string) => api.reconcileCheckout(installationId, checkoutId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.billing(installationId) });
      toast.success("Subscription synced from Polar");
      void navigate({
        to: "/$installationId/billing",
        params: { installationId },
        search: {},
        replace: true,
      });
    },
    onError: (error) => toast.error(error.message),
  });

  useEffect(() => {
    if (
      search.checkout === "success" &&
      search.checkout_id !== undefined &&
      reconciledRef.current !== search.checkout_id
    ) {
      reconciledRef.current = search.checkout_id;
      reconcile.mutate(search.checkout_id);
    }
  }, [search.checkout, search.checkout_id, reconcile]);

  const checkout = useMutation({
    mutationFn: (tier: PaidSelfServeTier) => api.createCheckout(installationId, { tier, interval }),
    onSuccess: ({ url }) => {
      window.location.assign(url);
    },
    onError: (error) => toast.error(error.message),
  });

  const portal = useMutation({
    mutationFn: () => api.createBillingPortal(installationId),
    onSuccess: ({ url }) => {
      window.location.assign(url);
    },
    onError: (error) => toast.error(error.message),
  });

  if (billing.billingMode === "self_hosted") {
    return (
      <Page>
        <PageHeader
          title="Billing & Plan"
          description="Plan limits and Polar.sh subscriptions for this installation."
        />
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Server className="size-4 text-muted-foreground" />
              <CardTitle className="text-base">Self-hosted mode</CardTitle>
              <PlanTierBadge tier={billing.effectivePlan} selfHosted />
            </div>
            <CardDescription>
              Polar billing is not configured on this server, so all plan features and limits are
              unlimited.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <LimitMeter
              label="Reviews (this month)"
              used={billing.usage.reviewsUsed}
              limit={null}
            />
            <LimitMeter
              label="Agent runs (this month)"
              used={billing.usage.agentRunsUsed}
              limit={null}
            />
            <LimitMeter
              label="Enabled repositories"
              used={billing.usage.enabledRepos}
              limit={null}
            />
          </CardContent>
        </Card>
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        title="Billing & Plan"
        description="Manage your installation's subscription, usage quotas, and features powered by Polar.sh."
        actions={
          billing.hasPolarCustomer ? (
            <AdminButton
              isAdmin={isAdmin}
              variant="outline"
              disabled={portal.isPending}
              onClick={() => portal.mutate()}
            >
              {portal.isPending ? <Spinner /> : <CreditCard />}
              Manage billing
              <ExternalLink className="size-3.5" />
            </AdminButton>
          ) : null
        }
      />

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-base">
                {TIER_DISPLAY[billing.effectivePlan]} plan
              </CardTitle>
              <Badge variant={statusBadgeVariant(billing.status)}>{billing.status}</Badge>
              {billing.billingInterval !== null ? (
                <Badge variant="outline">
                  {billing.billingInterval === "year" ? "Yearly" : "Monthly"}
                </Badge>
              ) : null}
              {billing.cancelAtPeriodEnd ? (
                <Badge variant="outline" className="text-amber-600 dark:text-amber-400">
                  Cancels at period end
                </Badge>
              ) : null}
              {billing.override !== null ? (
                <Badge variant="outline">Custom override active</Badge>
              ) : null}
            </div>
            <CardDescription>
              Current quota window: {formatTimestamp(billing.usage.periodStart)} →{" "}
              {formatTimestamp(billing.usage.periodEnd)}
            </CardDescription>
          </div>
          {reconcile.isPending ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Spinner />
              Syncing checkout…
            </div>
          ) : null}
        </CardHeader>
        <CardContent className="space-y-4">
          {billing.override !== null ? (
            <Alert>
              <Sparkles className="size-4" />
              <AlertTitle>Custom entitlements applied</AlertTitle>
              <AlertDescription>
                {billing.override.note ??
                  "Custom plan limits or features are configured for this installation."}
                {billing.override.expiresAt !== null
                  ? ` Expires ${formatTimestamp(billing.override.expiresAt)}.`
                  : ""}
              </AlertDescription>
            </Alert>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <LimitMeter
              label="Reviews (current period)"
              used={billing.usage.reviewsUsed}
              limit={billing.limits.reviewsPerMonth}
            />
            <LimitMeter
              label="Agent runs (current period)"
              used={billing.usage.agentRunsUsed}
              limit={billing.limits.agentRunsPerMonth}
            />
            <LimitMeter
              label="Enabled repositories"
              used={billing.usage.enabledRepos}
              limit={billing.limits.maxEnabledRepos}
            />
            <LimitMeter
              label="Members & invites"
              used={billing.usage.membersCount + billing.usage.invitesCount}
              limit={billing.limits.maxMembers}
              hint={
                billing.usage.invitesCount > 0
                  ? `${billing.usage.membersCount} members · ${billing.usage.invitesCount} pending`
                  : undefined
              }
            />
            <LimitMeter
              label="Custom guidelines"
              used={billing.usage.customGuidelinesCount}
              limit={billing.limits.maxCustomGuidelines}
            />
            <div className="flex flex-col justify-between gap-1 rounded-lg border p-3">
              <span className="text-xs font-medium text-muted-foreground">
                Insights & review caps
              </span>
              <div className="flex flex-col gap-0.5 font-mono text-xs">
                <span>History: {formatLimit(billing.limits.insightsHistoryDays, " days")}</span>
                <span>Lines/review: {formatLimit(billing.limits.maxChangedLinesPerReview)}</span>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">Plans</h2>
          <p className="text-sm text-muted-foreground">
            Compare features and limits across Free, Plus, Pro, and Business.
          </p>
        </div>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={interval}
          onValueChange={(value) => {
            if (value === "month" || value === "year") {
              setInterval(value);
            }
          }}
          aria-label="Billing interval"
        >
          <ToggleGroupItem value="month" className="px-3 text-xs">
            Monthly
          </ToggleGroupItem>
          <ToggleGroupItem value="year" className="px-3 text-xs">
            Yearly (2 months free)
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {billing.catalog.map((item) => (
          <PlanCard
            key={item.tier}
            item={item}
            interval={interval}
            isCurrent={billing.effectivePlan === item.tier}
            isAdmin={isAdmin}
            hasPolarCustomer={billing.hasPolarCustomer}
            salesUrl={billing.salesUrl}
            checkoutPending={checkout.isPending}
            onCheckout={(tier) => checkout.mutate(tier)}
            onOpenPortal={() => portal.mutate()}
          />
        ))}
      </div>
    </Page>
  );
}
