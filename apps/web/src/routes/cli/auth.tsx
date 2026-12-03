import { isUnauthorized } from "@cucabot/client";
import { BRAND } from "@cucabot/contract";
import { Button } from "@cucabot/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import { Spinner } from "@cucabot/ui/components/spinner";
import { useMutation } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { Check, Copy, ShieldCheck, Terminal } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Wordmark } from "#components/brand";
import { CliAuthSearch } from "#lib/search";

export const Route = createFileRoute("/cli/auth")({
  ssr: false,
  validateSearch: CliAuthSearch,
  beforeLoad: async ({ context, location }) => {
    try {
      const me = await context.queryClient.ensureQueryData(context.queries.me());
      return { me };
    } catch (error) {
      if (isUnauthorized(error)) {
        throw redirect({ to: "/login", search: { redirect: location.href } });
      }
      throw error;
    }
  },
  head: () => ({
    meta: [
      { title: `Authorize CLI · ${BRAND.displayName}` },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: CliAuthPage,
});

function CliAuthPage() {
  const { port, state, host } = Route.useSearch();
  const { api, me } = Route.useRouteContext();
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const hasLoopback =
    port !== undefined &&
    Number.isInteger(port) &&
    port >= 1024 &&
    port <= 65535 &&
    state !== undefined;

  const authorize = useMutation({
    mutationFn: () =>
      api.createCliToken({
        label: host === undefined || host === "" ? "CLI" : `CLI (${host})`,
        ttlDays: 90,
      }),
    onSuccess: (created) => {
      setIssuedToken(created.token);
      if (hasLoopback) {
        const callback = new URL(`http://127.0.0.1:${port}/callback`);
        callback.searchParams.set("token", created.token);
        callback.searchParams.set("state", state);
        window.location.assign(callback.toString());
      }
    },
    onError: (error) => toast.error(error.message),
  });

  const copyToken = async () => {
    if (issuedToken === null) {
      return;
    }
    await navigator.clipboard.writeText(issuedToken);
    setCopied(true);
    toast.success("Token copied");
  };

  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <div className="flex w-full max-w-md flex-col gap-6">
        <Wordmark />
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <Terminal className="size-5" />
              Authorize {BRAND.displayName} CLI
            </CardTitle>
            <CardDescription>
              Grant a 90-day personal token for{" "}
              <span className="font-medium text-foreground">{me.name}</span> ({me.email}).
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {issuedToken === null ? (
              <div className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
                <div className="flex items-center gap-2 font-medium text-foreground">
                  <ShieldCheck className="size-4 text-success" />
                  {host === undefined || host === "" ? "Local terminal session" : `Host: ${host}`}
                </div>
                <p className="mt-1 text-xs">
                  The CLI will call this server using your account and can be revoked anytime from
                  the dashboard under CLI &amp; Skill.
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <p className="text-sm text-muted-foreground">
                  {hasLoopback
                    ? "Redirecting back to your terminal. If your browser didn't hand off the token automatically, copy it below:"
                    : "Copy this token and paste it into your terminal:"}
                </p>
                <div className="flex items-center gap-2 rounded-lg border bg-muted p-2.5">
                  <code className="flex-1 truncate font-mono text-xs">{issuedToken}</code>
                  <Button size="sm" variant="outline" onClick={() => void copyToken()}>
                    {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                    {copied ? "Copied" : "Copy"}
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
          {issuedToken === null ? (
            <CardFooter className="justify-end border-t pt-6">
              <Button
                size="lg"
                className="w-full"
                disabled={authorize.isPending}
                onClick={() => authorize.mutate()}
              >
                {authorize.isPending ? <Spinner /> : <ShieldCheck />}
                Authorize CLI
              </Button>
            </CardFooter>
          ) : null}
        </Card>
      </div>
    </main>
  );
}
