import { formatHours, formatNumber, formatPercent } from "@cucabot/client";
import type { OverviewView } from "@cucabot/contract";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import { ToggleGroup, ToggleGroupItem } from "@cucabot/ui/components/toggle-group";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  CheckCheck,
  Clock3,
  Coins,
  GitMerge,
  GitPullRequestArrow,
  Lock,
  ScanSearch,
  Timer,
  TrendingUp,
} from "lucide-react";
import {
  AgentRunsChart,
  FindingsByCategoryChart,
  FindingsBySeverityChart,
  FindingsTrendChart,
} from "#components/charts";
import { CalibrationCard } from "#components/calibration-card";
import { DataTable, type DataTableFeatures } from "#components/data-table";
import { KpiCard } from "#components/kpi-card";
import { Page, PageHeader } from "#components/page";
import { SetupChecklist } from "#components/setup-checklist";
import { EmptyState } from "#components/states";
import { DAY_RANGES, OverviewSearch } from "#lib/search";

export const Route = createFileRoute("/_app/$installationId/")({
  validateSearch: OverviewSearch,
  loaderDeps: ({ search }) => ({ days: search.days, repo: search.repo }),
  loader: ({ context, params, deps }) =>
    context.queryClient.ensureQueryData(
      context.queries.insights(params.installationId, deps.days, deps.repo),
    ),
  head: () => ({ meta: [{ title: "Overview · cucabot" }] }),
  component: OverviewPage,
});

function PeriodFilter({
  days,
  maxDays,
  repo,
}: {
  readonly days: number;
  readonly maxDays: number | null;
  readonly repo: number | undefined;
}) {
  const navigate = useNavigate({ from: Route.fullPath });
  const activeValue = maxDays !== null && days > maxDays ? String(maxDays) : String(days);
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      value={activeValue}
      onValueChange={(value) => {
        const range = DAY_RANGES.find((candidate) => String(candidate) === value);
        if (range !== undefined && (maxDays === null || range <= maxDays)) {
          void navigate({ search: repo === undefined ? { days: range } : { days: range, repo } });
        }
      }}
      aria-label="Period"
    >
      {DAY_RANGES.map((range) => {
        const locked = maxDays !== null && range > maxDays;
        return (
          <ToggleGroupItem
            key={range}
            value={String(range)}
            disabled={locked}
            title={locked ? `Requires a plan with ${range}+ days insights history` : undefined}
            className="gap-1 px-3 font-mono text-xs"
          >
            {locked ? <Lock className="size-3" /> : null}
            {range}d
          </ToggleGroupItem>
        );
      })}
    </ToggleGroup>
  );
}

const hasActivity = (data: OverviewView) =>
  data.pulls.opened > 0 || data.findings.total > 0 || data.agents.length > 0;

const contributorColumn = createColumnHelper<
  DataTableFeatures,
  OverviewView["contributors"][number]
>();
const contributorColumns = contributorColumn.columns([
  contributorColumn.display({
    id: "author",
    header: "Author",
    cell: ({ row }) => <span className="font-mono text-[13px]">{row.original.author}</span>,
  }),
  contributorColumn.display({
    id: "opened",
    header: () => <div className="text-right">PRs</div>,
    cell: ({ row }) => <div className="text-right tabular-nums">{row.original.opened}</div>,
  }),
  contributorColumn.display({
    id: "merge",
    header: () => <div className="text-right">Merge</div>,
    cell: ({ row }) => (
      <div className="text-right tabular-nums">{formatHours(row.original.medianHoursToMerge)}</div>
    ),
  }),
]);

function ChartCard({
  title,
  description,
  fill = false,
  children,
}: {
  readonly title: string;
  readonly description: string;
  /** Grow to share the height of a stacked column (pair with `FILL_CHART`). */
  readonly fill?: boolean;
  readonly children: React.ReactNode;
}) {
  return (
    <Card className={fill ? "flex-1" : undefined}>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className={fill ? "flex flex-1 flex-col" : undefined}>{children}</CardContent>
    </Card>
  );
}

/** Chart classes that grow into a `fill` ChartCard, never shorter than the default. */
const FILL_CHART = "h-auto min-h-56 flex-1 aspect-auto";

function OverviewPage() {
  const { installationId } = Route.useParams();
  const { days, repo } = Route.useSearch();
  const { queries, api, isAdmin } = Route.useRouteContext();
  const { data } = useSuspenseQuery(queries.insights(installationId, days, repo));
  const { data: repositories } = useSuspenseQuery(queries.repositories(installationId));
  const { data: billing } = useSuspenseQuery(queries.billing(installationId));
  const activeRepo = repositories.find((candidate) => candidate.id === repo);
  const { cycleTime, findings, pulls } = data;
  const effectiveDays = data.sinceDays;
  // Seven KPIs leave one orphaned in a 3-column grid; with spend, use 4 columns
  // and let the spend card span two so every row is full.
  const showSpend =
    data.usage !== undefined && data.usage.inputTokens + data.usage.outputTokens > 0;
  const showTrend = data.trends !== undefined && data.trends.length > 0;
  const showCalibration =
    data.categoryAcceptance !== undefined && data.categoryAcceptance.length > 0;

  return (
    <Page>
      <PageHeader
        title="Overview"
        description={
          activeRepo === undefined
            ? `Review activity across all repositories in the last ${effectiveDays} days.`
            : `Review activity for ${activeRepo.owner}/${activeRepo.name} in the last ${effectiveDays} days.`
        }
        actions={
          <PeriodFilter
            days={effectiveDays}
            maxDays={billing.limits.insightsHistoryDays}
            repo={repo}
          />
        }
      />
      <SetupChecklist installationId={installationId} repositories={repositories} />
      <div
        className={
          showSpend
            ? "grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
            : "grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
        }
      >
        <KpiCard
          label="Pull requests"
          value={formatNumber(pulls.opened)}
          hint={`${formatNumber(pulls.open)} still open`}
          icon={GitPullRequestArrow}
        />
        <KpiCard label="Merged" value={formatNumber(pulls.merged)} icon={GitMerge} />
        <KpiCard
          label="Time to first review"
          value={formatHours(cycleTime.timeToFirstReview.medianHours)}
          hint={`median · p75 ${formatHours(cycleTime.timeToFirstReview.p75Hours)}`}
          icon={Timer}
        />
        <KpiCard
          label="Time to merge"
          value={formatHours(cycleTime.timeToMerge.medianHours)}
          hint={`median · review → merge ${formatHours(cycleTime.reviewToMerge.medianHours)}`}
          icon={Clock3}
        />
        <KpiCard label="Findings" value={formatNumber(findings.total)} icon={ScanSearch} />
        <KpiCard
          label="Acted on"
          value={formatPercent(findings.acceptanceRate)}
          hint="(fixed + resolved) ÷ closed"
          icon={CheckCheck}
        />
        {showSpend && data.usage !== undefined ? (
          <KpiCard
            className="sm:col-span-2"
            label="Estimated LLM spend"
            value={`$${data.usage.estimatedCostUsd.toFixed(2)}`}
            hint={`${formatNumber(data.usage.inputTokens + data.usage.outputTokens)} tokens${
              data.usage.inputTokens > 0 && data.usage.cachedInputTokens > 0
                ? ` · ${Math.round((data.usage.cachedInputTokens / data.usage.inputTokens) * 100)}% cached`
                : ""
            }`}
            icon={Coins}
          />
        ) : null}
      </div>

      {hasActivity(data) ? (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard title="Findings by severity" description="Issues raised in reviews.">
              <FindingsBySeverityChart bySeverity={findings.bySeverity} />
            </ChartCard>
            <ChartCard title="Findings by category" description="What cucabot catches most.">
              <FindingsByCategoryChart byCategory={findings.byCategory} />
            </ChartCard>
          </div>
          <div
            className={
              showCalibration ? "grid gap-4 lg:grid-cols-[2fr_1fr]" : "flex flex-col gap-4"
            }
          >
            <div className="flex flex-col gap-4">
              {showTrend ? (
                <ChartCard
                  title="Findings & signal trend"
                  description="Findings raised, acted on, and dismissed over time."
                  fill
                >
                  <FindingsTrendChart trends={data.trends ?? []} className={FILL_CHART} />
                </ChartCard>
              ) : null}
              <ChartCard
                title="Agent runs"
                description="Reviews, summaries, fixes and indexing."
                fill
              >
                <AgentRunsChart agents={data.agents} className={FILL_CHART} />
              </ChartCard>
            </div>
            {showCalibration ? (
              <CalibrationCard
                installationId={installationId}
                repoId={repo}
                data={data}
                api={api}
                queries={queries}
                isAdmin={isAdmin}
              />
            ) : null}
          </div>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Top contributors</CardTitle>
              <CardDescription>By pull requests opened.</CardDescription>
            </CardHeader>
            <CardContent>
              <DataTable
                data={data.contributors}
                columns={contributorColumns}
                pageSize={8}
                empty={<p className="text-muted-foreground">No contributors in this period.</p>}
              />
            </CardContent>
          </Card>
        </>
      ) : (
        <EmptyState
          icon={TrendingUp}
          title={`No activity in the last ${days} days`}
          description="Enable a repository in Repositories and open a pull request to see cucabot in action."
        />
      )}
    </Page>
  );
}
