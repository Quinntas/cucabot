import { formatDuration, formatNumber, formatPercent, formatTimestamp } from "@cucabot/client";
import type { AdminMetricsView, AdminTopInstallation } from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import { useQuery } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { createFileRoute } from "@tanstack/react-router";
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  CircleDollarSign,
  Coins,
  CreditCard,
  FolderGit2,
  GitPullRequestArrow,
  Landmark,
  RefreshCw,
  ScanSearch,
  Timer,
  TrendingUp,
  UserCheck,
  Users,
  XCircle,
} from "lucide-react";
import type { ReactNode } from "react";
import { PlanMixChart, WeeklyChart } from "#components/admin-charts";
import { AdminHeader, SuperAdminRequired } from "#components/admin-nav";
import { PlanTierBadge } from "#components/billing-banner";
import { DataTable, type DataTableFeatures } from "#components/data-table";
import { KpiCard } from "#components/kpi-card";
import { Page } from "#components/page";
import { EmptyState, PageSkeleton } from "#components/states";

export const Route = createFileRoute("/_app/admin/")({
  head: () => ({ meta: [{ title: "Metrics · Admin · cucabot" }] }),
  component: AdminMetricsPage,
});

const usd = (value: number, digits = 2): string =>
  new Intl.NumberFormat("en", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);

/** Whole dollars for revenue; cents only below $100 where they still matter. */
const money = (value: number): string => usd(value, Math.abs(value) >= 100 ? 0 : 2);

const compact = (value: number): string =>
  new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(value);

function Section({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-4">
      <div className="space-y-0.5">
        <h2 className="text-base font-semibold tracking-tight">{title}</h2>
        <p className="text-[13px] text-muted-foreground">{description}</p>
      </div>
      {children}
    </section>
  );
}

function ChartCard({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description: string;
  readonly children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

/** A label and its value on one line, for the compact detail cards. */
function Stat({
  label,
  value,
  hint,
}: {
  readonly label: string;
  readonly value: string;
  readonly hint?: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
      <span className="text-muted-foreground">
        {label}
        {hint === undefined ? null : <span className="ml-1 text-xs">({hint})</span>}
      </span>
      <span className="font-mono font-medium tabular-nums">{value}</span>
    </div>
  );
}

const STATUS_DISPLAY = {
  ok: { label: "Operational", icon: CheckCircle2, className: "text-success" },
  degraded: { label: "Degraded", icon: AlertTriangle, className: "text-warning" },
  down: { label: "Down", icon: XCircle, className: "text-destructive" },
} as const;

function ServiceHealthCard({ service }: { readonly service: AdminMetricsView["service"] }) {
  const status = STATUS_DISPLAY[service.status];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between text-base">
          Service health
          <span className={`flex items-center gap-1.5 text-sm font-medium ${status.className}`}>
            <status.icon className="size-4" aria-hidden />
            {status.label}
          </span>
        </CardTitle>
        <CardDescription>Database, job queue and agent runs right now.</CardDescription>
      </CardHeader>
      <CardContent className="divide-y">
        <Stat label="Database latency" value={`${formatNumber(service.databaseLatencyMs)} ms`} />
        <Stat
          label="Jobs waiting"
          value={formatNumber(service.queueReady)}
          hint={`${formatNumber(service.queueRunning)} running`}
        />
        <Stat
          label="Oldest waiting job"
          value={
            service.oldestReadySeconds === null ? "—" : formatDuration(service.oldestReadySeconds)
          }
        />
        <Stat label="Failed jobs (24h)" value={formatNumber(service.failedJobs24h)} />
        <Stat
          label="Failed agent runs (24h)"
          value={`${formatNumber(service.failedRuns24h)} / ${formatNumber(service.runs24h)}`}
        />
        <Stat label="Model provider errors (24h)" value={formatNumber(service.llmErrors24h)} />
      </CardContent>
    </Card>
  );
}

function SubscriptionsCard({
  revenue,
  llmCost30dUsd,
}: {
  readonly revenue: AdminMetricsView["revenue"];
  readonly llmCost30dUsd: number;
}) {
  const margin = revenue.mrrUsd - llmCost30dUsd;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Subscriptions</CardTitle>
        <CardDescription>Where revenue stands and what is at risk.</CardDescription>
      </CardHeader>
      <CardContent className="divide-y">
        <Stat label="Trialing" value={formatNumber(revenue.trialing)} />
        <Stat label="Past due" value={formatNumber(revenue.pastDue)} />
        <Stat label="Canceling at period end" value={formatNumber(revenue.cancelingAtPeriodEnd)} />
        <Stat
          label="Business deals"
          value={formatNumber(revenue.businessSubscriptions)}
          hint="custom-priced, not in MRR"
        />
        <Stat label="Operator overrides" value={formatNumber(revenue.overrides)} />
        <Stat
          label="MRR minus LLM spend"
          value={money(margin)}
          hint={
            revenue.mrrUsd === 0
              ? "last 30 days"
              : `${formatPercent(margin / revenue.mrrUsd)} margin`
          }
        />
      </CardContent>
    </Card>
  );
}

const topColumn = createColumnHelper<DataTableFeatures, AdminTopInstallation>();
const topColumns = topColumn.columns([
  topColumn.display({
    id: "installation",
    header: "Installation",
    cell: ({ row: { original: row } }) => (
      <>
        <div className="font-medium">{row.accountLogin}</div>
        <div className="font-mono text-xs text-muted-foreground">#{row.installationId}</div>
      </>
    ),
  }),
  topColumn.display({
    id: "plan",
    header: "Plan",
    cell: ({ row }) => <PlanTierBadge tier={row.original.plan} />,
  }),
  topColumn.display({
    id: "reviews",
    header: () => <div className="text-right">Reviews</div>,
    cell: ({ row }) => (
      <div className="text-right tabular-nums">{formatNumber(row.original.reviews30d)}</div>
    ),
  }),
  topColumn.display({
    id: "runs",
    header: () => <div className="text-right">Agent runs</div>,
    cell: ({ row }) => (
      <div className="text-right tabular-nums">{formatNumber(row.original.agentRuns30d)}</div>
    ),
  }),
  topColumn.display({
    id: "cost",
    header: () => <div className="text-right">LLM spend</div>,
    cell: ({ row }) => (
      <div className="text-right font-mono text-xs tabular-nums">
        {usd(row.original.llmCost30dUsd)}
      </div>
    ),
  }),
  topColumn.display({
    id: "last",
    header: () => <div className="text-right">Last active</div>,
    cell: ({ row }) => (
      <div className="text-right text-xs text-muted-foreground">
        {row.original.lastActiveAt === null ? "—" : formatTimestamp(row.original.lastActiveAt)}
      </div>
    ),
  }),
]);

type WeeklyRow = AdminMetricsView["weekly"][number];
const weekColumn = createColumnHelper<DataTableFeatures, WeeklyRow>();
const numeric = (
  id: keyof WeeklyRow,
  header: string,
  format: (value: number) => string = formatNumber,
) =>
  weekColumn.display({
    id,
    header: () => <div className="text-right">{header}</div>,
    cell: ({ row }) => (
      <div className="text-right font-mono text-xs tabular-nums">
        {format(Number(row.original[id]))}
      </div>
    ),
  });
const weekColumns = weekColumn.columns([
  weekColumn.display({
    id: "week",
    header: "Week of",
    cell: ({ row }) => <span className="font-mono text-xs">{row.original.week}</span>,
  }),
  numeric("newUsers", "New users"),
  numeric("totalUsers", "Users"),
  numeric("newInstallations", "New installs"),
  numeric("totalInstallations", "Installs"),
  numeric("activeInstallations", "Active installs"),
  numeric("reviews", "Reviews"),
  numeric("agentRuns", "Agent runs"),
  numeric("llmCostUsd", "LLM spend", (value) => usd(value)),
]);

function MetricsDashboard({ data }: { readonly data: AdminMetricsView }) {
  const { users, installations, revenue, usage, weekly } = data;
  const previous = `previous ${data.windowDays}d`;
  const newestFirst = weekly.toReversed();

  return (
    <>
      <Section
        title="Growth"
        description={`Sign-ups and activity. Changes compare the last ${data.windowDays} days with the ${data.windowDays} before.`}
      >
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label="Users"
            value={formatNumber(users.total)}
            icon={Users}
            delta={users.newGrowth}
            deltaLabel={`new users vs ${previous}`}
            hint={`${formatNumber(users.new30d)} signed up in the last ${data.windowDays} days`}
          />
          <KpiCard
            label="Monthly active users"
            value={formatNumber(users.active30d)}
            icon={UserCheck}
            hint={`${formatNumber(users.active1d)} today · ${formatNumber(users.active7d)} this week · ${formatPercent(users.stickiness)} DAU/MAU`}
          />
          <KpiCard
            label="Installations"
            value={formatNumber(installations.total)}
            icon={Building2}
            delta={installations.newGrowth}
            deltaLabel={`new installs vs ${previous}`}
            hint={`${formatNumber(installations.new30d)} new · ${formatNumber(installations.organizations)} orgs · ${formatNumber(installations.personal)} personal`}
          />
          <KpiCard
            label="Active installations"
            value={formatNumber(installations.active30d)}
            icon={Activity}
            delta={installations.activeGrowth}
            deltaLabel={`vs ${previous}`}
            hint={`${formatPercent(installations.activationRate)} of installations ran an agent`}
          />
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard title="Total users" description="Accounts at the end of each week.">
            <WeeklyChart weekly={weekly} dataKey="totalUsers" label="Users" kind="area" />
          </ChartCard>
          <ChartCard
            title="Total installations"
            description="GitHub accounts with the app installed, by week."
          >
            <WeeklyChart
              weekly={weekly}
              dataKey="totalInstallations"
              label="Installations"
              kind="area"
              color="var(--chart-2)"
            />
          </ChartCard>
          <ChartCard title="New users per week" description="Sign-ups in each week.">
            <WeeklyChart weekly={weekly} dataKey="newUsers" label="New users" kind="bar" />
          </ChartCard>
          <ChartCard
            title="Active installations per week"
            description="Installations with at least one agent run that week."
          >
            <WeeklyChart
              weekly={weekly}
              dataKey="activeInstallations"
              label="Active installations"
              kind="bar"
              color="var(--chart-2)"
            />
          </ChartCard>
        </div>
      </Section>

      <Section
        title="Revenue"
        description="Self-serve subscriptions at list price; yearly plans count as a twelfth per month."
      >
        {revenue.billingEnabled ? null : (
          <Card>
            <CardContent className="p-5 text-sm text-muted-foreground">
              Billing is off (self-hosted), so every installation runs on Business and nothing is
              charged.
            </CardContent>
          </Card>
        )}
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label="MRR"
            value={money(revenue.mrrUsd)}
            icon={CircleDollarSign}
            hint={`${money(revenue.arrUsd)} ARR`}
          />
          <KpiCard
            label="Paying installations"
            value={formatNumber(revenue.paying)}
            icon={CreditCard}
            hint={`${formatPercent(revenue.conversionRate)} of installations · ${formatNumber(revenue.trialing)} trialing`}
          />
          <KpiCard
            label="ARPA"
            value={revenue.arpaUsd === null ? "—" : money(revenue.arpaUsd)}
            icon={Landmark}
            hint="MRR per paying self-serve installation"
          />
          <KpiCard
            label="At risk"
            value={formatNumber(revenue.pastDue + revenue.cancelingAtPeriodEnd)}
            icon={AlertTriangle}
            hint={`${formatNumber(revenue.pastDue)} past due · ${formatNumber(revenue.cancelingAtPeriodEnd)} canceling`}
          />
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard
            title="Plan mix"
            description="Installations on each effective plan, overrides included."
          >
            <PlanMixChart byTier={revenue.byTier} />
          </ChartCard>
          <SubscriptionsCard revenue={revenue} llmCost30dUsd={usage.llmCost30dUsd} />
        </div>
      </Section>

      <Section
        title="Usage"
        description={`What installations did with cucabot in the last ${data.windowDays} days.`}
      >
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label="Reviews"
            value={formatNumber(usage.reviews30d)}
            icon={ScanSearch}
            delta={usage.reviewsGrowth}
            deltaLabel={`vs ${previous}`}
            hint={`${formatNumber(usage.pullRequestsReviewed30d)} pull requests reviewed`}
          />
          <KpiCard
            label="Findings acted on"
            value={formatPercent(usage.actedOnRate)}
            icon={GitPullRequestArrow}
            hint={`${formatNumber(usage.findingsActedOn30d)} fixed of ${formatNumber(usage.findings30d)} raised`}
          />
          <KpiCard
            label="LLM spend"
            value={usd(usage.llmCost30dUsd)}
            icon={Coins}
            delta={usage.llmCostGrowth}
            deltaLabel={`vs ${previous}`}
            upIsGood={false}
            hint={`${usage.costPerReviewUsd === null ? "—" : usd(usage.costPerReviewUsd, 3)} per review · ${usd(usage.llmCostMonthUsd)} this month`}
          />
          <KpiCard
            label="Agent runs"
            value={formatNumber(usage.agentRuns30d)}
            icon={TrendingUp}
            hint={`${formatPercent(usage.failureRate)} failed · ${compact(usage.inputTokens30d + usage.outputTokens30d)} tokens`}
          />
          <KpiCard
            label="Avg review time"
            value={usage.avgReviewSeconds === null ? "—" : formatDuration(usage.avgReviewSeconds)}
            icon={Timer}
          />
          <KpiCard
            label="Repositories"
            value={formatNumber(installations.enabledRepositories)}
            icon={FolderGit2}
            hint={`enabled of ${formatNumber(installations.repositories)} · ${formatNumber(installations.indexedRepositories)} indexed`}
          />
          <KpiCard
            label="Members"
            value={formatNumber(installations.members)}
            icon={Users}
            hint={`${installations.avgMembers === null ? "—" : installations.avgMembers.toFixed(1)} per installation`}
          />
          <KpiCard
            label="Suspended installations"
            value={formatNumber(installations.suspended)}
            icon={XCircle}
          />
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <ChartCard title="Reviews per week" description="Succeeded pull request reviews.">
            <WeeklyChart weekly={weekly} dataKey="reviews" label="Reviews" kind="bar" />
          </ChartCard>
          <ChartCard
            title="LLM spend per week"
            description="Estimated model cost, all installations."
          >
            <WeeklyChart
              weekly={weekly}
              dataKey="llmCostUsd"
              label="LLM spend (USD)"
              kind="bar"
              color="var(--chart-4)"
              unit="usd"
            />
          </ChartCard>
        </div>
      </Section>

      <Section
        title="Installations and service"
        description={`The busiest installations over the last ${data.windowDays} days, and how the service is running.`}
      >
        <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Top installations</CardTitle>
              <CardDescription>By agent runs in the last {data.windowDays} days.</CardDescription>
            </CardHeader>
            <CardContent>
              <DataTable
                data={data.topInstallations}
                columns={topColumns}
                empty={
                  <EmptyState
                    icon={Building2}
                    title="No activity yet"
                    description="Installations appear here once cucabot runs for them."
                  />
                }
              />
            </CardContent>
          </Card>
          <ServiceHealthCard service={data.service} />
        </div>
      </Section>

      <Section title="Weekly data" description="Every number behind the charts, newest week first.">
        <Card>
          <CardContent className="p-5">
            <DataTable
              data={newestFirst}
              columns={weekColumns}
              pageSize={12}
              empty={
                <EmptyState
                  icon={TrendingUp}
                  title="No weeks yet"
                  description="Weekly numbers appear once there is data."
                />
              }
            />
          </CardContent>
        </Card>
      </Section>
    </>
  );
}

function AdminMetricsPage() {
  const { me, queries } = Route.useRouteContext();
  const query = useQuery({ ...queries.adminMetrics(), enabled: me.isSuperAdmin === true });

  if (me.isSuperAdmin !== true) {
    return <SuperAdminRequired />;
  }
  if (query.isPending) {
    return <PageSkeleton />;
  }

  return (
    <Page>
      <AdminHeader
        section="metrics"
        title="Company metrics"
        description="Growth, revenue, usage and service health across every installation."
        actions={
          <>
            {query.data === undefined ? null : (
              <Badge variant="outline" className="font-normal text-muted-foreground">
                Updated {formatTimestamp(query.data.generatedAt)}
              </Badge>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              <RefreshCw className={query.isFetching ? "animate-spin" : undefined} />
              Refresh
            </Button>
          </>
        }
      />
      {query.data === undefined ? (
        <EmptyState
          icon={AlertTriangle}
          title="Couldn't load metrics"
          description={query.error?.message ?? "Try refreshing."}
        />
      ) : (
        <MetricsDashboard data={query.data} />
      )}
    </Page>
  );
}
