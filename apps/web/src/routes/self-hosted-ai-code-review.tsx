import { BRAND } from "@cucabot/contract";
import { createFileRoute } from "@tanstack/react-router";
import { ComparePageLayout } from "#components/marketing/compare";
import { SUPPORTED_PROVIDERS } from "#lib/landing-data";
import { buildLegalPageJsonLd, buildSeoHead } from "#lib/seo";

const TITLE = `Self-hosted AI code review for GitHub · ${BRAND.displayName}`;
const DESCRIPTION = `Run AI pull request reviews on your own server with your own model key. ${BRAND.displayName} deploys with Docker Compose, keeps code between GitHub, your server, and your model provider, and is free to self-host.`;
const PATH = "/self-hosted-ai-code-review";

export const Route = createFileRoute("/self-hosted-ai-code-review")({
  head: () =>
    buildSeoHead({
      title: TITLE,
      description: DESCRIPTION,
      path: PATH,
      ogType: "article",
      jsonLd: buildLegalPageJsonLd({
        name: TITLE,
        description: DESCRIPTION,
        path: PATH,
        dateModified: "2026-12-21",
      }),
    }),
  component: SelfHostedPage,
});

function SelfHostedPage() {
  return (
    <ComparePageLayout
      eyebrow="Self-hosted"
      title="Self-hosted AI code review for GitHub"
      summary={`${BRAND.displayName} reviews your pull requests from your own server, with the model you choose. Self-hosting is free, with every feature unlocked and no seat limits.`}
    >
      <section>
        <h2>Your code stays on your path</h2>
        <p>
          A self-hosted {BRAND.displayName} talks to three places: GitHub, your own Postgres
          database, and the model provider you configure. Nothing goes through our servers. Point it
          at a local model with Ollama and the code never leaves your network.
        </p>
      </section>

      <section>
        <h2>Bring any model</h2>
        <p>Add a key or sign in with an account you already have:</p>
        <ul>
          {SUPPORTED_PROVIDERS.map((provider) => (
            <li key={provider.provider}>
              <strong>{provider.name}</strong>: {provider.auth}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2>Up and running in three steps</h2>
        <ol className="space-y-2 [&>li]:ml-5 [&>li]:list-decimal">
          <li>
            Create a GitHub App for your organization. A script in the repository fills in the
            permissions for you.
          </li>
          <li>
            Copy <code>.env.example</code> to <code>.env</code> and add the app&apos;s credentials.
          </li>
          <li>
            Run <code>docker compose up -d</code>, open the dashboard, and turn reviews on for a
            repository.
          </li>
        </ol>
        <p>
          The{" "}
          <a
            href={`https://github.com/${BRAND.githubRepo}#self-hosting-with-docker`}
            target="_blank"
            rel="noreferrer"
            className="text-link underline-offset-4 hover:underline"
          >
            self-hosting guide
          </a>{" "}
          covers each step, including deploying on Dokploy.
        </p>
      </section>

      <section>
        <h2>What you get</h2>
        <ul>
          <li>Pull request reviews backed by a tree-sitter code graph of the repository.</li>
          <li>Review memory that learns from the threads your team resolves.</li>
          <li>
            Merge risk, an optional auto-approval policy, and dependency and supply-chain checks.
          </li>
          <li>
            A CI fixer, <code>@cucabot fix this</code>, release notes, and a weekly dependency
            bundle.
          </li>
          <li>A dashboard with insights, per-review model spend, and a monthly spend cap.</li>
        </ul>
      </section>

      <section>
        <h2>License</h2>
        <p>
          The source is on GitHub under the Functional Source License (FSL-1.1-ALv2). You can run it
          for your own team for free; offering it as a competing hosted service isn&apos;t allowed.
          Each release becomes Apache 2.0 two years after it ships.
        </p>
      </section>
    </ComparePageLayout>
  );
}
