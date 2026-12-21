import { SidebarInset, SidebarProvider } from "@cucabot/ui/components/sidebar";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, notFound, Outlet, useNavigate } from "@tanstack/react-router";
import { AppSidebar } from "#components/app-sidebar";
import { BillingStatusBanners } from "#components/billing-banner";
import { SpendBanner } from "#components/spend-banner";
import { PageSkeleton, RouteError } from "#components/states";
import { ScopeSearch } from "#lib/search";

export const Route = createFileRoute("/_app/$installationId")({
  validateSearch: ScopeSearch,
  params: {
    // Installation IDs are numeric. Anything else (`/pricing`, `/favicon.ico`) skips this
    // route and falls through to the 404 page instead of the dashboard.
    parse: (raw) =>
      /^\d+$/.test(raw.installationId) ? { installationId: Number(raw.installationId) } : false,
    stringify: (params) => ({ installationId: String(params.installationId) }),
  },
  beforeLoad: async ({ context, params }) => {
    const [installations] = await Promise.all([
      context.queryClient.ensureQueryData(context.queries.installations()),
      context.queryClient.ensureQueryData(context.queries.repositories(params.installationId)),
      context.queryClient.ensureQueryData(context.queries.billing(params.installationId)),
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
  const { me, installation, installations, isAdmin, queries } = Route.useRouteContext();
  const { data: repositories } = useSuspenseQuery(queries.repositories(installationId));
  const { data: billing } = useSuspenseQuery(queries.billing(installationId));
  const navigate = useNavigate();
  const selectedRepo = repositories.find((candidate) => candidate.id === repo);

  const handleSelectRepo = (nextRepoId: number | undefined) => {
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
  };

  return (
    <SidebarProvider>
      <AppSidebar
        me={me}
        current={installation}
        installations={installations}
        repositories={repositories}
        billing={billing}
        repoId={selectedRepo?.id}
        onSelectRepo={handleSelectRepo}
      />
      <SidebarInset>
        <BillingStatusBanners installationId={installationId} billing={billing} isAdmin={isAdmin} />
        <SpendBanner installationId={installationId} />
        <Outlet />
      </SidebarInset>
    </SidebarProvider>
  );
}
