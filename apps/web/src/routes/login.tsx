import { type SocialProvider, signInWith } from "@cucabot/client";
import { Alert, AlertDescription } from "@cucabot/ui/components/alert";
import { Button } from "@cucabot/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import { Spinner } from "@cucabot/ui/components/spinner";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { Brain, Network, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { Wordmark } from "#components/brand";
import { GitHubIcon, GoogleIcon } from "#components/provider-icons";
import { LoginSearch } from "#lib/search";
import { buildSeoHead } from "#lib/seo";

export const Route = createFileRoute("/login")({
  ssr: false,
  validateSearch: LoginSearch,
  beforeLoad: async ({ context, search }) => {
    const signedIn = await context.queryClient
      .ensureQueryData(context.queries.me())
      .then(() => true)
      .catch(() => false);
    if (signedIn) {
      throw redirect({ to: search.redirect ?? "/app" });
    }
  },
  head: () =>
    buildSeoHead({
      title: "Sign in · cucabot",
      description: "Sign in to cucabot with GitHub or Google to manage repositories and reviews.",
      path: "/login",
      noIndex: true,
    }),
  component: LoginPage,
});

const HIGHLIGHTS = [
  {
    icon: Network,
    title: "Reads the code graph",
    text: "Callers, dependents and tests in every review.",
  },
  {
    icon: Brain,
    title: "Learns your team",
    text: "Feedback you act on becomes memory. Noise never returns.",
  },
  {
    icon: ShieldCheck,
    title: "Yours to run",
    text: "Self-hosted. Your keys, or your own GitHub / Google account.",
  },
] as const;

/** "Code as the hero": a sample finding in the shape cucabot posts on PRs. */
function SampleFinding() {
  return (
    <div className="rounded-xl border bg-card/80 p-4 shadow-xl shadow-black/20 backdrop-blur">
      <div className="mb-3 flex items-center gap-2 text-xs">
        <span className="size-2 rounded-full bg-severity-high" aria-hidden />
        <span className="font-medium">High</span>
        <span className="text-muted-foreground">· bug · Blocker</span>
        <span className="ml-auto font-mono text-muted-foreground">src/billing/charge.ts:42</span>
      </div>
      <p className="text-sm font-medium">`customer` can be undefined after a deleted account</p>
      <pre className="mt-3 overflow-hidden rounded-md bg-muted p-3 font-mono text-[12px] leading-5">
        <span className="text-muted-foreground"> 41 </span>
        {"const customer = await findCustomer(id);\n"}
        <span className="text-destructive">-42 </span>
        {"charge(customer.card, amount);\n"}
        <span className="text-success">+42 </span>
        {"if (!customer) return notFound(id);"}
      </pre>
      <p className="mt-3 text-xs text-muted-foreground">
        Learned from 4 PRs · 87% confidence · <span className="text-link">Fixed in 9f2c4a1</span>
      </p>
    </div>
  );
}

function LoginPage() {
  const { authClient } = Route.useRouteContext();
  const search = Route.useSearch();
  const [pending, setPending] = useState<SocialProvider | null>(null);

  const signIn = async (provider: SocialProvider) => {
    setPending(provider);
    const result = await signInWith(authClient, provider, search.redirect ?? "/app");
    if (result.error !== null) {
      setPending(null);
    }
  };

  return (
    <main className="grid min-h-svh lg:grid-cols-[1.1fr_1fr]">
      <section className="relative hidden overflow-hidden border-r bg-sidebar p-10 lg:flex lg:flex-col">
        <div
          className="pointer-events-none absolute -top-40 -left-40 size-[480px] rounded-full bg-brand/10 blur-3xl"
          aria-hidden
        />
        <Link to="/" className="w-fit" aria-label="cucabot home">
          <Wordmark />
        </Link>
        <div className="relative my-auto flex max-w-lg flex-col gap-8">
          <div className="space-y-3">
            <span className="eyebrow">Self-hosted AI code review</span>
            <h1 className="text-3xl font-semibold tracking-tight text-balance">
              The reviewer that knows your codebase and learns your team.
            </h1>
          </div>
          <SampleFinding />
          <ul className="grid gap-4">
            {HIGHLIGHTS.map((item) => (
              <li key={item.title} className="flex gap-3">
                <item.icon className="mt-0.5 size-4 shrink-0 text-link" aria-hidden />
                <div>
                  <p className="text-sm font-medium">{item.title}</p>
                  <p className="text-[13px] text-muted-foreground">{item.text}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="flex items-center justify-center p-6">
        <div className="flex w-full max-w-sm flex-col gap-6">
          <Link to="/" className="w-fit lg:hidden" aria-label="cucabot home">
            <Wordmark />
          </Link>
          <Card className="rounded-xl">
            <CardHeader>
              <CardTitle className="text-xl tracking-tight">Sign in</CardTitle>
              <CardDescription>Use the account your team installed cucabot with.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {search.error === undefined ? null : (
                <Alert variant="destructive">
                  <AlertDescription>Sign-in was cancelled or failed. Try again.</AlertDescription>
                </Alert>
              )}
              <Button size="lg" disabled={pending !== null} onClick={() => void signIn("github")}>
                {pending === "github" ? <Spinner /> : <GitHubIcon className="size-4" />}
                Continue with GitHub
              </Button>
              <Button
                size="lg"
                variant="outline"
                disabled={pending !== null}
                onClick={() => void signIn("google")}
              >
                {pending === "google" ? <Spinner /> : <GoogleIcon className="size-4" />}
                Continue with Google
              </Button>
              <p className="pt-2 text-xs text-muted-foreground">
                GitHub gives access to your installations and GitHub Models. Google enables Vertex
                AI with your own Google Cloud project.
              </p>
            </CardContent>
          </Card>
          <p className="text-center text-xs text-muted-foreground">
            By continuing, you agree to our{" "}
            <Link to="/terms" className="text-link underline underline-offset-4">
              Terms
            </Link>
            ,{" "}
            <Link to="/privacy" className="text-link underline underline-offset-4">
              Privacy Policy
            </Link>
            , and{" "}
            <Link to="/cookies" className="text-link underline underline-offset-4">
              Cookie Policy
            </Link>
            .
          </p>
        </div>
      </section>
    </main>
  );
}
