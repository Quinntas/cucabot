import { AGENT_RUN_LABELS, formatDuration, formatTimestamp } from "@cucabot/client";
import { AgentRunKind, type RepositoryView, type RunView } from "@cucabot/contract";
import { Button } from "@cucabot/ui/components/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@cucabot/ui/components/select";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Activity, ArrowUpRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { StatusBadge } from "#components/badges";
import { DataTable, type DataTableFeatures } from "#components/data-table";
import { Page, PageHeader } from "#components/page";
import { RerunReviewButton } from "#components/rerun-review-button";
import { EmptyState } from "#components/states";
import { ActivitySearch } from "#lib/search";

export const Route = createFileRoute("/_app/$installationId/activity")({
  validateSearch: ActivitySearch,
  loaderDeps: ({ search }) => ({ kind: search.kind, repo: search.repo }),
  loader: ({ context, params, deps }) =>
    Promise.all([
      context.queryClient.ensureQueryData(
        context.queries.runs(params.installationId, deps.kind, deps.repo),
      ),
      context.queryClient.ensureQueryData(context.queries.repositories(params.installationId)),
    ]),
  head: () => ({ meta: [{ title: "Activity · cucabot" }] }),
  component: ActivityPage,
});

function RunningDuration({
  baseMillis,
  syncedAt,
}: {
  readonly baseMillis: number;
  readonly syncedAt: number;
}) {
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, []);

  const elapsedMillis =
    now !== null && syncedAt > 0 ? baseMillis + Math.max(0, now - syncedAt) : baseMillis;
  return (
    <span className="font-mono text-xs tabular-nums">{formatDuration(elapsedMillis / 1000)}</span>
  );
}

const helper = createColumnHelper<DataTableFeatures, RunView>();

const runColumns = (
  installationId: number,
  repositories: ReadonlyMap<number, RepositoryView>,
  syncedAt: number,
) =>
  helper.columns([
    helper.accessor("createdAt", {
      header: "When",
      sortFn: "datetime",
      cell: ({ getValue }) => (
        <span className="whitespace-nowrap text-muted-foreground">
          {formatTimestamp(getValue())}
        </span>
      ),
    }),
    helper.accessor("kind", {
      header: "Agent",
      cell: ({ getValue }) => (
        <span className="font-medium">{AGENT_RUN_LABELS[getValue()] ?? getValue()}</span>
      ),
    }),
    helper.accessor("status", {
      header: "Status",
      cell: ({ getValue }) => <StatusBadge status={getValue()} />,
    }),
    helper.accessor((run) => repositories.get(run.repoId ?? -1)?.name ?? "", {
      id: "target",
      header: "Target",
      cell: ({ row }) => {
        const repository = repositories.get(row.original.repoId ?? -1);
        if (repository === undefined) {
          return <span className="text-muted-foreground">—</span>;
        }
        const base = `https://github.com/${repository.owner}/${repository.name}`;
        return (
          <a
            className="font-mono text-[13px] hover:underline"
            href={row.original.prNumber === null ? base : `${base}/pull/${row.original.prNumber}`}
            target="_blank"
            rel="noreferrer"
          >
            {repository.name}
            {row.original.prNumber === null ? "" : `#${row.original.prNumber}`}
          </a>
        );
      },
    }),
    helper.accessor((run) => run.summary ?? "", {
      id: "summary",
      header: "Summary",
      enableSorting: false,
      cell: ({ getValue }) => (
        <span className="line-clamp-1 max-w-md text-muted-foreground" title={getValue()}>
          {getValue() || "—"}
        </span>
      ),
    }),
    helper.accessor((run) => run.model ?? "", {
      id: "model",
      header: "Model",
      cell: ({ getValue }) => <span className="font-mono text-xs">{getValue() || "—"}</span>,
    }),
    helper.accessor("durationMillis", {
      header: "Duration",
      cell: ({ getValue, row }) =>
        row.original.status === "running" ? (
          <RunningDuration baseMillis={getValue()} syncedAt={syncedAt} />
        ) : (
          <span className="font-mono text-xs tabular-nums">
            {formatDuration(getValue() / 1000)}
          </span>
        ),
    }),
    helper.display({
      id: "details",
      header: "",
      cell: ({ row }) =>
        row.original.kind === "review" && row.original.status !== "running" ? (
          <div className="flex justify-end gap-1">
            {row.original.prNumber !== null ? (
              <RerunReviewButton
                installationId={installationId}
                reviewId={row.original.id}
                prNumber={row.original.prNumber}
                size="xs"
              />
            ) : null}
            <Button size="xs" variant="ghost" asChild>
              <Link
                to="/$installationId/reviews/$reviewId"
                params={{ installationId, reviewId: row.original.id }}
              >
                Details
                <ArrowUpRight className="size-3" />
              </Link>
            </Button>
          </div>
        ) : null,
    }),
  ]);

const ALL = "all";

function ActivityPage() {
  const { installationId } = Route.useParams();
  const { kind, repo } = Route.useSearch();
  const { queries } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const { data: runs, dataUpdatedAt } = useSuspenseQuery(queries.runs(installationId, kind, repo));
  const { data: repositories } = useSuspenseQuery(queries.repositories(installationId));
  const activeRepo = repositories.find((candidate) => candidate.id === repo);
  const runningCount = runs.filter((run) => run.status === "running").length;
  const columns = useMemo(
    () =>
      runColumns(
        installationId,
        new Map(repositories.map((repository) => [repository.id, repository])),
        dataUpdatedAt,
      ),
    [installationId, repositories, dataUpdatedAt],
  );

  const kindFilter = (
    <Select
      value={kind ?? ALL}
      onValueChange={(value) => {
        const next = AgentRunKind.literals.find((literal) => literal === value);
        void navigate({
          search: {
            ...(next === undefined ? {} : { kind: next }),
            ...(repo === undefined ? {} : { repo }),
          },
        });
      }}
    >
      <SelectTrigger className="w-48" aria-label="Filter by agent">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>All agents</SelectItem>
        {AgentRunKind.literals.map((literal) => (
          <SelectItem key={literal} value={literal}>
            {AGENT_RUN_LABELS[literal] ?? literal}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  const scopeSummary =
    activeRepo === undefined
      ? "Everything cucabot is doing and did across all repositories."
      : `Everything cucabot is doing and did in ${activeRepo.owner}/${activeRepo.name}.`;
  const refreshSummary =
    runningCount > 0
      ? `${runningCount} running · refreshes every 5 seconds.`
      : "Refreshes every 30 seconds.";

  return (
    <Page>
      <PageHeader title="Activity" description={`${scopeSummary} ${refreshSummary}`} />
      <DataTable
        data={runs}
        columns={columns}
        autoResetPageIndex={false}
        resetPageKey={`${kind ?? ALL}:${repo ?? ALL}`}
        searchPlaceholder="Search activity"
        toolbar={kindFilter}
        empty={
          <EmptyState
            icon={Activity}
            title="No activity yet"
            description="Runs show up here as soon as cucabot reviews a pull request or indexes an enabled repository."
          />
        }
      />
    </Page>
  );
}
