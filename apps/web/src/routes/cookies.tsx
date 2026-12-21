import { BRAND } from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import { Switch } from "@cucabot/ui/components/switch";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Check, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { LegalPageLayout, type LegalSectionItem } from "#components/marketing/public-shell";
import { COOKIE_CONSENT_STORAGE_KEY, useCookieConsent } from "#lib/cookie-consent";
import { LEGAL_EFFECTIVE_DATE, LEGAL_EFFECTIVE_ISO } from "#lib/landing-data";
import { buildLegalPageJsonLd, buildSeoHead } from "#lib/seo";

const COOKIES_TITLE = `Cookie Policy · ${BRAND.displayName}`;
const COOKIES_DESCRIPTION = `Complete list of cookies and local storage keys used by ${BRAND.displayName}, why we use them, and controls to manage your preferences.`;

const SECTIONS: ReadonlyArray<LegalSectionItem> = [
  { id: "overview", title: "1. What we use (and don't use)" },
  { id: "preferences", title: "2. Manage your preferences" },
  { id: "inventory", title: "3. Exact cookie & storage inventory" },
  { id: "third-parties", title: "4. Third-party OAuth & checkout" },
  { id: "browser-controls", title: "5. Browser controls & contact" },
];

const STORAGE_INVENTORY = [
  {
    name: "better-auth.session_token",
    mechanism: "First-party cookie (HttpOnly, SameSite=Lax)",
    category: "Strictly necessary",
    duration: "Session / active login window",
    purpose:
      "Maintains your authenticated dashboard session. Prefixed with __Secure- automatically over HTTPS.",
  },
  {
    name: "better-auth.state",
    mechanism: "First-party cookie (HttpOnly, Secure on HTTPS)",
    category: "Strictly necessary",
    duration: "Short-lived (OAuth flow)",
    purpose: "Protects GitHub and Google OAuth sign-in callbacks against CSRF attacks.",
  },
  {
    name: "cucabot-theme",
    mechanism: "Browser localStorage",
    category: "Functional",
    duration: "Persistent until cleared",
    purpose:
      "Stores your selected interface theme (Light, Dark, or System) to prevent paint flash.",
  },
  {
    name: "_ga, _ga_<container>",
    mechanism: "First-party cookies set by the Google tag",
    category: "Analytics (optional)",
    duration: "Up to 2 years",
    purpose: `Counts visits and how people find ${BRAND.url}. Set only after you allow analytics; never on self-hosted installs.`,
  },
  {
    name: COOKIE_CONSENT_STORAGE_KEY,
    mechanism: "Browser localStorage",
    category: "Strictly necessary",
    duration: "Persistent until cleared",
    purpose: "Records your cookie notice choice so we respect it on subsequent visits.",
  },
] as const;

export const Route = createFileRoute("/cookies")({
  head: () =>
    buildSeoHead({
      title: COOKIES_TITLE,
      description: COOKIES_DESCRIPTION,
      path: "/cookies",
      ogType: "article",
      jsonLd: buildLegalPageJsonLd({
        name: COOKIES_TITLE,
        description: COOKIES_DESCRIPTION,
        path: "/cookies",
        dateModified: LEGAL_EFFECTIVE_ISO,
      }),
    }),
  component: CookiePolicyPage,
});

const notifyResult = (persisted: boolean, savedMessage: string, sessionMessage: string) => {
  if (persisted) {
    toast.success(savedMessage);
  } else {
    toast.info(sessionMessage);
  }
};

function CookiePreferencesCard() {
  const { consent, hydrated, acceptAll, acceptEssentialOnly, savePreferences, saveAnalytics } =
    useCookieConsent();
  const preferencesEnabled = consent?.preferences ?? true;
  const analyticsEnabled = consent?.analytics ?? false;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">Your storage preferences</CardTitle>
          {hydrated && consent !== null ? (
            <Badge variant="outline" className="gap-1 font-mono text-[11px]">
              <Check className="size-3 text-success" aria-hidden />
              {consent.preferences && consent.analytics
                ? "All enabled"
                : consent.preferences || consent.analytics
                  ? "Custom"
                  : "Essential only"}
            </Badge>
          ) : (
            <Badge variant="secondary" className="font-mono text-[11px]">
              Not yet saved
            </Badge>
          )}
        </div>
        <CardDescription>
          Changes apply immediately on this browser. Disabling functional preferences clears your
          stored theme preference and prevents persisting future theme changes across visits.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-start justify-between gap-4 rounded-lg border p-3.5">
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">Strictly necessary</p>
            <p className="text-xs text-muted-foreground">
              Required for signing in with GitHub or Google, protecting OAuth callbacks, and storing
              this consent choice. Cannot be disabled.
            </p>
          </div>
          <Switch checked disabled aria-label="Strictly necessary cookies always active" />
        </div>

        <div className="flex items-start justify-between gap-4 rounded-lg border p-3.5">
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">Functional preferences</p>
            <p className="text-xs text-muted-foreground">
              Remembers your Light / Dark / System theme across visits in localStorage.
            </p>
          </div>
          <Switch
            checked={preferencesEnabled}
            onCheckedChange={(checked) => {
              const { persisted } = savePreferences(checked);
              notifyResult(
                persisted,
                checked ? "Functional preferences enabled" : "Switched to strictly necessary only",
                checked
                  ? "Functional preferences applied for this session only (browser storage unavailable)"
                  : "Essential-only applied for this session only (browser storage unavailable)",
              );
            }}
            aria-label="Toggle functional preference cookies and local storage"
          />
        </div>

        <div className="flex items-start justify-between gap-4 rounded-lg border p-3.5">
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">Analytics</p>
            <p className="text-xs text-muted-foreground">
              Google Analytics, through the Google tag, so we can see how people find{" "}
              {BRAND.displayName}. Loaded only on {BRAND.url} and only if you allow it.
            </p>
          </div>
          <Switch
            checked={analyticsEnabled}
            onCheckedChange={(checked) => {
              const { persisted } = saveAnalytics(checked);
              notifyResult(
                persisted,
                checked ? "Analytics enabled" : "Analytics turned off",
                checked
                  ? "Analytics applied for this session only (browser storage unavailable)"
                  : "Analytics turned off for this session only (browser storage unavailable)",
              );
            }}
            aria-label="Toggle analytics cookies"
          />
        </div>

        <div className="flex items-start justify-between gap-4 rounded-lg border bg-muted/40 p-3.5">
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">Advertising</p>
            <p className="text-xs text-muted-foreground">
              Not used. {BRAND.displayName} does not load ad networks or retargeting pixels, and
              keeps Google&apos;s ad storage off.
            </p>
          </div>
          <Badge variant="outline" className="shrink-0 font-mono text-[11px]">
            None loaded
          </Badge>
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          <Button
            size="sm"
            onClick={() => {
              const { persisted } = acceptAll();
              notifyResult(
                persisted,
                "Saved: all cookies & functional storage enabled",
                "Applied for this session only (browser storage unavailable)",
              );
            }}
          >
            Accept all
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const { persisted } = acceptEssentialOnly();
              notifyResult(
                persisted,
                "Saved: strictly necessary cookies only",
                "Essential-only applied for this session only (browser storage unavailable)",
              );
            }}
          >
            Essential only
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function CookiePolicyPage() {
  return (
    <LegalPageLayout
      eyebrow="Compliance · Cookies"
      title="Cookie Policy"
      summary={`We keep browser storage minimal and transparent. ${BRAND.displayName} sets cookies required for authentication, optional UI preferences, and—only if you allow it—Google Analytics. Never ad trackers.`}
      effectiveDate={LEGAL_EFFECTIVE_DATE}
      sections={SECTIONS}
    >
      <section id="overview" className="space-y-3">
        <h2>1. What we use (and don&apos;t use)</h2>
        <p>
          Cookies are small text files stored by your browser when you visit a site. Browser{" "}
          <code>localStorage</code> stores lightweight key-value preferences locally on your device
          without transmitting them on every HTTP request.
        </p>
        <div className="flex items-start gap-3 rounded-xl border bg-card p-4 text-[13px]">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-link" aria-hidden />
          <p>
            <strong>Zero tracking bloat:</strong> {BRAND.displayName} self-hosts its Geist and Geist
            Mono fonts directly from the app bundle and does not load ad networks or cross-site
            marketing cookies. The only third-party script is the Google tag on {BRAND.url}. Until
            you allow analytics it runs with analytics storage denied, so it sets no Google
            Analytics cookies.
          </p>
        </div>
      </section>

      <section id="preferences" className="space-y-3">
        <h2>2. Manage your preferences</h2>
        <CookiePreferencesCard />
      </section>

      <section id="inventory" className="space-y-3">
        <h2>3. Exact cookie &amp; storage inventory</h2>
        <p>
          Below is the complete list of cookies and <code>localStorage</code> keys set by{" "}
          {BRAND.displayName}:
        </p>
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b bg-muted/60 text-foreground">
                <th className="px-3.5 py-2.5 font-medium">Name</th>
                <th className="px-3.5 py-2.5 font-medium">Category</th>
                <th className="px-3.5 py-2.5 font-medium">Duration</th>
                <th className="px-3.5 py-2.5 font-medium">Purpose</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {STORAGE_INVENTORY.map((row) => (
                <tr key={row.name} className="align-top">
                  <td className="px-3.5 py-3">
                    <div className="font-mono font-medium text-foreground">{row.name}</div>
                    <div className="mt-0.5 text-[11px] text-muted-foreground">{row.mechanism}</div>
                  </td>
                  <td className="px-3.5 py-3 whitespace-nowrap text-foreground">{row.category}</td>
                  <td className="px-3.5 py-3 whitespace-nowrap">{row.duration}</td>
                  <td className="px-3.5 py-3">{row.purpose}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section id="third-parties" className="space-y-3">
        <h2>4. Third-party OAuth &amp; checkout redirects</h2>
        <p>
          When you leave {BRAND.url} to sign in via <strong>GitHub</strong> or{" "}
          <strong>Google</strong>, or to complete a paid subscription checkout or manage billing on{" "}
          <strong>Polar.sh</strong>, those external domains set and govern their own cookies under
          their respective privacy and cookie policies.
        </p>
      </section>

      <section id="browser-controls" className="space-y-3">
        <h2>5. Browser controls &amp; contact</h2>
        <p>
          Most browsers allow you to inspect, block, or delete cookies and site storage at any time
          in browser settings. Blocking strictly necessary cookies will prevent signing into the
          dashboard.
        </p>
        <p>
          For related details on how we handle personal data, see our{" "}
          <Link to="/privacy" className="text-link underline underline-offset-4">
            Privacy Policy
          </Link>{" "}
          and{" "}
          <Link to="/terms" className="text-link underline underline-offset-4">
            Terms of Service
          </Link>
          , or email{" "}
          <a href="mailto:privacy@cucabot.com" className="text-link underline underline-offset-4">
            privacy@cucabot.com
          </a>
          .
        </p>
      </section>
    </LegalPageLayout>
  );
}
