import { Alert, AlertDescription, AlertTitle } from "@cucabot/ui/components/alert";
import { Button } from "@cucabot/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouteContext } from "@tanstack/react-router";
import { Wallet } from "lucide-react";

const usd = (value: number) =>
  new Intl.NumberFormat("en", { style: "currency", currency: "USD" }).format(value);

/** Warns across the dashboard when this month's LLM spend nears or passes the cap. */
export function SpendBanner({ installationId }: { readonly installationId: number }) {
  const { queries } = useRouteContext({ from: "__root__" });
  const { data: spend } = useQuery(queries.spend(installationId));
  if (spend === undefined || spend.capUsd === null) {
    return null;
  }
  if (spend.state !== "warning" && spend.state !== "over") {
    return null;
  }
  const over = spend.state === "over";
  return (
    <div className="px-6 pt-4">
      <Alert variant={over ? "destructive" : "default"}>
        <Wallet className="size-4" />
        <AlertTitle>
          {over ? "Monthly LLM spend cap reached" : "Nearing the monthly LLM spend cap"}
        </AlertTitle>
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
          <span>
            {usd(spend.spentUsd)} of {usd(spend.capUsd)} spent this month.{" "}
            {over
              ? spend.overCap === "pause"
                ? "LLM work is paused until the month resets or the cap is raised."
                : "Reviews use the fast model until the month resets or the cap is raised."
              : null}
          </span>
          <Button size="sm" variant="outline" asChild>
            <Link to="/$installationId/operations" params={{ installationId }}>
              Manage spend
            </Link>
          </Button>
        </AlertDescription>
      </Alert>
    </div>
  );
}
