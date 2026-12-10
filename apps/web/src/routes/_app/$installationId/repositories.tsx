import { formatTimestamp, queryKeys, shortSha } from "@cucabot/client";
import { BRAND, type RepositoryView } from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import { Spinner } from "@cucabot/ui/components/spinner";
import { Switch } from "@cucabot/ui/components/switch";
import { Tabs, TabsList, TabsTrigger } from "@cucabot/ui/components/tabs";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { ExternalLink, FolderGit2, Globe, Lock, Network, RefreshCw, Settings2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";
import { DataTable, type DataTableFeatures } from "#components/data-table";
import { DryRunButton } from "#components/dry-run-button";
import { Page, PageHeader } from "#components/page";
import { EmptyState } from "#components/states";

export const Route = createFileRoute("/_app/$installationId/repositories")({
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(context.queries.repositories(params.installationId)),
  head: () => ({ meta: [{ title: "Repositories · cucabot" }] }),
  component: RepositoriesPage,
});

type FilterTab = "all" | "enabled" | "disabled";

const helper = createColumnHelper<DataTableFeatures, RepositoryView>();

function EnableSwitch({
  repository,
  isAdmin,
}: {
  readonly repository: RepositoryView;
  readonly isAdmin: boolean;
}) {
  const { api } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const toggle = useMutation({
    mutationFn: (enabled: boolean) =>
      api.setRepositoryEnabled(repository.installationId, repository.id, enabled),
    onSuccess: async (_result, enabled) => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.repositories(repository.installationId),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.billing(repository.installationId),
        }),
      ]);
      toast.success(
        enabled
          ? `Enabled cucabot on ${repository.name}`
          : `Disabled cucabot on ${repository.name}`,
      );
    },
    onError: (error) => toast.error(error.message),
  });
  return (
    <Switch
      checked={repository.enabled}
      disabled={!isAdmin || toggle.isPending}
      aria-label={`Enable cucabot on ${repository.name}`}
      onCheckedChange={(checked) => toggle.mutate(checked)}
    />
  );
}

function ReindexButton({
  repository,
  isAdmin,
}: {
  readonly repository: RepositoryView;
  readonly isAdmin: boolean;
}) {
  const { api } = Route.useRouteContext();
  const reindex = useMutation({
    mutationFn: () => api.reindex(repository.installationId, repository.id),
    onSuccess: (result) =>
      toast.success(`Re-indexing ${repository.name} at ${shortSha(result.sha)}`),
    onError: (error) => toast.error(error.message),
  });
  return (
    <AdminButton
      isAdmin={isAdmin}
      size="sm"
      variant="outline"
      disabled={!repository.enabled || reindex.isPending}
      onClick={() => reindex.mutate()}
    >
      <Network />
      Re-index
    </AdminButton>
  );
}

const repositoryColumns = (isAdmin: boolean) =>
  helper.columns([
    helper.accessor("enabled", {
      header: "Enabled",
      cell: ({ row }) => <EnableSwitch repository={row.original} isAdmin={isAdmin} />,
    }),
    helper.accessor((repository) => `${repository.owner}/${repository.name}`, {
      id: "name",
      header: "Repository",
      cell: ({ row, getValue }) => (
        <div className="flex items-center gap-2">
          <a
            href={`https://github.com/${getValue()}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 font-medium hover:underline"
          >
            {row.original.private ? (
              <Lock className="size-3.5 text-muted-foreground" aria-label="Private" />
            ) : (
              <Globe className="size-3.5 text-muted-foreground" aria-label="Public" />
            )}
            {getValue()}
          </a>
          {row.original.enabled ? (
            <Badge
              variant="outline"
              className="border-transparent bg-success/15 text-xs text-success"
            >
              Active
            </Badge>
          ) : null}
        </div>
      ),
    }),
    helper.accessor("defaultBranch", {
      header: "Default branch",
      cell: ({ getValue }) => <span className="font-mono text-xs">{getValue()}</span>,
    }),
    helper.accessor((repository) => repository.indexedAt ?? "", {
      id: "indexed",
      header: "Code graph",
      cell: ({ row }) =>
        row.original.indexedAt === null ? (
          <Badge variant="outline" className="text-muted-foreground">
            Not indexed
          </Badge>
        ) : (
          <span className="text-[13px]">
            <span className="font-mono">{shortSha(row.original.indexedSha)}</span>
            <span className="text-muted-foreground">
              {" "}
              · {formatTimestamp(row.original.indexedAt)}
            </span>
          </span>
        ),
    }),
    helper.display({
      id: "actions",
      header: () => <div className="text-right">Actions</div>,
      cell: ({ row }) => (
        <div className="flex justify-end gap-1.5 whitespace-nowrap">
          {row.original.indexedAt !== null ? (
            <Button size="sm" variant="ghost" asChild>
              <Link
                to="/$installationId/code-graph"
                params={{ installationId: row.original.installationId }}
                search={{ repo: row.original.id }}
              >
                <Network />
                Graph
              </Link>
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" asChild>
            <Link
              to="/$installationId/settings"
              params={{ installationId: row.original.installationId }}
              search={{ repo: row.original.id }}
            >
              <Settings2 />
              Configure
            </Link>
          </Button>
          <ReindexButton repository={row.original} isAdmin={isAdmin} />
          <DryRunButton repository={row.original} isAdmin={isAdmin} />
        </div>
      ),
    }),
  ]);

function RepositoriesPage() {
  const { installationId } = Route.useParams();
  const { api, me, queries, isAdmin } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const router = useRouter();
  const { data } = useSuspenseQuery(queries.repositories(installationId));
  const { data: billing } = useSuspenseQuery(queries.billing(installationId));
  const [filter, setFilter] = useState<FilterTab>("all");
  const columns = useMemo(() => repositoryColumns(isAdmin), [isAdmin]);

  const sync = useMutation({
    mutationFn: api.syncInstallations,
    onSuccess: async (result) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.installations }),
        queryClient.invalidateQueries({ queryKey: queryKeys.repositories(installationId) }),
      ]);
      await router.invalidate();
      toast.success(
        `Synced ${result.memberships.length} installation${result.memberships.length === 1 ? "" : "s"} from GitHub`,
      );
    },
    onError: (error) => toast.error(error.message),
  });

  const installUrl = `https://github.com/apps/${me.githubAppSlug ?? BRAND.name}/installations/new`;

  const enabledCount = useMemo(() => data.filter((repo) => repo.enabled).length, [data]);
  const rows = useMemo(() => {
    const sorted = data.toSorted((left, right) => {
      if (left.enabled !== right.enabled) {
        return Number(right.enabled) - Number(left.enabled);
      }
      return left.name.localeCompare(right.name);
    });
    if (filter === "enabled") {
      return sorted.filter((repo) => repo.enabled);
    }
    if (filter === "disabled") {
      return sorted.filter((repo) => !repo.enabled);
    }
    return sorted;
  }, [data, filter]);

  return (
    <Page>
      <PageHeader
        title="Repositories"
        description="cucabot is opt-in per repository. Turn on the repositories you want reviewed, indexed, and automated."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {billing.billingMode === "enforced" && billing.limits.maxEnabledRepos !== null ? (
              <Badge
                variant={
                  enabledCount > billing.limits.maxEnabledRepos
                    ? "destructive"
                    : enabledCount >= billing.limits.maxEnabledRepos
                      ? "secondary"
                      : "outline"
                }
                className="font-mono text-xs"
              >
                {enabledCount} / {billing.limits.maxEnabledRepos} enabled
              </Badge>
            ) : null}
            <Button variant="outline" size="sm" asChild>
              <a href={installUrl} target="_blank" rel="noreferrer">
                <ExternalLink />
                Manage on GitHub
              </a>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={sync.isPending}
              onClick={() => sync.mutate()}
            >
              {sync.isPending ? <Spinner /> : <RefreshCw />}
              Sync from GitHub
            </Button>
          </div>
        }
      />
      <Tabs
        value={filter}
        onValueChange={(value) => {
          if (value === "all" || value === "enabled" || value === "disabled") {
            setFilter(value);
          }
        }}
      >
        <TabsList>
          <TabsTrigger value="all">All · {data.length}</TabsTrigger>
          <TabsTrigger value="enabled">Enabled · {enabledCount}</TabsTrigger>
          <TabsTrigger value="disabled">Disabled · {data.length - enabledCount}</TabsTrigger>
        </TabsList>
      </Tabs>
      <DataTable
        data={rows}
        columns={columns}
        searchPlaceholder="Search repositories"
        empty={
          <EmptyState
            icon={FolderGit2}
            title={filter === "enabled" ? "No repositories enabled yet" : "No repositories yet"}
            description={
              filter === "enabled"
                ? "Toggle any repository on under the All tab to start indexing and reviewing pull requests."
                : "Install the GitHub App on a repository and click Sync installations."
            }
          />
        }
      />
    </Page>
  );
}
