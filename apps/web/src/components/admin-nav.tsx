import { Button } from "@cucabot/ui/components/button";
import { cn } from "@cucabot/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, ChartNoAxesCombined, Shield, SlidersHorizontal } from "lucide-react";
import type { ReactNode } from "react";
import { Page, PageHeader } from "#components/page";
import { EmptyState } from "#components/states";

const SECTIONS = [
  { id: "metrics", to: "/admin", label: "Metrics", icon: ChartNoAxesCombined },
  { id: "plans", to: "/admin/plans", label: "Plan overrides", icon: SlidersHorizontal },
] as const;

export type AdminSection = (typeof SECTIONS)[number]["id"];

/** The super-admin console header: title, section tabs and the way back to the dashboard. */
export function AdminHeader({
  section,
  title,
  description,
  actions,
}: {
  readonly section: AdminSection;
  readonly title: string;
  readonly description: string;
  readonly actions?: ReactNode;
}) {
  return (
    <>
      <PageHeader
        title={title}
        description={description}
        actions={
          <>
            {actions}
            <Button variant="outline" size="sm" asChild>
              <Link to="/app">
                <ArrowLeft />
                Back to dashboard
              </Link>
            </Button>
          </>
        }
      />
      <nav aria-label="Admin sections" className="-mt-2 flex gap-1 border-b">
        {SECTIONS.map((item) => {
          const active = item.id === section;
          return (
            <Link
              key={item.id}
              to={item.to}
              aria-current={active ? "page" : undefined}
              className={cn(
                "-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm transition-colors",
                active
                  ? "border-foreground font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <item.icon className="size-3.5" aria-hidden />
              {item.label}
            </Link>
          );
        })}
      </nav>
    </>
  );
}

/** Shown instead of an admin page to anyone not listed in SUPER_ADMIN_EMAILS. */
export function SuperAdminRequired() {
  return (
    <Page>
      <EmptyState
        icon={Shield}
        title="Super-admin access required"
        description="Your email is not listed in SUPER_ADMIN_EMAILS."
        action={
          <Button variant="outline" asChild>
            <Link to="/app">
              <ArrowLeft />
              Back to dashboard
            </Link>
          </Button>
        }
      />
    </Page>
  );
}
