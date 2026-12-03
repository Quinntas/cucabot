import { BRAND } from "@cucabot/contract";
import { Card, CardContent } from "@cucabot/ui/components/card";
import { createFileRoute, Link } from "@tanstack/react-router";
import { LegalPageLayout, type LegalSectionItem } from "#components/marketing/public-shell";
import { LEGAL_EFFECTIVE_DATE, LEGAL_EFFECTIVE_ISO } from "#lib/landing-data";
import { buildLegalPageJsonLd, buildSeoHead } from "#lib/seo";

const TERMS_TITLE = `Terms of Service · ${BRAND.displayName}`;
const TERMS_DESCRIPTION = `Terms governing use of the ${BRAND.displayName} Cloud Service, GitHub App, CLI, subscriptions billed via Polar.sh, and self-hosted software.`;

const SECTIONS: ReadonlyArray<LegalSectionItem> = [
  { id: "acceptance", title: "1. Acceptance & eligibility" },
  { id: "service", title: "2. Cloud service vs self-hosted" },
  { id: "accounts", title: "3. Accounts & GitHub authorization" },
  { id: "code-ip", title: "4. Your code & intellectual property" },
  { id: "ai-outputs", title: "5. AI outputs & engineering judgment" },
  { id: "byok", title: "6. Third-party models & integrations" },
  { id: "billing", title: "7. Plans, billing & cancellation" },
  { id: "acceptable-use", title: "8. Acceptable use" },
  { id: "disclaimers", title: "9. Disclaimers & liability" },
  { id: "termination", title: "10. Termination & contact" },
];

export const Route = createFileRoute("/terms")({
  head: () =>
    buildSeoHead({
      title: TERMS_TITLE,
      description: TERMS_DESCRIPTION,
      path: "/terms",
      ogType: "article",
      jsonLd: buildLegalPageJsonLd({
        name: TERMS_TITLE,
        description: TERMS_DESCRIPTION,
        path: "/terms",
        dateModified: LEGAL_EFFECTIVE_ISO,
      }),
    }),
  component: TermsOfServicePage,
});

function TermsOfServicePage() {
  return (
    <LegalPageLayout
      eyebrow="Compliance · Terms"
      title="Terms of Service"
      summary={`These Terms of Service govern your access to and use of ${BRAND.displayName}, including our hosted web dashboard, GitHub App, API, and CLI endpoints at ${BRAND.url}.`}
      effectiveDate={LEGAL_EFFECTIVE_DATE}
      sections={SECTIONS}
    >
      <Card>
        <CardContent className="space-y-2 p-5 text-[13px]">
          <p className="font-semibold text-foreground">Key highlights</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              <strong>You own 100% of your code.</strong> We claim no ownership over your
              repositories, pull requests, review comments, or generated patches.
            </li>
            <li>
              <strong>Review before merging.</strong> AI findings, suggestions, and automated fixes
              assist your engineers—your team remains responsible for final code review and merges.
            </li>
            <li>
              <strong>Cancel anytime.</strong> Cloud subscriptions renew via Polar.sh and can be
              canceled before the next billing period from your Billing &amp; Plan page.
            </li>
          </ul>
        </CardContent>
      </Card>

      <section id="acceptance" className="space-y-3">
        <h2>1. Acceptance &amp; eligibility</h2>
        <p>
          By creating an account, installing the {BRAND.displayName} GitHub App, running the CLI
          against our hosted endpoints, or purchasing a paid plan, you agree to these Terms of
          Service and our{" "}
          <Link to="/privacy" className="text-link underline underline-offset-4">
            Privacy Policy
          </Link>
          . If you accept on behalf of a company or GitHub organization, you represent that you have
          authority to bind that organization to these Terms.
        </p>
      </section>

      <section id="service" className="space-y-3">
        <h2>2. Cloud service vs. self-hosted software</h2>
        <p>
          These Terms apply to the managed Cloud Service hosted at <strong>{BRAND.url}</strong>.
          Self-hosted deployments run from the public repository at{" "}
          <a
            href={`https://github.com/${BRAND.githubRepo}`}
            target="_blank"
            rel="noreferrer"
            className="text-link underline underline-offset-4"
          >
            github.com/{BRAND.githubRepo}
          </a>{" "}
          are governed by the repository&apos;s applicable license and run entirely under your own
          infrastructure controls and operational responsibility.
        </p>
      </section>

      <section id="accounts" className="space-y-3">
        <h2>3. Accounts &amp; GitHub authorization</h2>
        <p>
          You authenticate using GitHub or Google OAuth and may generate personal or CI bearer
          tokens for the CLI. You are responsible for maintaining the security of your OAuth
          accounts, CLI tokens, and repository permissions, and for ensuring you have the right to
          enable {BRAND.displayName} on each connected repository.
        </p>
      </section>

      <section id="code-ip" className="space-y-3">
        <h2>4. Your code &amp; intellectual property</h2>
        <p>
          <strong>Customer Content:</strong> You retain all intellectual property rights in your
          source code, diffs, guidelines, review memories, and pull request contributions. You grant{" "}
          {BRAND.displayName} a limited, non-exclusive, revocable license to host, parse, index, and
          transmit Customer Content solely as necessary to provide and secure the Service for your
          authorized repositories.
        </p>
        <p>
          <strong>Service IP:</strong> {BRAND.displayName}, its trademarks, brand marks, interface
          design, and documentation remain our intellectual property, subject to any open-source
          licenses included in the codebase.
        </p>
      </section>

      <section id="ai-outputs" className="space-y-3">
        <h2>5. AI outputs &amp; engineering judgment</h2>
        <p>
          Automated code reviews, summaries, SOC 2 compliance scans, release notes, CI fixes, and
          committable suggestions are generated with deterministic scanners and probabilistic
          language models. Outputs may contain inaccuracies or miss vulnerabilities. You are
          responsible for reviewing, testing, and approving all changes, suggestions, and automated
          commits before merging or deploying to production. Compliance scans assist internal
          readiness and do not constitute formal legal advice or a third-party audit certification.
        </p>
      </section>

      <section id="byok" className="space-y-3">
        <h2>6. Third-party AI providers &amp; integrations</h2>
        <p>
          {BRAND.displayName} allows you to supply your own API keys (such as Anthropic, OpenAI,
          Google Gemini, OpenRouter, Ollama, or OpenAI-compatible endpoints) or connect GitHub
          Models, Google Vertex AI, Jira, ClickUp, Notion, and Slack. You are responsible for
          complying with the terms and usage fees of those third-party providers. We are not
          responsible for outages, rate limits, or policy changes by external providers.
        </p>
      </section>

      <section id="billing" className="space-y-3">
        <h2>7. Plans, billing &amp; cancellation</h2>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong>Free &amp; paid tiers:</strong> Cloud installations start on the Free tier with
            published monthly quotas and may upgrade to Plus, Pro, or custom Business plans.
          </li>
          <li>
            <strong>Merchant of Record:</strong> Paid self-serve subscriptions are billed through{" "}
            <strong>Polar.sh</strong>, which handles payment processing, invoices, and applicable
            sales tax or VAT.
          </li>
          <li>
            <strong>Renewals &amp; cancellation:</strong> Subscriptions automatically renew on a
            monthly or yearly basis unless canceled before the end of the current billing period via
            the Polar billing portal. Access to paid features continues through the end of the paid
            period.
          </li>
          <li>
            <strong>Plan changes &amp; quotas:</strong> Usage quotas reset at the start of each
            Polar billing period (monthly or yearly) on paid plans, and on the 1st of each calendar
            month UTC on the Free tier. If we adjust pricing for existing paid subscribers, we will
            provide at least 30 days&apos; advance notice.
          </li>
        </ul>
      </section>

      <section id="acceptable-use" className="space-y-3">
        <h2>8. Acceptable use</h2>
        <p>You agree not to:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            Circumvent plan limits, probe or attack the Service, or send intentionally malformed
            payloads designed to disrupt worker queues.
          </li>
          <li>
            Connect repositories you are not authorized to access or use the Service to process
            unlawful content or malware intended to harm third parties.
          </li>
          <li>
            Resell or sublicense access to the hosted Cloud Service as a competing managed service
            without written permission.
          </li>
        </ul>
      </section>

      <section id="disclaimers" className="space-y-3">
        <h2>9. Disclaimers &amp; limitation of liability</h2>
        <p>
          To the maximum extent permitted by applicable law, the Service is provided &ldquo;as
          is&rdquo; and &ldquo;as available&rdquo; without warranties of merchantability, fitness
          for a particular purpose, or non-infringement.
        </p>
        <p>
          To the fullest extent permitted by law, neither party will be liable for indirect,
          incidental, special, consequential, or punitive damages, or lost profits or revenue.
          Except for liability that cannot be excluded by law, {BRAND.displayName}&apos;s aggregate
          liability arising out of or relating to the Cloud Service in any 12-month period will not
          exceed the fees you paid to us for the Service during the 12 months preceding the claim
          (or USD $100 if you are on the Free tier).
        </p>
      </section>

      <section id="termination" className="space-y-3">
        <h2>10. Termination, updates &amp; contact</h2>
        <p>
          You may stop using {BRAND.displayName} at any time by uninstalling the GitHub App and
          canceling any active subscription. We may suspend or terminate accounts that materially
          breach these Terms or pose a security risk to other users.
        </p>
        <p>
          We may revise these Terms by posting an updated version with a new effective date. For
          legal inquiries or enterprise agreements, contact{" "}
          <a href="mailto:legal@cucabot.com" className="text-link underline underline-offset-4">
            legal@cucabot.com
          </a>
          .
        </p>
      </section>
    </LegalPageLayout>
  );
}
