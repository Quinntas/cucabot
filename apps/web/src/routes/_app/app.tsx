import { BRAND } from "@cucabot/contract";
import { Button } from "@cucabot/ui/components/button";
import { Card, CardContent } from "@cucabot/ui/components/card";
import { Spinner } from "@cucabot/ui/components/spinner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { Check, Cpu, ExternalLink, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Wordmark } from "#components/brand";
import { GitHubIcon } from "#components/provider-icons";

export const Route = createFileRoute("/_app/app")({
  loader: async ({ context }) => {
    const installations = await context.queryClient.ensureQueryData(
      context.queries.installations(),
    );
    const [first] = installations;
    if (first !== undefined) {
      throw redirect({ to: "/$installationId", params: { installationId: first.id } });
    }
  },
  component: Onboarding,
});

const STEPS = [
  {
    icon: GitHubIcon,
    title: "Install the GitHub App",
    text: "Install cucabot on the organization or repositories you want reviewed.",
  },
  {
    icon: RefreshCw,
    title: "Sync your installations",
    text: "cucabot checks which installations your GitHub account can manage.",
  },
  {
    icon: Cpu,
    title: "Add a model",
    text: "Bring an API key or connect your GitHub / Google account in Models.",
  },
] as const;

/** First run: no installation is linked to this user yet. */
function Onboarding() {
  const { api, me, queries } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const installUrl = `https://github.com/apps/${me.githubAppSlug ?? BRAND.name}/installations/new`;
  const sync = useMutation({
    mutationFn: api.syncInstallations,
    onSuccess: async (result) => {
      const installations = await queryClient.fetchQuery({
        ...queries.installations(),
        staleTime: 0,
      });
      const [first] = installations;
      if (first === undefined) {
        toast.info(
          result.memberships.length === 0
            ? "No installations found yet. Install the GitHub App first."
            : "Installations synced, but none are active yet.",
        );
        return;
      }
      await navigate({ to: "/$installationId", params: { installationId: first.id } });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <div className="flex w-full max-w-lg flex-col gap-6">
        <Wordmark />
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">Let's get cucabot reviewing</h1>
          <p className="text-[13px] text-muted-foreground">Three steps, about five minutes.</p>
        </div>
        <Card>
          <CardContent className="flex flex-col gap-5 p-6">
            {STEPS.map((step, index) => (
              <div key={step.title} className="flex gap-4">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
                  <step.icon className="size-4" aria-hidden />
                </div>
                <div className="space-y-0.5">
                  <p className="text-sm font-medium">
                    <span className="mr-2 font-mono text-muted-foreground">{index + 1}</span>
                    {step.title}
                  </p>
                  <p className="text-[13px] text-muted-foreground">{step.text}</p>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
        <div className="flex flex-wrap gap-2">
          <Button size="lg" variant="outline" className="flex-1" asChild>
            <a href={installUrl} target="_blank" rel="noreferrer">
              <ExternalLink />
              Install GitHub App
            </a>
          </Button>
          <Button
            size="lg"
            className="flex-1"
            disabled={sync.isPending}
            onClick={() => sync.mutate()}
          >
            {sync.isPending ? <Spinner /> : <Check />}
            Sync installations
          </Button>
        </div>
      </div>
    </main>
  );
}
