import type { InstallationSummary, Me, RepositoryView } from "@cucabot/contract";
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
import { useQueryClient } from "@tanstack/react-query";
import { Link, useMatchRoute, useNavigate, useRouteContext } from "@tanstack/react-router";
import {
  Activity,
  BookText,
  Brain,
  Check,
  ChevronsUpDown,
  Cpu,
  FolderGit2,
  LayoutDashboard,
  LogOut,
  type LucideIcon,
  Network,
  Plug,
  Settings2,
  Terminal,
  Users,
} from "lucide-react";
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
  | "/$installationId/cli";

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
      { to: "/$installationId/cli", label: "CLI & Skill", icon: Terminal },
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
}: {
  readonly current: InstallationSummary;
  readonly installations: ReadonlyArray<InstallationSummary>;
}) {
  const navigate = useNavigate();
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
            <span className="truncate">{installation.account}</span>
            {installation.id === current.id ? <Check className="ml-auto" /> : null}
          </DropdownMenuItem>
        ))}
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
        <DropdownMenuSeparator />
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
  repoId,
  onSelectRepo,
}: {
  readonly me: Me;
  readonly current: InstallationSummary;
  readonly installations: ReadonlyArray<InstallationSummary>;
  readonly repositories: ReadonlyArray<RepositoryView>;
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
            <InstallationSwitcher current={current} installations={installations} />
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
                        <span>{item.label}</span>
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
