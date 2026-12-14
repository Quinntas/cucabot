import { formatNumber, formatPercent } from "@cucabot/client";
import type { ImpactView } from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CircleCheck, CircleSlash, OctagonAlert, ShieldCheck, Target } from "lucide-react";
import { ImpactTrendChart } from "#components/charts";
import { DataTable, type DataTableFeatures } from "#components/data-table";
import { KpiCard } from "#components/kpi-card";
import { Page, PageHeader } from "#components/page";
import { EmptyState } from "#components/states";
import { OverviewSearch } from "#lib/search";

export const Route = createFileRoute("/_app/$installationId/impact")({
  validateSearch: OverviewSearch,
  loaderDeps: ({ search }) => ({ days: search.days, repo: search.repo }),
  loader: ({ context, params, deps }) =>
    context.queryClient.ensureQueryData(
      context.queries.impact(params.installationId, deps.days, deps.repo),
    ),
  head: () => ({ meta: [{ title: "Impact · cucabot" }] }),
  component: ImpactPage,
});

type Bucket = ImpactView["bySeverity"][number];

const bucketColumn = createColumnHelper<DataTableFeatures, Bucket>();
const bucketColumns = (label: string) =>
  bucketColumn.columns([
    bucketColumn.display({
      id: "key",
      header: label,
      cell: ({ row }) => <span className="font-mono text-[13px]">{row.original.key}</span>,
    }),
    bucketColumn.display({
      id: "total",
      header: () => <div className="text-right">Raised</div>,
      cell: ({ row }) => <div className="text-right tabular-nums">{row.original.total}</div>,
    }),
    bucketColumn.display({
      id: "fixed",
      header: () => <div className="text-right">Fixed</div>,
      cell: ({ row }) => <div className="text-right tabular-nums">{row.original.fixed}</div>,
    }),
    bucketColumn.display({
      id: "rate",
      header: () => <div className="text-right">Resolution</div>,
      cell: ({ row }) => (
        <div className="text-right tabular-nums">{formatPercent(row.original.resolutionRate)}</div>
      ),
    }),
  ]);

type Rule = ImpactView["topRules"][number];
const ruleColumn = createColumnHelper<DataTableFeatures, Rule>();
const ruleColumns = ruleColumn.columns([
  ruleColumn.display({
    id: "pattern",
    header: "Rule",
    cell: ({ row }) => (
      <div className="flex max-w-xl flex-col gap-1">
        <span className="text-[13px]">{row.original.pattern}</span>
        <span className="font-mono text-xs text-muted-foreground">{row.original.category}</span>
      </div>
    ),
  }),
  ruleColumn.display({
    id: "applied",
    header: () => <div className="text-right">Applied</div>,
    cell: ({ row }) => <div className="text-right tabular-nums">{row.original.appliedCount}</div>,
  }),
  ruleColumn.display({
    id: "confirmed",
    header: () => <div className="text-right">Confirmed</div>,
    cell: ({ row }) => (
      <div className="text-right tabular-nums">{row.original.reinforcedCount}</div>
    ),
  }),
  ruleColumn.display({
    id: "dismissed",
    header: () => <div className="text-right">Dismissed</div>,
    cell: ({ row }) => <div className="text-right tabular-nums">{row.original.weakenedCount}</div>,
  }),
  ruleColumn.display({
    id: "hit",
    header: () => <div className="text-right">Hit rate</div>,
    cell: ({ row }) => (
      <div className="text-right tabular-nums">{formatPercent(row.original.hitRate)}</div>
    ),
  }),
]);

function ImpactPage() {
  const { installationId } = Route.useParams();
  const { days, repo } = Route.useSearch();
  const { queries } = Route.useRouteContext();
  const { data } = useSuspenseQuery(queries.impact(installationId, days, repo));
  const { totals } = data;
  const settled = totals.fixed + totals.dismissed + totals.unaddressed;

  return (
    <Page>
      <PageHeader
        title="Impact"
        description={`Whether review findings got fixed, in the last ${data.sinceDays} days. When a pull request merges, cucabot checks each open finding one last time.`}
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Resolution rate"
          value={formatPercent(data.resolutionRate)}
          hint={`${formatNumber(totals.fixed)} of ${formatNumber(settled)} settled findings fixed`}
          icon={Target}
        />
        <KpiCard
          label="Blockers fixed"
          value={`${formatNumber(totals.blockersFixed)} / ${formatNumber(totals.blockersCaught)}`}
          hint="Blocking findings caught and fixed"
          icon={ShieldCheck}
        />
        <KpiCard
          label="Shipped unaddressed"
          value={formatNumber(totals.unaddressed)}
          hint="Still open when the pull request merged"
          icon={OctagonAlert}
        />
        <KpiCard
          label="Dismissed"
          value={formatNumber(totals.dismissed)}
          hint={`${formatNumber(totals.open)} still open`}
          icon={CircleSlash}
        />
      </div>

      {totals.findings === 0 ? (
        <EmptyState
          icon={CircleCheck}
          title={`No findings in the last ${days} days`}
          description="Impact fills in as cucabot reviews pull requests and they merge."
        />
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Raised vs fixed</CardTitle>
              <CardDescription>
                Findings raised per week, and findings fixed per week.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ImpactTrendChart weekly={data.weekly} />
            </CardContent>
          </Card>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">By severity</CardTitle>
                <CardDescription>
                  Resolution = fixed ÷ (fixed + dismissed + unaddressed).
                </CardDescription>
              </CardHeader>
              <CardContent>
                <DataTable
                  data={data.bySeverity}
                  columns={bucketColumns("Severity")}
                  pageSize={6}
                  empty={<p className="text-muted-foreground">No findings.</p>}
                />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className="text-base">By category</CardTitle>
                <CardDescription>Where reviews change code most.</CardDescription>
              </CardHeader>
              <CardContent>
                <DataTable
                  data={data.byCategory}
                  columns={bucketColumns("Category")}
                  pageSize={6}
                  empty={<p className="text-muted-foreground">No findings.</p>}
                />
              </CardContent>
            </Card>
          </div>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Recent fixes</CardTitle>
              <CardDescription>Findings the team fixed most recently.</CardDescription>
            </CardHeader>
            <CardContent>
              {data.recentFixes.length === 0 ? (
                <p className="text-muted-foreground">No fixes yet in this period.</p>
              ) : (
                <ul className="flex flex-col divide-y">
                  {data.recentFixes.map((fix) => (
                    <li key={fix.id} className="flex items-center justify-between gap-4 py-2">
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate text-[13px]">{fix.title}</span>
                        <span className="truncate font-mono text-xs text-muted-foreground">
                          {fix.repo}#{fix.prNumber} · {fix.path}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {fix.blocker ? <Badge variant="destructive">blocker</Badge> : null}
                        <Badge variant="outline">{fix.severity}</Badge>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Learned rules</CardTitle>
              <CardDescription>
                How often each rule was used in reviews, confirmed by fixes, or contradicted by
                dismissals. Manage rules on the{" "}
                <Link
                  to="/$installationId/memory"
                  params={{ installationId }}
                  className="underline underline-offset-4"
                >
                  Memory
                </Link>{" "}
                page.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <DataTable
                data={data.topRules}
                columns={ruleColumns}
                pageSize={10}
                empty={<p className="text-muted-foreground">No rule activity yet.</p>}
              />
            </CardContent>
          </Card>
        </>
      )}
    </Page>
  );
}
