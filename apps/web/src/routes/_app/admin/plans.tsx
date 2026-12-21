import { queryKeys } from "@cucabot/client";
import {
  type AdminInstallationBillingView,
  PLAN_FEATURE_KEYS,
  PLAN_LIMIT_KEYS,
  type PartialPlanFeatures,
  type PartialPlanLimits,
  type PlanFeatureKey,
  type PlanLimitKey,
  type PlanTier,
} from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@cucabot/ui/components/dialog";
import { Input } from "@cucabot/ui/components/input";
import { Label } from "@cucabot/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@cucabot/ui/components/select";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, ExternalLink, Link2, Shield, SlidersHorizontal, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { PlanTierBadge } from "#components/billing-banner";
import { CopySnippet } from "#components/copy-snippet";
import { DataTable, type DataTableFeatures } from "#components/data-table";
import { Page, PageHeader } from "#components/page";
import { EmptyState, PageSkeleton } from "#components/states";
import { dollarsToCents } from "#lib/money";

export const Route = createFileRoute("/_app/admin/plans")({
  head: () => ({ meta: [{ title: "Plan Overrides · Admin · cucabot" }] }),
  component: AdminPlansPage,
});

type LimitMode = "inherit" | "unlimited" | "custom";
type FeatureMode = "inherit" | "enabled" | "disabled";

interface LimitDraft {
  readonly mode: LimitMode;
  readonly value: string;
}

const limitDraftFor = (custom: PartialPlanLimits, key: PlanLimitKey): LimitDraft => {
  if (!Object.hasOwn(custom, key)) {
    return { mode: "inherit", value: "" };
  }
  const value = custom[key];
  if (value === null || value === undefined) {
    return { mode: "unlimited", value: "" };
  }
  return { mode: "custom", value: String(value) };
};

const limitDraftsFrom = (custom: PartialPlanLimits): Record<PlanLimitKey, LimitDraft> => ({
  maxEnabledRepos: limitDraftFor(custom, "maxEnabledRepos"),
  maxMembers: limitDraftFor(custom, "maxMembers"),
  reviewsPerMonth: limitDraftFor(custom, "reviewsPerMonth"),
  agentRunsPerMonth: limitDraftFor(custom, "agentRunsPerMonth"),
  insightsHistoryDays: limitDraftFor(custom, "insightsHistoryDays"),
  maxCustomGuidelines: limitDraftFor(custom, "maxCustomGuidelines"),
  maxFilesPerReview: limitDraftFor(custom, "maxFilesPerReview"),
  hostedModelRunsPerMonth: limitDraftFor(custom, "hostedModelRunsPerMonth"),
});

const initLimitDrafts = (row: AdminInstallationBillingView): Record<PlanLimitKey, LimitDraft> =>
  limitDraftsFrom(row.override?.customLimits ?? {});

const emptyLimitDrafts = (): Record<PlanLimitKey, LimitDraft> => limitDraftsFrom({});

/** Throws on a custom value that isn't a non-negative integer. */
const limitsFromDrafts = (
  drafts: Record<PlanLimitKey, LimitDraft>,
): Partial<Record<PlanLimitKey, number | null>> => {
  const limits: Partial<Record<PlanLimitKey, number | null>> = {};
  for (const key of PLAN_LIMIT_KEYS) {
    const draft = drafts[key];
    if (draft.mode === "unlimited") {
      limits[key] = null;
    } else if (draft.mode === "custom") {
      const parsed = Number.parseInt(draft.value, 10);
      if (!Number.isSafeInteger(parsed) || parsed < 0) {
        throw new Error(`Enter a valid non-negative integer for ${key}`);
      }
      limits[key] = parsed;
    }
  }
  return limits;
};

function LimitDraftFields({
  drafts,
  onChange,
}: {
  readonly drafts: Record<PlanLimitKey, LimitDraft>;
  readonly onChange: (
    update: (prev: Record<PlanLimitKey, LimitDraft>) => Record<PlanLimitKey, LimitDraft>,
  ) => void;
}) {
  return (
    <div className="grid gap-2">
      {PLAN_LIMIT_KEYS.map((key) => {
        const draft = drafts[key];
        return (
          <div
            key={key}
            className="grid grid-cols-[1fr_140px_110px] items-center gap-2 rounded-md border px-3 py-2"
          >
            <span className="font-mono text-xs">{key}</span>
            <Select
              value={draft.mode}
              onValueChange={(mode) => {
                if (mode === "inherit" || mode === "unlimited" || mode === "custom") {
                  onChange((prev) => ({ ...prev, [key]: { ...prev[key], mode } }));
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={`${key} limit`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="inherit">Inherit</SelectItem>
                <SelectItem value="unlimited">Unlimited</SelectItem>
                <SelectItem value="custom">Custom</SelectItem>
              </SelectContent>
            </Select>
            <Input
              type="number"
              aria-label={`${key} value`}
              min={0}
              disabled={draft.mode !== "custom"}
              value={draft.value}
              placeholder="—"
              onChange={(event) =>
                onChange((prev) => ({
                  ...prev,
                  [key]: { ...prev[key], value: event.target.value },
                }))
              }
            />
          </div>
        );
      })}
    </div>
  );
}

const featureModeFor = (custom: PartialPlanFeatures, key: PlanFeatureKey): FeatureMode => {
  if (!Object.hasOwn(custom, key)) {
    return "inherit";
  }
  return custom[key] === true ? "enabled" : "disabled";
};

const initFeatureDrafts = (
  row: AdminInstallationBillingView,
): Record<PlanFeatureKey, FeatureMode> => {
  const custom = row.override?.customFeatures ?? {};
  return {
    reviewFixer: featureModeFor(custom, "reviewFixer"),
    releaseNotes: featureModeFor(custom, "releaseNotes"),
    threadAutoReply: featureModeFor(custom, "threadAutoReply"),
    ciTokens: featureModeFor(custom, "ciTokens"),
    slackDigest: featureModeFor(custom, "slackDigest"),
    hostedFallbackModel: featureModeFor(custom, "hostedFallbackModel"),
    ciFixer: featureModeFor(custom, "ciFixer"),
    dependencyBundler: featureModeFor(custom, "dependencyBundler"),
    complianceScan: featureModeFor(custom, "complianceScan"),
    sharedRules: featureModeFor(custom, "sharedRules"),
    orgMemoryNorms: featureModeFor(custom, "orgMemoryNorms"),
    jiraIntegration: featureModeFor(custom, "jiraIntegration"),
    clickupIntegration: featureModeFor(custom, "clickupIntegration"),
    notionIntegration: featureModeFor(custom, "notionIntegration"),
  };
};

const parsePlanOverrideValue = (value: string): PlanTier | null =>
  value === "free" || value === "plus" || value === "pro" || value === "business" ? value : null;

function OverrideDialog({
  row,
  onClose,
}: {
  readonly row: AdminInstallationBillingView;
  readonly onClose: () => void;
}) {
  const { api } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const [planOverride, setPlanOverride] = useState<string>(row.override?.planOverride ?? "inherit");
  const [limitDrafts, setLimitDrafts] = useState<Record<PlanLimitKey, LimitDraft>>(() =>
    initLimitDrafts(row),
  );
  const [featureDrafts, setFeatureDrafts] = useState<Record<PlanFeatureKey, FeatureMode>>(() =>
    initFeatureDrafts(row),
  );
  const [note, setNote] = useState(row.override?.note ?? "");
  const [expiresAt, setExpiresAt] = useState(row.override?.expiresAt ?? "");

  const save = useMutation({
    mutationFn: async () => {
      const customLimits = limitsFromDrafts(limitDrafts);
      const customFeatures: Partial<Record<PlanFeatureKey, boolean>> = {};
      for (const key of PLAN_FEATURE_KEYS) {
        const mode = featureDrafts[key];
        if (mode === "enabled") {
          customFeatures[key] = true;
        } else if (mode === "disabled") {
          customFeatures[key] = false;
        }
      }
      await api.setAdminPlanOverride(row.installationId, {
        planOverride: parsePlanOverrideValue(planOverride),
        customLimits,
        customFeatures,
        note: note.trim() === "" ? null : note.trim(),
        expiresAt: expiresAt.trim() === "" ? null : expiresAt.trim(),
      });
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.adminInstallations }),
        queryClient.invalidateQueries({ queryKey: queryKeys.billing(row.installationId) }),
      ]);
      toast.success(`Saved plan overrides for ${row.accountLogin}`);
      onClose();
    },
    onError: (error) => toast.error(error.message),
  });

  const clear = useMutation({
    mutationFn: () => api.clearAdminPlanOverride(row.installationId),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.adminInstallations }),
        queryClient.invalidateQueries({ queryKey: queryKeys.billing(row.installationId) }),
      ]);
      toast.success(`Cleared overrides for ${row.accountLogin}`);
      onClose();
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Plan overrides · {row.accountLogin}</DialogTitle>
          <DialogDescription>
            Installation #{row.installationId} · Polar base tier: {row.basePlan} ({row.status})
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6 py-2">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Plan tier override</Label>
              <Select value={planOverride} onValueChange={setPlanOverride}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="inherit">Inherit from Polar ({row.basePlan})</SelectItem>
                  <SelectItem value="free">Free</SelectItem>
                  <SelectItem value="plus">Plus</SelectItem>
                  <SelectItem value="pro">Pro</SelectItem>
                  <SelectItem value="business">Business</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Expires at (ISO-8601, optional)</Label>
              <Input
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
                placeholder="2027-01-01T00:00:00Z"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Operator note</Label>
            <Input
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="e.g. Acme annual Business contract — 5,000 reviews/mo"
            />
          </div>

          <div className="space-y-2">
            <div className="text-sm font-medium">Custom limits</div>
            <LimitDraftFields drafts={limitDrafts} onChange={setLimitDrafts} />
          </div>

          <div className="space-y-2">
            <div className="text-sm font-medium">Custom feature flags</div>
            <div className="grid gap-2 sm:grid-cols-2">
              {PLAN_FEATURE_KEYS.map((key) => (
                <div
                  key={key}
                  className="flex items-center justify-between gap-2 rounded-md border px-3 py-2"
                >
                  <span className="truncate font-mono text-xs">{key}</span>
                  <Select
                    value={featureDrafts[key]}
                    onValueChange={(mode) => {
                      if (mode === "inherit" || mode === "enabled" || mode === "disabled") {
                        setFeatureDrafts((prev) => ({ ...prev, [key]: mode }));
                      }
                    }}
                  >
                    <SelectTrigger size="sm" className="w-28">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="inherit">Inherit</SelectItem>
                      <SelectItem value="enabled">Enabled</SelectItem>
                      <SelectItem value="disabled">Disabled</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </div>
          </div>
        </div>

        <DialogFooter className="flex flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={clear.isPending || row.override === null}
            onClick={() => clear.mutate()}
          >
            <Trash2 className="size-3.5" />
            Clear overrides
          </Button>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" disabled={save.isPending} onClick={() => save.mutate()}>
              Save overrides
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PolarSubscriptionLink({ row }: { readonly row: AdminInstallationBillingView }) {
  if (row.polarSubscriptionUrl === null) {
    return null;
  }
  return (
    <a
      href={row.polarSubscriptionUrl}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 text-xs text-link underline-offset-4 hover:underline"
    >
      View in Polar
      <ExternalLink className="size-3" aria-hidden />
    </a>
  );
}

function BusinessCheckoutDialog({
  row,
  onClose,
}: {
  readonly row: AdminInstallationBillingView;
  readonly onClose: () => void;
}) {
  const { api } = Route.useRouteContext();
  const [price, setPrice] = useState("");
  const [interval, setBillingInterval] = useState<"month" | "year">("year");
  const [trialDays, setTrialDays] = useState("");
  const [limitDrafts, setLimitDrafts] = useState(emptyLimitDrafts);

  const create = useMutation({
    mutationFn: () => {
      const priceCents = dollarsToCents(price);
      if (priceCents === null || priceCents < 50) {
        throw new Error("Enter a price of at least $0.50");
      }
      const trial = trialDays.trim() === "" ? null : Number.parseInt(trialDays, 10);
      if (trial !== null && (!Number.isSafeInteger(trial) || trial < 1)) {
        throw new Error("Trial days must be a whole number of at least 1");
      }
      return api.createBusinessCheckout(row.installationId, {
        priceCents,
        interval,
        trialDays: trial,
        limits: limitsFromDrafts(limitDrafts),
      });
    },
    onSuccess: (result) => toast.success(`Created ${result.productName}`),
    onError: (error) => toast.error(error.message),
  });

  const hasSubscription = row.polarSubscriptionId !== null && row.status !== "free";

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Business checkout link · {row.accountLogin}</DialogTitle>
          <DialogDescription>
            Creates a private Polar product for installation #{row.installationId} and a permanent
            checkout link to send them. Once they pay, the installation moves to Business and
            renews, retries failed payments and cancels through Polar like Plus and Pro.
          </DialogDescription>
        </DialogHeader>

        {hasSubscription ? (
          <div className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm">
            <span>
              Already subscribed: <PlanTierBadge tier={row.basePlan} /> ({row.status}
              {row.billingInterval === null ? "" : `, ${row.billingInterval}ly`})
            </span>
            <PolarSubscriptionLink row={row} />
          </div>
        ) : null}

        {create.data === undefined ? (
          <div className="space-y-6 py-2">
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="business-price">Price (USD)</Label>
                <Input
                  id="business-price"
                  inputMode="decimal"
                  value={price}
                  onChange={(event) => setPrice(event.target.value)}
                  placeholder="6000"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Billed every</Label>
                <Select
                  value={interval}
                  onValueChange={(value) => {
                    if (value === "month" || value === "year") {
                      setBillingInterval(value);
                    }
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="month">Month</SelectItem>
                    <SelectItem value="year">Year</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="business-trial">Trial days (optional)</Label>
                <Input
                  id="business-trial"
                  type="number"
                  min={1}
                  value={trialDays}
                  onChange={(event) => setTrialDays(event.target.value)}
                  placeholder="None"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-sm font-medium">Limits</div>
              <p className="text-xs text-muted-foreground">
                Business is unlimited by default. Limits set here are stored on the Polar product,
                so they follow the subscription.
              </p>
              <LimitDraftFields drafts={limitDrafts} onChange={setLimitDrafts} />
            </div>
          </div>
        ) : (
          <div className="space-y-3 py-2">
            <CopySnippet label="Checkout link" command={create.data.url} />
            <p className="text-xs text-muted-foreground">
              Send this link to {row.accountLogin}. It doesn't expire. The product{" "}
              <span className="font-medium">{create.data.productName}</span> is private, so it only
              shows up through this link.
            </p>
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {create.data === undefined ? "Cancel" : "Done"}
          </Button>
          {create.data === undefined ? (
            <Button type="button" disabled={create.isPending} onClick={() => create.mutate()}>
              <Link2 className="size-3.5" />
              Create checkout link
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const planColumn = createColumnHelper<DataTableFeatures, AdminInstallationBillingView>();

const planColumns = (
  onEdit: (row: AdminInstallationBillingView) => void,
  onBusiness: (row: AdminInstallationBillingView) => void,
) =>
  planColumn.columns([
    planColumn.display({
      id: "installation",
      header: "Installation",
      cell: ({ row: { original: row } }) => (
        <>
          <div className="font-medium">{row.accountLogin}</div>
          <div className="font-mono text-xs text-muted-foreground">
            #{row.installationId} · {row.accountType}
          </div>
        </>
      ),
    }),
    planColumn.display({
      id: "basePlan",
      header: "Polar base",
      cell: ({ row: { original: row } }) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <PlanTierBadge tier={row.basePlan} />
          <span className="text-xs text-muted-foreground">{row.status}</span>
          <PolarSubscriptionLink row={row} />
        </div>
      ),
    }),
    planColumn.display({
      id: "effectivePlan",
      header: "Effective plan",
      cell: ({ row }) => <PlanTierBadge tier={row.original.effectivePlan} />,
    }),
    planColumn.display({
      id: "usage",
      header: "Usage (reviews / agents / repos)",
      cell: ({ row: { original: row } }) => (
        <span className="font-mono text-xs tabular-nums">
          {row.usage.reviewsUsed}/{row.limits.reviewsPerMonth ?? "∞"} · {row.usage.agentRunsUsed}/
          {row.limits.agentRunsPerMonth ?? "∞"} · {row.usage.enabledRepos}/
          {row.limits.maxEnabledRepos ?? "∞"}
        </span>
      ),
    }),
    planColumn.display({
      id: "override",
      header: "Override",
      cell: ({ row: { original: row } }) =>
        row.override === null ? (
          <span className="text-xs text-muted-foreground">None</span>
        ) : (
          <Badge variant="outline" className="max-w-[200px] truncate text-xs">
            {row.override.note ?? "Custom"}
          </Badge>
        ),
    }),
    planColumn.display({
      id: "actions",
      header: () => <div className="text-right">Actions</div>,
      cell: ({ row }) => (
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="outline" onClick={() => onBusiness(row.original)}>
            <Link2 className="size-3.5" />
            Business link
          </Button>
          <Button size="sm" variant="outline" onClick={() => onEdit(row.original)}>
            <SlidersHorizontal className="size-3.5" />
            Edit overrides
          </Button>
        </div>
      ),
    }),
  ]);

function AdminPlansPage() {
  const { me, queries } = Route.useRouteContext();
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<AdminInstallationBillingView | null>(null);
  const [selling, setSelling] = useState<AdminInstallationBillingView | null>(null);

  const query = useQuery({
    ...queries.adminInstallations(),
    enabled: me.isSuperAdmin === true,
  });

  const rows = useMemo(() => {
    const all = query.data ?? [];
    const term = search.trim().toLowerCase();
    if (term === "") {
      return all;
    }
    return all.filter(
      (row) =>
        row.accountLogin.toLowerCase().includes(term) || String(row.installationId).includes(term),
    );
  }, [query.data, search]);

  const columns = useMemo(() => planColumns(setEditing, setSelling), []);

  if (me.isSuperAdmin !== true) {
    return (
      <Page>
        <EmptyState
          icon={Shield}
          title="Super-admin access required"
          description="Your email is not listed in SUPER_ADMIN_EMAILS."
          action={
            <Button variant="outline" asChild>
              <Link to="/app">
                <ArrowLeft />
                Back to dashboard
              </Link>
            </Button>
          }
        />
      </Page>
    );
  }

  if (query.isPending) {
    return <PageSkeleton />;
  }

  return (
    <Page>
      <PageHeader
        title="Plan overrides"
        description="Assign Business tiers, custom limits, or feature overrides to any installation."
        actions={
          <Button variant="outline" size="sm" asChild>
            <Link to="/app">
              <ArrowLeft />
              Back to dashboard
            </Link>
          </Button>
        }
      />
      <div className="max-w-sm">
        <Input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          aria-label="Filter installations"
          placeholder="Filter by org login or installation ID…"
        />
      </div>
      <DataTable
        data={rows}
        columns={columns}
        empty={
          <EmptyState
            icon={Shield}
            title={search.trim() === "" ? "No installations" : "No matching installations"}
            description={
              search.trim() === ""
                ? "Installations will appear here as they connect."
                : "Try another organization login or installation ID."
            }
          />
        }
      />
      {editing === null ? null : <OverrideDialog row={editing} onClose={() => setEditing(null)} />}
      {selling === null ? null : (
        <BusinessCheckoutDialog row={selling} onClose={() => setSelling(null)} />
      )}
    </Page>
  );
}
