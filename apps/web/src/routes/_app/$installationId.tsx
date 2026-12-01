import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@cucabot/ui/components/breadcrumb";
import { Separator } from "@cucabot/ui/components/separator";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@cucabot/ui/components/sidebar";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, notFound, Outlet, useMatches, useNavigate } from "@tanstack/react-router";
import { AppSidebar } from "#components/app-sidebar";
import { RepoScopePicker } from "#components/repo-scope-picker";
import { PageSkeleton, RouteError } from "#components/states";
import { ScopeSearch } from "#lib/search";

const PAGE_LABELS: Readonly<Record<string, string>> = {
  "/_app/$installationId/": "Overview",
  "/_app/$installationId/activity": "Activity",
  "/_app/$installationId/repositories": "Repositories",
  "/_app/$installationId/memory": "Memory",
  "/_app/$installationId/guidelines": "Guidelines",
  "/_app/$installationId/models": "Models",
  "/_app/$installationId/integrations": "Integrations",
  "/_app/$installationId/settings": "Settings",
  "/_app/$installationId/members": "Members",
  "/_app/$installationId/cli": "CLI & Skill",
};

const UNSCOPED_ROUTES = new Set([
  "/_app/$installationId/repositories",
  "/_app/$installationId/members",
  "/_app/$installationId/cli",
]);

export const Route = createFileRoute("/_app/$installationId")({
  validateSearch: ScopeSearch,
  params: {
    parse: (raw) => ({ installationId: Number(raw.installationId) }),
    stringify: (params) => ({ installationId: String(params.installationId) }),
  },
  beforeLoad: async ({ context, params }) => {
    const [installations] = await Promise.all([
      context.queryClient.ensureQueryData(context.queries.installations()),
      context.queryClient.ensureQueryData(context.queries.repositories(params.installationId)),
    ]);
    const installation = installations.find((candidate) => candidate.id === params.installationId);
    if (installation === undefined) {
      throw notFound();
    }
    return { installation, installations, isAdmin: installation.role === "admin" };
  },
  pendingComponent: PageSkeleton,
  errorComponent: RouteError,
  component: InstallationLayout,
});

function InstallationLayout() {
  const { installationId } = Route.useParams();
  const { repo } = Route.useSearch();
  const { me, installation, installations, queries } = Route.useRouteContext();
  const { data: repositories } = useSuspenseQuery(queries.repositories(installationId));
  const matches = useMatches();
  const navigate = useNavigate();
  const routeId = matches.at(-1)?.routeId ?? "";
  const page = PAGE_LABELS[routeId] ?? "";
  const showScopePicker = !UNSCOPED_ROUTES.has(routeId);
  const selectedRepo = repositories.find((candidate) => candidate.id === repo);

  return (
    <SidebarProvider>
      <AppSidebar
        me={me}
        current={installation}
        installations={installations}
        repoId={selectedRepo?.id}
      />
      <SidebarInset>
        <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center justify-between gap-4 border-b bg-background/80 px-4 backdrop-blur">
          <div className="flex items-center gap-2">
            <SidebarTrigger className="-ml-1" />
            <Separator orientation="vertical" className="mr-2 data-[orientation=vertical]:h-4" />
            <Breadcrumb>
              <BreadcrumbList>
                <BreadcrumbItem className="hidden md:block">{installation.account}</BreadcrumbItem>
                <BreadcrumbSeparator className="hidden md:block" />
                <BreadcrumbItem>
                  <BreadcrumbPage>{page}</BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
          </div>
          {showScopePicker ? (
            <RepoScopePicker
              repositories={repositories}
              selectedRepoId={selectedRepo?.id}
              onSelect={(nextRepoId) => {
                void navigate({
                  to: ".",
                  search: (prev) => {
                    const rest = { ...prev };
                    if (nextRepoId === undefined) {
                      delete rest.repo;
                    } else {
                      rest.repo = nextRepoId;
                    }
                    return rest;
                  },
                });
              }}
            />
          ) : null}
        </header>
        <Outlet />
      </SidebarInset>
    </SidebarProvider>
  );
}
