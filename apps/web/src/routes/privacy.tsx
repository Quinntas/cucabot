import { BRAND } from "@cucabot/contract";
import { Card, CardContent } from "@cucabot/ui/components/card";
import { createFileRoute, Link } from "@tanstack/react-router";
import { LegalPageLayout, type LegalSectionItem } from "#components/marketing/public-shell";
import { LEGAL_EFFECTIVE_DATE, LEGAL_EFFECTIVE_ISO } from "#lib/landing-data";
import { buildLegalPageJsonLd, buildSeoHead } from "#lib/seo";

const PRIVACY_TITLE = `Privacy Policy · ${BRAND.displayName}`;
const PRIVACY_DESCRIPTION = `How ${BRAND.displayName} handles GitHub repository data, review memory, encrypted API keys, OAuth tokens, and Polar.sh billing information.`;

const SECTIONS: ReadonlyArray<LegalSectionItem> = [
  { id: "scope", title: "1. Scope & deployment modes" },
  { id: "data-collected", title: "2. Information we process" },
  { id: "how-we-use", title: "3. How we use information" },
  { id: "ai-models", title: "4. AI providers & zero training" },
  { id: "security", title: "5. Security & encryption" },
  { id: "subprocessors", title: "6. Sub-processors & sharing" },
  { id: "retention", title: "7. Data retention & deletion" },
  { id: "rights", title: "8. Your privacy rights" },
  { id: "changes", title: "9. Changes & contact" },
];

export const Route = createFileRoute("/privacy")({
  head: () =>
    buildSeoHead({
      title: PRIVACY_TITLE,
      description: PRIVACY_DESCRIPTION,
      path: "/privacy",
      ogType: "article",
      jsonLd: buildLegalPageJsonLd({
        name: PRIVACY_TITLE,
        description: PRIVACY_DESCRIPTION,
        path: "/privacy",
        dateModified: LEGAL_EFFECTIVE_ISO,
      }),
    }),
  component: PrivacyPolicyPage,
});

function PrivacyPolicyPage() {
  return (
    <LegalPageLayout
      eyebrow="Compliance · Privacy"
      title="Privacy Policy"
      summary={`This policy explains what data ${BRAND.displayName} collects, how your code and credentials are protected, and the rights you have over your data under GDPR, CCPA/CPRA, and LGPD.`}
      effectiveDate={LEGAL_EFFECTIVE_DATE}
      sections={SECTIONS}
    >
      <Card>
        <CardContent className="space-y-2 p-5 text-[13px]">
          <p className="font-semibold text-foreground">Plain-language summary</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              <strong>Your code never trains AI models.</strong> We do not use your repositories,
              diffs, comments, or review memory to train models.
            </li>
            <li>
              <strong>Opt-in by default.</strong> Repositories are not reviewed or indexed until an
              installation admin explicitly enables them.
            </li>
            <li>
              <strong>Encrypted secrets.</strong> Vault-backed model API keys and integration
              secrets are encrypted at rest with AES-256-GCM; OAuth tokens are encrypted separately
              by Better Auth (XChaCha20-Poly1305).
            </li>
            <li>
              <strong>Self-hosted stays yours.</strong> When you self-host {BRAND.displayName}, no
              telemetry or repository data is sent to us.
            </li>
          </ul>
        </CardContent>
      </Card>

      <section id="scope" className="space-y-3">
        <h2>1. Scope &amp; deployment modes</h2>
        <p>
          This Privacy Policy applies to the hosted {BRAND.displayName} web application, API, CLI
          endpoints, and GitHub App operated at <strong>{BRAND.url}</strong> (&ldquo;Cloud
          Service&rdquo;).
        </p>
        <p>
          If you deploy {BRAND.displayName} on your own infrastructure using Docker Compose,
          Dokploy, or from source (&ldquo;Self-Hosted Deployment&rdquo;), your organization operates
          as the sole data controller and processor. Self-Hosted Deployments do not transmit source
          code, usage analytics, or credentials back to {BRAND.displayName}.
        </p>
      </section>

      <section id="data-collected" className="space-y-3">
        <h2>2. Information we process</h2>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <h3>Account &amp; authentication data</h3>
            <p>
              When you sign in via GitHub or Google OAuth through Better Auth, we store your name,
              email address, provider account identifier, organization membership metadata, and
              encrypted OAuth tokens required to sync GitHub installations or call GitHub Models /
              Google Vertex AI on your behalf.
            </p>
          </div>

          <div className="space-y-1.5">
            <h3>Repository, pull request &amp; code graph data</h3>
            <p>
              For repositories you explicitly enable, {BRAND.displayName} processes pull request
              diffs, commit metadata, base-branch configuration files (
              <code>{BRAND.repoConfigFile}</code> and <code>REVIEW.md</code>), and review thread
              comments. To power cross-file reviews, we build a tree-sitter symbol and edge graph
              (symbols, imports, calls, heritage, and test links) for enabled repositories. When you
              use the local CLI, only your local diff and changed file snapshots are transmitted to
              the server for the duration of the command.
            </p>
          </div>

          <div className="space-y-1.5">
            <h3>Review memory &amp; guidelines</h3>
            <p>
              When review threads with replies are resolved or findings are fixed in merged pull
              requests, {BRAND.displayName} stores concise learned conventions (&ldquo;Review
              Memory&rdquo;) and team guidelines so future reviews reflect your engineering
              standards and suppress dismissed noise.
            </p>
          </div>

          <div className="space-y-1.5">
            <h3>Encrypted credentials &amp; integration tokens</h3>
            <p>
              If you add bring-your-own-key (BYOK) LLM keys, CLI personal/CI tokens (stored as
              one-way hashes), or optional Jira, ClickUp, Notion, and Slack credentials, we store
              them solely to execute the workflows you configure.
            </p>
          </div>

          <div className="space-y-1.5">
            <h3>Billing, usage &amp; cost metrics</h3>
            <p>
              Paid Cloud Service subscriptions are processed by <strong>Polar.sh</strong> acting as
              Merchant of Record. We store your Polar customer identifier, subscription tier,
              billing interval, renewal status, and aggregate monthly usage counters (reviews, agent
              runs, enabled repositories, and token/cache cost telemetry for your Insights
              dashboard). We do not collect or store full payment card numbers.
            </p>
          </div>

          <div className="space-y-1.5">
            <h3>Cookies &amp; browser storage</h3>
            <p>
              We use strictly necessary cookies for authentication sessions and optional browser
              storage for your theme preference. See our{" "}
              <Link to="/cookies" className="text-link underline underline-offset-4">
                Cookie Policy
              </Link>{" "}
              for the complete inventory.
            </p>
          </div>
        </div>
      </section>

      <section id="how-we-use" className="space-y-3">
        <h2>3. How we use information</h2>
        <p>We process personal and repository data only to:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Authenticate users, enforce organization role permissions, and manage CLI tokens.</li>
          <li>
            Deliver automated pull request reviews, summaries, secret scans, compliance checks, CI
            and review fixes, release notes, and PR thread Q&amp;A.
          </li>
          <li>Maintain repository code graphs, guidelines, and managed review memory.</li>
          <li>
            Enforce plan quotas, reconcile Polar.sh subscriptions, and provide engineering insights
            visible only to authorized members of your GitHub installation.
          </li>
          <li>
            Protect platform security, verify GitHub webhook signatures, and prevent abuse or prompt
            injection.
          </li>
        </ul>
      </section>

      <section id="ai-models" className="space-y-3">
        <h2>4. AI providers &amp; zero training</h2>
        <p>
          {BRAND.displayName} <strong>never</strong> trains or fine-tunes AI models on your source
          code, diffs, pull requests, guidelines, or learned memories.
        </p>
        <p>
          When a review or agent runs, relevant diff hunks, bounded code-graph context, and active
          guidelines are sent to the model provider configured for your organization or repository
          (such as Anthropic, OpenAI, Google Gemini, OpenRouter, GitHub Models, Google Vertex AI,
          Ollama, or an OpenAI-compatible endpoint). Data handling at that provider is governed by
          your direct account or enterprise API agreement with them. If you enable our optional
          hosted fallback model on eligible Cloud plans, we route exclusively through API endpoints
          configured for zero-training retention.
        </p>
      </section>

      <section id="security" className="space-y-3">
        <h2>5. Security &amp; encryption</h2>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong>Encryption at rest &amp; in transit:</strong> All traffic uses TLS/HTTPS.
            Vault-backed LLM API keys and integration secrets are encrypted with AES-256-GCM using a
            dedicated server encryption key, while GitHub and Google OAuth tokens are encrypted at
            rest by Better Auth using XChaCha20-Poly1305.
          </li>
          <li>
            <strong>Least-privilege scoping:</strong> Configuration files and <code>REVIEW.md</code>{" "}
            guidelines are read exclusively from the base branch to mitigate untrusted pull request
            prompt injection.
          </li>
          <li>
            <strong>Webhook &amp; session hardening:</strong> GitHub webhooks are verified with HMAC
            signatures; authentication cookies use <code>HttpOnly</code> and secure flags over
            HTTPS; personal CLI tokens expire automatically (default 90 days) and can be revoked
            immediately.
          </li>
        </ul>
      </section>

      <section id="subprocessors" className="space-y-3">
        <h2>6. Sub-processors &amp; third-party sharing</h2>
        <p>
          We do not sell personal information or share it for cross-context behavioral advertising.
          We share data only with infrastructure and workflow providers strictly needed to operate
          the Cloud Service or enabled by you:
        </p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong>GitHub:</strong> OAuth authentication, GitHub App webhooks, PR comments, check
            runs, and optional GitHub Models inference.
          </li>
          <li>
            <strong>Google Cloud (optional):</strong> OAuth sign-in and Vertex AI inference if you
            connect a Google account.
          </li>
          <li>
            <strong>Google Analytics (optional):</strong> Visit statistics on {BRAND.url}. The
            Google tag loads there with Consent Mode: no analytics cookies are set unless you allow
            analytics in the cookie notice, and ad features are always off.
          </li>
          <li>
            <strong>Polar.sh:</strong> Subscription checkout, invoicing, tax handling, and billing
            portal for paid Cloud plans.
          </li>
          <li>
            <strong>User-configured LLM &amp; workflow tools:</strong> Only the AI model providers
            and optional Jira, ClickUp, Notion, or Slack destinations you explicitly configure.
          </li>
        </ul>
      </section>

      <section id="retention" className="space-y-3">
        <h2>7. Data retention &amp; deletion</h2>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong>Credentials &amp; CLI tokens:</strong> Model API keys and integration secrets
            are deleted immediately when you remove them in the dashboard. Revoking a CLI token
            invalidates it immediately (setting a revocation timestamp) while retaining its hashed
            audit metadata until account deletion.
          </li>
          <li>
            <strong>Repositories, code graphs &amp; memory:</strong> Retained while your repository
            is active. Disabling a repository stops new indexing and reviews immediately; deleting
            or uninstalling the GitHub App lets you request full deletion of indexed code graphs,
            activity logs, and review memory.
          </li>
          <li>
            <strong>Insights &amp; run logs:</strong> Retained in accordance with your plan&apos;s
            insights history window and operational backup schedules (rolling backups expire within
            30 days).
          </li>
          <li>
            <strong>Billing records:</strong> Retained as required by tax and accounting law via
            Polar.sh.
          </li>
        </ul>
      </section>

      <section id="rights" className="space-y-3">
        <h2>8. Your privacy rights (GDPR, CCPA/CPRA &amp; LGPD)</h2>
        <p>
          Depending on your jurisdiction—including the European Economic Area, the United Kingdom,
          California, and Brazil—you have the right to access, correct, export, restrict, or delete
          your personal data, withdraw consent for optional processing, and lodge a complaint with
          your local supervisory authority.
        </p>
        <p>
          You can exercise most controls directly in your {BRAND.displayName} dashboard (revoking
          tokens, deleting credentials, archiving or deleting memories, and disabling repositories).
          For formal data access, portability, or deletion requests, email{" "}
          <a href="mailto:privacy@cucabot.com" className="text-link underline underline-offset-4">
            privacy@cucabot.com
          </a>
          . We respond within 30 days (or shorter periods where required by applicable law).
        </p>
      </section>

      <section id="changes" className="space-y-3">
        <h2>9. Changes &amp; contact</h2>
        <p>
          We may update this Privacy Policy as {BRAND.displayName} evolves. Material changes will be
          indicated by updating the effective date above and, where appropriate, notifying account
          administrators.
        </p>
        <p>
          Questions or security disclosures:{" "}
          <a href="mailto:privacy@cucabot.com" className="text-link underline underline-offset-4">
            privacy@cucabot.com
          </a>
          .
        </p>
      </section>
    </LegalPageLayout>
  );
}
