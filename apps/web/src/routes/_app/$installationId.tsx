import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@cucabot/ui/components/breadcrumb";
import { Separator } from "@cucabot/ui/components/separator";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@cucabot/ui/components/sidebar";
import { createFileRoute, notFound, Outlet, useMatches } from "@tanstack/react-router";
import { AppSidebar } from "#components/app-sidebar";
import { PageSkeleton, RouteError } from "#components/states";

const PAGE_LABELS: Readonly<Record<string, string>> = {
  "/_app/$installationId/": "Overview",
  "/_app/$installationId/activity": "Activity",
  "/_app/$installationId/repositories": "Repositories",
  "/_app/$installationId/memory": "Memory",
  "/_app/$installationId/guidelines": "Guidelines",
  "/_app/$installationId/models": "Models",
  "/_app/$installationId/integrations": "Integrations",
  "/_app/$installationId/settings": "Settings",
};

export const Route = createFileRoute("/_app/$installationId")({
  params: {
    parse: (raw) => ({ installationId: Number(raw.installationId) }),
    stringify: (params) => ({ installationId: String(params.installationId) }),
  },
  beforeLoad: async ({ context, params }) => {
    const installations = await context.queryClient.ensureQueryData(
      context.queries.installations(),
    );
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
  const { me, installation, installations } = Route.useRouteContext();
  const matches = useMatches();
  const page = PAGE_LABELS[matches.at(-1)?.routeId ?? ""] ?? "";

  return (
    <SidebarProvider>
      <AppSidebar me={me} current={installation} installations={installations} />
      <SidebarInset>
        <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2 border-b bg-background/80 px-4 backdrop-blur">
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
        </header>
        <Outlet />
      </SidebarInset>
    </SidebarProvider>
  );
}
