import { queryKeys } from "@cucabot/client";
import {
  BRAND,
  contactMailto,
  type InstallationBillingView,
  type InstallationSummary,
  type Me,
  type RepositoryView,
} from "@cucabot/contract";
import { Avatar, AvatarFallback } from "@cucabot/ui/components/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@cucabot/ui/components/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@cucabot/ui/components/sidebar";
import { Spinner } from "@cucabot/ui/components/spinner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  useMatchRoute,
  useNavigate,
  useRouteContext,
  useRouter,
} from "@tanstack/react-router";
import {
  Activity,
  BookOpen,
  BookText,
  Brain,
  Check,
  ChevronsUpDown,
  Cpu,
  CreditCard,
  ExternalLink,
  FolderGit2,
  Gauge,
  LayoutDashboard,
  LifeBuoy,
  LogOut,
  Network,
  Plug,
  RefreshCw,
  Settings2,
  Shield,
  Target,
  Terminal,
  Users,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { PlanTierBadge } from "#components/billing-banner";
import { Mark } from "#components/brand";
import { RepoScopePicker } from "#components/repo-scope-picker";
import { ThemeSubMenu } from "#components/theme-menu";

type NavPath =
  | "/$installationId"
  | "/$installationId/activity"
  | "/$installationId/code-graph"
  | "/$installationId/repositories"
  | "/$installationId/memory"
  | "/$installationId/guidelines"
  | "/$installationId/models"
  | "/$installationId/integrations"
  | "/$installationId/settings"
  | "/$installationId/members"
  | "/$installationId/cli"
  | "/$installationId/docs"
  | "/$installationId/billing"
  | "/$installationId/operations"
  | "/$installationId/impact";

interface NavItem {
  readonly to: NavPath;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly scoped?: boolean;
}

const NAV: ReadonlyArray<{ readonly label: string; readonly items: ReadonlyArray<NavItem> }> = [
  {
    label: "Insights",
    items: [
      { to: "/$installationId", label: "Overview", icon: LayoutDashboard, scoped: true },
      { to: "/$installationId/impact", label: "Impact", icon: Target, scoped: true },
      { to: "/$installationId/activity", label: "Activity", icon: Activity, scoped: true },
      { to: "/$installationId/code-graph", label: "Code Graph", icon: Network, scoped: true },
    ],
  },
  {
    label: "Configure",
    items: [
      { to: "/$installationId/repositories", label: "Repositories", icon: FolderGit2 },
      { to: "/$installationId/settings", label: "Settings", icon: Settings2, scoped: true },
      { to: "/$installationId/models", label: "Models", icon: Cpu, scoped: true },
      { to: "/$installationId/guidelines", label: "Guidelines", icon: BookText, scoped: true },
      { to: "/$installationId/memory", label: "Memory", icon: Brain, scoped: true },
    ],
  },
  {
    label: "Organization",
    items: [
      { to: "/$installationId/integrations", label: "Integrations", icon: Plug, scoped: true },
      { to: "/$installationId/members", label: "Members", icon: Users },
      { to: "/$installationId/operations", label: "Operations", icon: Gauge },
      { to: "/$installationId/cli", label: "CLI Tokens", icon: Terminal },
      { to: "/$installationId/billing", label: "Billing & Plan", icon: CreditCard },
      { to: "/$installationId/docs", label: "Docs", icon: BookOpen },
    ],
  },
];

const initials = (value: string) =>
  value
    .split(/[\s@._-]+/)
    .filter((part) => part.length > 0)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

function InstallationSwitcher({
  current,
  installations,
  githubAppSlug,
}: {
  readonly current: InstallationSummary;
  readonly installations: ReadonlyArray<InstallationSummary>;
  readonly githubAppSlug: string;
}) {
  const { api } = useRouteContext({ from: "__root__" });
  const queryClient = useQueryClient();
  const router = useRouter();
  const navigate = useNavigate();

  const sync = useMutation({
    mutationFn: api.syncInstallations,
    onSuccess: async (result) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.installations }),
        queryClient.invalidateQueries({ queryKey: queryKeys.repositories(current.id) }),
      ]);
      await router.invalidate();
      toast.success(
        `Synced ${result.memberships.length} installation${result.memberships.length === 1 ? "" : "s"} from GitHub`,
      );
    },
    onError: (error) => toast.error(error.message),
  });

  const installUrl = `https://github.com/apps/${githubAppSlug}/installations/new`;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent">
          <Mark className="size-8 shrink-0" />
          <div className="grid flex-1 text-left leading-tight">
            <span className="truncate text-sm font-semibold">{current.account}</span>
            <span className="truncate text-xs text-muted-foreground">
              {current.type === "Organization" ? "Organization" : "Personal"} · {current.role}
            </span>
          </div>
          <ChevronsUpDown className="ml-auto size-4 text-muted-foreground" />
        </SidebarMenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel className="eyebrow">Installations</DropdownMenuLabel>
        {installations.map((installation) => (
          <DropdownMenuItem
            key={installation.id}
            onSelect={() =>
              void navigate({
                to: "/$installationId",
                params: { installationId: installation.id },
              })
            }
          >
            <Avatar className="size-6 rounded-md">
              <AvatarFallback className="rounded-md text-[10px]">
                {initials(installation.account)}
              </AvatarFallback>
            </Avatar>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{installation.account}</span>
              <span className="text-[11px] text-muted-foreground">
                {installation.type === "Organization" ? "Organization" : "Personal"}
              </span>
            </div>
            {installation.id === current.id ? <Check className="ml-auto shrink-0" /> : null}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={sync.isPending} onSelect={() => sync.mutate()}>
          {sync.isPending ? <Spinner /> : <RefreshCw />}
          Sync from GitHub
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <a href={installUrl} target="_blank" rel="noreferrer">
            <ExternalLink />
            Install on another account
          </a>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UserMenu({ me }: { readonly me: Me }) {
  const { authClient } = useRouteContext({ from: "__root__" });
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const signOut = async () => {
    await authClient.signOut();
    queryClient.clear();
    await navigate({ to: "/login" });
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent">
          <Avatar className="size-8 rounded-lg">
            <AvatarFallback className="rounded-lg bg-brand-soft text-brand-soft-foreground">
              {initials(me.name || me.email)}
            </AvatarFallback>
          </Avatar>
          <div className="grid flex-1 text-left leading-tight">
            <span className="truncate text-sm font-medium">{me.name}</span>
            <span className="truncate text-xs text-muted-foreground">{me.email}</span>
          </div>
          <ChevronsUpDown className="ml-auto size-4 text-muted-foreground" />
        </SidebarMenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" className="w-56">
        <ThemeSubMenu />
        {me.isSuperAdmin === true ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link to="/admin/plans">
                <Shield />
                Plan overrides (Admin)
              </Link>
            </DropdownMenuItem>
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <a href={contactMailto(`${BRAND.displayName} support`)}>
            <LifeBuoy />
            Contact support
          </a>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void signOut()}>
          <LogOut />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AppSidebar({
  me,
  current,
  installations,
  repositories,
  billing,
  repoId,
  onSelectRepo,
}: {
  readonly me: Me;
  readonly current: InstallationSummary;
  readonly installations: ReadonlyArray<InstallationSummary>;
  readonly repositories: ReadonlyArray<RepositoryView>;
  readonly billing: InstallationBillingView;
  readonly repoId: number | undefined;
  readonly onSelectRepo: (repoId: number | undefined) => void;
}) {
  const matchRoute = useMatchRoute();
  const params = { installationId: current.id };
  return (
    <Sidebar collapsible="none" className="sticky top-0 h-svh shrink-0 border-r">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <InstallationSwitcher
              current={current}
              installations={installations}
              githubAppSlug={me.githubAppSlug ?? BRAND.name}
            />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel className="eyebrow">Scope</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <RepoScopePicker
                  repositories={repositories}
                  selectedRepoId={repoId}
                  onSelect={onSelectRepo}
                />
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        {NAV.map((group) => (
          <SidebarGroup key={group.label}>
            <SidebarGroupLabel className="eyebrow">{group.label}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {group.items.map((item) => (
                  <SidebarMenuItem key={item.to}>
                    <SidebarMenuButton
                      asChild
                      isActive={matchRoute({ to: item.to, params }) !== false}
                    >
                      <Link
                        to={item.to}
                        params={params}
                        search={
                          item.scoped === true && repoId !== undefined ? { repo: repoId } : {}
                        }
                      >
                        <item.icon />
                        <span className="flex-1 truncate">{item.label}</span>
                        {item.to === "/$installationId/billing" ? (
                          <PlanTierBadge
                            tier={billing.effectivePlan}
                            selfHosted={billing.billingMode === "self_hosted"}
                          />
                        ) : null}
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <UserMenu me={me} />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}
