import { BRAND } from "@cucabot/contract";
import { Button } from "@cucabot/ui/components/button";
import { Link } from "@tanstack/react-router";
import { Mark } from "#components/brand";

export function NotFound() {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-4 p-6 text-center">
      <Mark className="size-12" />
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight">Page not found</h1>
        <p className="text-sm text-muted-foreground">
          {BRAND.displayName} looked everywhere. Nothing here.
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button asChild variant="secondary">
          <Link to="/">Back to home</Link>
        </Button>
        <Button asChild variant="outline">
          <Link to="/app">Open dashboard</Link>
        </Button>
      </div>
    </main>
  );
}
