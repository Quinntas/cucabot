import type { RepositoryView } from "@cucabot/contract";
import { Button } from "@cucabot/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import { Progress } from "@cucabot/ui/components/progress";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouteContext } from "@tanstack/react-router";
import { CheckCircle2, Circle, X } from "lucide-react";
import { useState } from "react";
import { setupSteps } from "#lib/setup";

const dismissKey = (installationId: number) => `cucabot:setup-dismissed:${installationId}`;

const readDismissed = (installationId: number): boolean => {
  try {
    return globalThis.localStorage?.getItem(dismissKey(installationId)) === "1";
  } catch {
    return false;
  }
};

/** Shown on Overview until every first-run step is done (or it is dismissed). */
export function SetupChecklist({
  installationId,
  repositories,
}: {
  readonly installationId: number;
  readonly repositories: ReadonlyArray<RepositoryView>;
}) {
  const { queries } = useRouteContext({ from: "__root__" });
  const credentials = useQuery(queries.credentials(installationId));
  const runs = useQuery(queries.runs(installationId, "review"));
  const [dismissed, setDismissed] = useState(() => readDismissed(installationId));

  if (dismissed || credentials.data === undefined || runs.data === undefined) {
    return null;
  }
  const steps = setupSteps({
    credentials: credentials.data.length,
    repositories,
    reviewed: runs.data.some((run) => run.status === "succeeded"),
  });
  const completed = steps.filter((step) => step.done).length;
  if (completed === steps.length) {
    return null;
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div className="flex flex-col gap-1.5">
          <CardTitle>Finish setting up cucabot</CardTitle>
          <CardDescription>
            {completed} of {steps.length} done
          </CardDescription>
        </div>
        <Button
          size="icon"
          variant="ghost"
          aria-label="Hide the setup checklist"
          onClick={() => {
            try {
              globalThis.localStorage?.setItem(dismissKey(installationId), "1");
            } catch {
              // Private windows can block storage; hiding for this visit is enough.
            }
            setDismissed(true);
          }}
        >
          <X />
        </Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Progress value={(completed / steps.length) * 100} aria-label="Setup progress" />
        <ol className="flex flex-col gap-3">
          {steps.map((step) => (
            <li key={step.title} className="flex items-start gap-3">
              {step.done ? (
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-label="Done" />
              ) : (
                <Circle
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  aria-label="To do"
                />
              )}
              <div className="flex flex-1 flex-col gap-0.5">
                <span className={step.done ? "text-muted-foreground line-through" : "font-medium"}>
                  {step.title}
                </span>
                {step.done ? null : (
                  <span className="text-sm text-muted-foreground">{step.hint}</span>
                )}
              </div>
              {!step.done && step.to !== undefined ? (
                <Button size="sm" variant="outline" asChild>
                  <Link to={step.to} params={{ installationId }}>
                    {step.action}
                  </Link>
                </Button>
              ) : null}
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}
