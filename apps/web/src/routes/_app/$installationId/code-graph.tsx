import { formatTimestamp, shortSha } from "@cucabot/client";
import {
  BRAND,
  CodeGraphEdgeKind,
  type CodeGraphEdgeView,
  type CodeGraphNodeView,
} from "@cucabot/contract";
import { Alert, AlertDescription, AlertTitle } from "@cucabot/ui/components/alert";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import { Input } from "@cucabot/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@cucabot/ui/components/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@cucabot/ui/components/tabs";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Braces,
  FileCode2,
  GitFork,
  Info,
  Layers,
  Network,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";
import { CodeGraphCanvas } from "#components/code-graph-canvas";
import { KpiCard } from "#components/kpi-card";
import { Page, PageHeader } from "#components/page";
import { EmptyState, PageSkeleton, RouteError } from "#components/states";
import { ScopeSearch } from "#lib/search";

export const Route = createFileRoute("/_app/$installationId/code-graph")({
  validateSearch: ScopeSearch,
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(context.queries.repositories(params.installationId)),
  head: () => ({ meta: [{ title: `Code Graph · ${BRAND.displayName}` }] }),
  pendingComponent: PageSkeleton,
  errorComponent: RouteError,
  component: CodeGraphPage,
});

function NodeInspector({
  node,
  edges,
  onSelectPath,
  onClear,
}: {
  readonly node: CodeGraphNodeView;
  readonly edges: ReadonlyArray<CodeGraphEdgeView>;
  readonly onSelectPath: (path: string) => void;
  readonly onClear: () => void;
}) {
  const incoming = useMemo(() => edges.filter((edge) => edge.to === node.path), [edges, node.path]);
  const outgoing = useMemo(
    () => edges.filter((edge) => edge.from === node.path),
    [edges, node.path],
  );

  return (
    <Card className="flex flex-col">
      <CardHeader className="gap-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="truncate font-mono text-sm" title={node.path}>
              {node.path.split("/").at(-1)}
            </CardTitle>
            <CardDescription className="truncate font-mono text-xs" title={node.path}>
              {node.path}
            </CardDescription>
          </div>
          <Button type="button" size="icon-xs" variant="ghost" aria-label="Close" onClick={onClear}>
            <X className="size-3.5" />
          </Button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Badge variant="outline" className="font-mono text-xs uppercase">
            {node.language}
          </Badge>
          <Badge variant="secondary" className="font-mono text-xs">
            {node.symbolCount} symbol{node.symbolCount === 1 ? "" : "s"}
          </Badge>
          <Badge variant="outline" className="font-mono text-xs">
            {node.inDegree} in · {node.outDegree} out
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="flex-1">
        <Tabs defaultValue="symbols" className="flex flex-col gap-3">
          <TabsList className="w-full">
            <TabsTrigger value="symbols" className="flex-1">
              Symbols ({node.symbols.length})
            </TabsTrigger>
            <TabsTrigger value="connections" className="flex-1">
              Links ({incoming.length + outgoing.length})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="symbols" className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
            {node.symbols.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                No indexed symbols in this file.
              </p>
            ) : (
              node.symbols.map((sym) => (
                <div
                  key={`${sym.name}:${sym.startLine}`}
                  className={
                    sym.matched
                      ? "rounded-md border border-brand-soft-foreground/40 bg-brand-soft/30 p-2.5"
                      : "rounded-md border bg-muted/30 p-2.5"
                  }
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-xs font-semibold">{sym.name}</span>
                    <div className="flex shrink-0 items-center gap-1">
                      <Badge variant="outline" className="h-4 px-1 text-[10px]">
                        {sym.kind}
                      </Badge>
                      {sym.exported ? (
                        <Badge variant="secondary" className="h-4 px-1 text-[10px]">
                          export
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2 font-mono text-[11px] text-muted-foreground">
                    <span className="truncate" title={sym.signature}>
                      {sym.signature}
                    </span>
                    <span className="shrink-0">
                      L{sym.startLine}-{sym.endLine}
                    </span>
                  </div>
                </div>
              ))
            )}
          </TabsContent>

          <TabsContent value="connections" className="max-h-[420px] space-y-4 overflow-y-auto pr-1">
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <ArrowDownLeft className="size-3.5 text-[#38bdf8]" />
                Incoming ({incoming.length})
              </div>
              {incoming.length === 0 ? (
                <p className="text-xs text-muted-foreground">No incoming edges in this view.</p>
              ) : (
                incoming.map((edge) => (
                  <Button
                    key={`${edge.from}:${edge.kind}`}
                    type="button"
                    variant="ghost"
                    className="h-auto w-full justify-between gap-2 px-2 py-1.5 text-left font-normal"
                    onClick={() => onSelectPath(edge.from)}
                  >
                    <span className="truncate font-mono text-xs">{edge.from}</span>
                    <Badge variant="outline" className="shrink-0 text-[10px]">
                      {edge.kind} ×{edge.count}
                    </Badge>
                  </Button>
                ))
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <ArrowUpRight className="size-3.5 text-[#c6f432]" />
                Outgoing ({outgoing.length})
              </div>
              {outgoing.length === 0 ? (
                <p className="text-xs text-muted-foreground">No outgoing edges in this view.</p>
              ) : (
                outgoing.map((edge) => (
                  <Button
                    key={`${edge.to}:${edge.kind}`}
                    type="button"
                    variant="ghost"
                    className="h-auto w-full justify-between gap-2 px-2 py-1.5 text-left font-normal"
                    onClick={() => onSelectPath(edge.to)}
                  >
                    <span className="truncate font-mono text-xs">{edge.to}</span>
                    <Badge variant="outline" className="shrink-0 text-[10px]">
                      {edge.kind} ×{edge.count}
                    </Badge>
                  </Button>
                ))
              )}
            </div>
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}

function CodeGraphPage() {
  const { installationId } = Route.useParams();
  const { repo } = Route.useSearch();
  const { queries, api, isAdmin } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const { data: repositories } = useSuspenseQuery(queries.repositories(installationId));

  const targetRepo = useMemo(() => {
    if (repo !== undefined) {
      return repositories.find((item) => item.id === repo);
    }
    return (
      repositories.find((item) => item.enabled && item.indexedAt !== null) ??
      repositories.find((item) => item.enabled) ??
      repositories[0]
    );
  }, [repositories, repo]);

  const [draftQuery, setDraftQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [edgeKind, setEdgeKind] = useState<string>("all");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(draftQuery.trim()), 250);
    return () => clearTimeout(timer);
  }, [draftQuery]);

  const graphQuery = useQuery({
    ...queries.codeGraph(installationId, targetRepo?.id ?? -1, debouncedQuery),
    enabled: targetRepo !== undefined,
  });

  const reindex = useMutation({
    mutationFn: async () => {
      if (targetRepo === undefined) return;
      return api.reindex(installationId, targetRepo.id);
    },
    onSuccess: (res) => {
      if (res !== undefined) {
        toast.success(`Queued re-index at ${shortSha(res.sha)}`);
      }
    },
    onError: (error) => toast.error(error.message),
  });

  const graph = graphQuery.data;

  const visibleEdges = useMemo(() => {
    if (graph === undefined) return [];
    return edgeKind === "all" ? graph.edges : graph.edges.filter((edge) => edge.kind === edgeKind);
  }, [graph, edgeKind]);

  const selectedNode = useMemo(
    () => graph?.nodes.find((node) => node.path === selectedPath) ?? null,
    [graph, selectedPath],
  );

  const matchedNodes = useMemo(() => (graph?.nodes ?? []).filter((node) => node.matched), [graph]);

  return (
    <Page>
      <PageHeader
        title="Code Graph"
        description={
          targetRepo === undefined
            ? "Select or enable a repository to visualize its indexed files, symbols, and dependency edges."
            : `${targetRepo.owner}/${targetRepo.name}${targetRepo.indexedSha === null || targetRepo.indexedAt === null ? " · Not indexed yet" : ` · ${shortSha(targetRepo.indexedSha)} · indexed ${formatTimestamp(targetRepo.indexedAt)}`}`
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {repositories.length > 0 ? (
              <Select
                value={targetRepo === undefined ? "" : String(targetRepo.id)}
                onValueChange={(value) => {
                  setSelectedPath(null);
                  void navigate({ search: { repo: Number(value) } });
                }}
              >
                <SelectTrigger className="w-56" aria-label="Select repository">
                  <SelectValue placeholder="Choose repository" />
                </SelectTrigger>
                <SelectContent>
                  {repositories
                    .toSorted((left, right) => {
                      if (left.enabled !== right.enabled) {
                        return Number(right.enabled) - Number(left.enabled);
                      }
                      return left.name.localeCompare(right.name);
                    })
                    .map((item) => (
                      <SelectItem key={item.id} value={String(item.id)}>
                        {item.name}
                        {item.indexedAt !== null ? " · indexed" : ""}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            ) : null}
            {targetRepo !== undefined ? (
              <AdminButton
                isAdmin={isAdmin}
                variant="outline"
                disabled={!targetRepo.enabled || reindex.isPending}
                onClick={() => reindex.mutate()}
              >
                <RefreshCw className="size-3.5" />
                Re-index
              </AdminButton>
            ) : null}
          </div>
        }
      />

      {targetRepo === undefined ? (
        <EmptyState
          icon={Network}
          title="No repositories synced"
          description="Sync your GitHub installations and enable a repository to build its code graph."
        />
      ) : graphQuery.isLoading ? (
        <PageSkeleton />
      ) : graph === undefined || !graph.indexed ? (
        <EmptyState
          icon={Network}
          title="Repository not indexed yet"
          description={`Enable ${targetRepo.owner}/${targetRepo.name} under Repositories and run Re-index to populate its tree-sitter code graph.`}
        />
      ) : (
        <>
          {graph.unsupportedLanguages !== undefined && graph.unsupportedLanguages.length > 0 ? (
            <Alert>
              <Info />
              <AlertTitle>Some languages aren't in the code graph yet</AlertTitle>
              <AlertDescription>
                {graph.unsupportedLanguages
                  .map((item) => `${item.language} (${item.count} files)`)
                  .join(", ")}{" "}
                {graph.unsupportedLanguages.length === 1 ? "is" : "are"} still reviewed, just
                without callers, dependents, and related tests from the graph. Supported: TypeScript,
                JavaScript, Python, Go, Java, Rust, C#, C/C++, PHP, and Ruby.
              </AlertDescription>
            </Alert>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              label="Indexed files"
              value={String(graph.totalFiles)}
              hint={
                graph.truncated
                  ? `Showing ${graph.nodes.length} most relevant files`
                  : "Showing full graph"
              }
              icon={FileCode2}
            />
            <KpiCard
              label="Symbols"
              value={String(graph.totalSymbols)}
              hint="Functions, classes, types & methods"
              icon={Braces}
            />
            <KpiCard
              label="Dependencies"
              value={String(graph.totalEdges)}
              hint={`${visibleEdges.length} grouped edges visible`}
              icon={GitFork}
            />
            <KpiCard
              label="Languages"
              value={String(graph.languages.length)}
              hint={
                graph.languages
                  .slice(0, 3)
                  .map((lang) => `${lang.language} (${lang.count})`)
                  .join(" · ") || "—"
              }
              icon={Layers}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full max-w-md">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={draftQuery}
                onChange={(event) => setDraftQuery(event.target.value)}
                placeholder="Search files, functions, classes, or symbols…"
                aria-label="Search code graph"
                className="pr-8 pl-8"
              />
              {draftQuery !== "" ? (
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Clear search"
                  className="absolute top-1/2 right-1.5 -translate-y-1/2"
                  onClick={() => {
                    setDraftQuery("");
                    setDebouncedQuery("");
                  }}
                >
                  <X className="size-3.5" />
                </Button>
              ) : null}
            </div>
            <Select value={edgeKind} onValueChange={setEdgeKind}>
              <SelectTrigger className="w-44" aria-label="Filter edge type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All edge types</SelectItem>
                {CodeGraphEdgeKind.literals.map((kind) => (
                  <SelectItem key={kind} value={kind} className="capitalize">
                    {kind}s
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {debouncedQuery !== "" ? (
              <Badge variant="secondary" className="font-mono text-xs">
                {matchedNodes.length} matching file{matchedNodes.length === 1 ? "" : "s"}
              </Badge>
            ) : null}
          </div>

          {graph.nodes.length === 0 ? (
            <EmptyState
              icon={Search}
              title={`No matches for "${debouncedQuery}"`}
              description="Try a different filename, directory prefix, or symbol name."
            />
          ) : (
            <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
              <CodeGraphCanvas
                nodes={graph.nodes}
                edges={visibleEdges}
                selectedPath={selectedPath}
                onSelectPath={setSelectedPath}
              />

              {selectedNode !== null ? (
                <NodeInspector
                  node={selectedNode}
                  edges={visibleEdges}
                  onSelectPath={setSelectedPath}
                  onClear={() => setSelectedPath(null)}
                />
              ) : (
                <Card className="flex flex-col">
                  <CardHeader>
                    <CardTitle className="text-base">
                      {debouncedQuery === "" ? "Top connected files" : "Search matches"}
                    </CardTitle>
                    <CardDescription>
                      Click any file or node in the graph to inspect its symbols and dependency
                      edges.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="max-h-[500px] space-y-1.5 overflow-y-auto">
                    {(debouncedQuery === "" ? graph.nodes : matchedNodes)
                      .slice(0, 40)
                      .map((node) => (
                        <Button
                          key={node.path}
                          type="button"
                          variant="ghost"
                          className="h-auto w-full justify-between gap-2 px-2.5 py-2 text-left font-normal"
                          onClick={() => setSelectedPath(node.path)}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-mono text-xs font-medium">
                              {node.path.split("/").at(-1)}
                            </div>
                            <div className="truncate font-mono text-[11px] text-muted-foreground">
                              {node.path}
                            </div>
                          </div>
                          <Badge variant="outline" className="shrink-0 font-mono text-[10px]">
                            {node.inDegree + node.outDegree} links
                          </Badge>
                        </Button>
                      ))}
                  </CardContent>
                </Card>
              )}
            </div>
          )}
        </>
      )}
    </Page>
  );
}
