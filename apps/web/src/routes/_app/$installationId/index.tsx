import { formatHours, formatNumber, formatPercent } from "@cucabot/client";
import type { OverviewView } from "@cucabot/contract";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@cucabot/ui/components/table";
import { ToggleGroup, ToggleGroupItem } from "@cucabot/ui/components/toggle-group";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  CheckCheck,
  Clock3,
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
} from "#components/charts";
import { KpiCard } from "#components/kpi-card";
import { Page, PageHeader } from "#components/page";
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

function ChartCard({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description: string;
  readonly children: React.ReactNode;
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

function OverviewPage() {
  const { installationId } = Route.useParams();
  const { days, repo } = Route.useSearch();
  const { queries } = Route.useRouteContext();
  const { data } = useSuspenseQuery(queries.insights(installationId, days, repo));
  const { data: repositories } = useSuspenseQuery(queries.repositories(installationId));
  const { data: billing } = useSuspenseQuery(queries.billing(installationId));
  const activeRepo = repositories.find((candidate) => candidate.id === repo);
  const { cycleTime, findings, pulls } = data;
  const effectiveDays = data.sinceDays;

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
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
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
          hint="fixed ÷ (fixed + dismissed)"
          icon={CheckCheck}
        />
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
          <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
            <ChartCard title="Agent runs" description="Reviews, summaries, fixes and indexing.">
              <AgentRunsChart agents={data.agents} />
            </ChartCard>
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Top contributors</CardTitle>
                <CardDescription>By pull requests opened.</CardDescription>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead>Author</TableHead>
                      <TableHead className="text-right">PRs</TableHead>
                      <TableHead className="text-right">Merge</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.contributors.slice(0, 8).map((contributor) => (
                      <TableRow key={contributor.author}>
                        <TableCell className="font-mono text-[13px]">
                          {contributor.author}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {contributor.opened}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatHours(contributor.medianHoursToMerge)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </div>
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
