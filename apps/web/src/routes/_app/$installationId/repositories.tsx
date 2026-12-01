import { formatTimestamp, shortSha } from "@cucabot/client";
import type { RepositoryView } from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { createFileRoute } from "@tanstack/react-router";
import { FolderGit2, Globe, Lock, Network } from "lucide-react";
import { useMemo } from "react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";
import { DataTable, type DataTableFeatures } from "#components/data-table";
import { Page, PageHeader } from "#components/page";
import { EmptyState } from "#components/states";

export const Route = createFileRoute("/_app/$installationId/repositories")({
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(context.queries.repositories(params.installationId)),
  head: () => ({ meta: [{ title: "Repositories · cucabot" }] }),
  component: RepositoriesPage,
});

const helper = createColumnHelper<DataTableFeatures, RepositoryView>();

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
      disabled={reindex.isPending}
      onClick={() => reindex.mutate()}
    >
      <Network />
      Re-index
    </AdminButton>
  );
}

const repositoryColumns = (isAdmin: boolean) =>
  helper.columns([
    helper.accessor((repository) => `${repository.owner}/${repository.name}`, {
      id: "name",
      header: "Repository",
      cell: ({ row, getValue }) => (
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
      header: "",
      cell: ({ row }) => (
        <div className="flex justify-end">
          <ReindexButton repository={row.original} isAdmin={isAdmin} />
        </div>
      ),
    }),
  ]);

function RepositoriesPage() {
  const { installationId } = Route.useParams();
  const { queries, isAdmin } = Route.useRouteContext();
  const { data } = useSuspenseQuery(queries.repositories(installationId));
  const columns = useMemo(() => repositoryColumns(isAdmin), [isAdmin]);

  return (
    <Page>
      <PageHeader
        title="Repositories"
        description="Repositories the GitHub App can access. The code graph re-indexes on every push to the default branch."
      />
      <DataTable
        data={data}
        columns={columns}
        searchPlaceholder="Search repositories"
        empty={
          <EmptyState
            icon={FolderGit2}
            title="No repositories yet"
            description="Install the GitHub App on a repository and it will appear here within a minute."
          />
        }
      />
    </Page>
  );
}
