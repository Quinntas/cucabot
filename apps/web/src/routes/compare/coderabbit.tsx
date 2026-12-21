import { BRAND } from "@cucabot/contract";
import { createFileRoute } from "@tanstack/react-router";
import { ComparePageLayout, CompareTable } from "#components/marketing/compare";
import {
  COMPARE_CHECKED,
  FREE_REPOS,
  FREE_REVIEWS,
  PLUS_MONTHLY_USD,
  PRO_MONTHLY_USD,
} from "#lib/compare-data";
import { buildLegalPageJsonLd, buildSeoHead } from "#lib/seo";

const TITLE = `${BRAND.displayName} vs CodeRabbit: a self-hosted, bring-your-own-key alternative`;
const DESCRIPTION = `How ${BRAND.displayName} compares with CodeRabbit on pricing, self-hosting, model choice, and source code. Flat price per organization, your own model key, free self-hosting.`;
const PATH = "/compare/coderabbit";

const source = (href: string, label: string) => (
  <a
    href={href}
    target="_blank"
    rel="noreferrer"
    className="text-link underline-offset-4 hover:underline"
  >
    {label}
  </a>
);

export const Route = createFileRoute("/compare/coderabbit")({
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
  component: CompareCodeRabbitPage,
});

function CompareCodeRabbitPage() {
  return (
    <ComparePageLayout
      eyebrow="Compare"
      title={`${BRAND.displayName} vs CodeRabbit`}
      summary={`Both review GitHub pull requests with AI. ${BRAND.displayName} is built for teams who want to choose the model, pay one flat price per organization, or run the whole thing on their own server.`}
    >
      <CompareTable
        theirsLabel="CodeRabbit"
        caption={
          <>
            CodeRabbit details are from its{" "}
            {source("https://www.coderabbit.ai/pricing", "pricing page")} and{" "}
            {source("https://docs.coderabbit.ai/self-hosted/overview", "self-hosting docs")},
            checked {COMPARE_CHECKED}. Plans change; check their site for current terms.
          </>
        }
        rows={[
          {
            label: "Pricing",
            ours: `Flat per GitHub organization: Plus $${PLUS_MONTHLY_USD}/mo, Pro $${PRO_MONTHLY_USD}/mo. No per-seat or per-review charge.`,
            theirs:
              "Per review on current plans: Essentials 1 credit ($1) per review, Advanced 3 credits per review. Older plans were per developer.",
          },
          {
            label: "Free plan",
            ours: `Private repos included: ${FREE_REPOS} repositories and ${FREE_REVIEWS} reviews a month.`,
            theirs: "Free for public repositories; private pull requests get summaries only.",
          },
          {
            label: "Self-hosting",
            ours: "Free on any plan, any team size. One Docker Compose file.",
            theirs: "Enterprise only, from 500 seats, set up with their team.",
          },
          {
            label: "Choose your model",
            ours: "Every plan: your own key (Anthropic, OpenAI, Gemini, OpenRouter, Ollama…), or sign in with GitHub Models, Vertex AI, or a ChatGPT plan.",
            theirs: "Bring your own model on self-hosted Enterprise.",
          },
          {
            label: "Source code",
            ours: "Available on GitHub under the Functional Source License; each release becomes Apache 2.0 after two years.",
            theirs: "Not published.",
          },
          {
            label: "Git hosts",
            ours: "GitHub.",
            theirs: "GitHub, GitLab, Azure DevOps, and Bitbucket.",
          },
        ]}
      />

      <section>
        <h2>What a flat price means in practice</h2>
        <p>
          With per-review pricing, the bill grows with every pull request. A team that opens 300
          pull requests a month pays for 300 reviews. On {BRAND.displayName} Plus the platform costs
          ${PLUS_MONTHLY_USD} a month whatever the volume within your plan, and you pay your model
          provider directly for the tokens, with no markup. You can see that spend per review in the
          dashboard and set a monthly cap.
        </p>
      </section>

      <section>
        <h2>What {BRAND.displayName} does on each pull request</h2>
        <ul>
          <li>
            <strong>Reviews with the code graph.</strong> A tree-sitter graph of the repository
            shows which code depends on the change, so the review looks past the diff.
          </li>
          <li>
            <strong>Learns your conventions.</strong> When your team resolves a review thread, the
            lesson goes into review memory and the same comment doesn&apos;t come back.
          </li>
          <li>
            <strong>Merge risk and auto-approval.</strong> Every review rates the merge risk, and an
            optional policy approves the low-risk ones.
          </li>
          <li>
            <strong>Agents that fix things.</strong> A CI fixer, <code>@cucabot fix this</code>, a
            weekly dependency bundle, and a fix-all prompt for Claude Code, Codex, or Cursor.
          </li>
        </ul>
      </section>

      <section>
        <h2>When CodeRabbit is the better choice</h2>
        <ul>
          <li>
            Your code lives on GitLab, Azure DevOps, or Bitbucket. {BRAND.displayName} is
            GitHub-only.
          </li>
          <li>You want reviews inside your editor through an IDE extension.</li>
          <li>You would rather not manage a model provider account at all.</li>
        </ul>
      </section>
    </ComparePageLayout>
  );
}
