import { BRAND, contactMailto } from "@cucabot/contract";
import { Button } from "@cucabot/ui/components/button";
import { type Theme, useTheme } from "@cucabot/ui/hooks/use-theme";
import { Link, useRouterState } from "@tanstack/react-router";
import { ArrowRight, Cookie, ExternalLink, Menu, Monitor, Moon, Sun, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { Wordmark } from "#components/brand";
import { GitHubIcon } from "#components/provider-icons";
import { useCookieConsent } from "#lib/cookie-consent";

const NEXT_THEME: Readonly<Record<Theme, Theme>> = {
  system: "dark",
  dark: "light",
  light: "system",
};

const THEME_LABEL: Readonly<Record<Theme, string>> = {
  system: "System theme (click for Dark)",
  dark: "Dark theme (click for Light)",
  light: "Light theme (click for System)",
};

function ThemeCycleButton() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const Icon = theme === "system" ? Monitor : resolvedTheme === "dark" ? Moon : Sun;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={THEME_LABEL[theme]}
      title={THEME_LABEL[theme]}
      onClick={() => setTheme(NEXT_THEME[theme])}
    >
      <Icon className="size-4" aria-hidden />
    </Button>
  );
}

const NAV_LINKS = [
  { hash: "features", label: "Features" },
  { hash: "how-it-works", label: "How it works" },
  { hash: "cli", label: "CLI & Skill" },
  { hash: "pricing", label: "Pricing" },
  { hash: "faq", label: "FAQ" },
] as const;

export function PublicHeader() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const githubUrl = `https://github.com/${BRAND.githubRepo}`;

  return (
    <header className="sticky top-0 z-40 border-b bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <Link
          to="/"
          aria-label={`${BRAND.displayName} home`}
          className="rounded-md focus-visible:outline-2 focus-visible:outline-offset-4"
        >
          <Wordmark />
        </Link>

        <nav aria-label="Primary" className="hidden items-center gap-6 md:flex">
          {NAV_LINKS.map((item) => (
            <Link
              key={item.hash}
              to="/"
              hash={item.hash}
              className="text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="hidden items-center gap-2 md:flex">
          <ThemeCycleButton />
          <Button variant="ghost" size="icon-sm" asChild>
            <a href={githubUrl} target="_blank" rel="noreferrer" aria-label="View on GitHub">
              <GitHubIcon className="size-4" />
            </a>
          </Button>
          <Button variant="ghost" size="sm" asChild>
            <Link to="/login">Sign in</Link>
          </Button>
          <Button size="sm" asChild>
            <Link to="/login">
              Start free
              <ArrowRight className="size-3.5" aria-hidden />
            </Link>
          </Button>
        </div>

        <div className="flex items-center gap-1 md:hidden">
          <ThemeCycleButton />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={mobileOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen((prev) => !prev)}
          >
            {mobileOpen ? <X className="size-4" /> : <Menu className="size-4" />}
          </Button>
        </div>
      </div>

      {mobileOpen ? (
        <div className="border-t bg-background px-4 py-4 md:hidden">
          <nav aria-label="Mobile navigation" className="flex flex-col gap-2">
            {NAV_LINKS.map((item) => (
              <Link
                key={item.hash}
                to="/"
                hash={item.hash}
                onClick={() => setMobileOpen(false)}
                className="rounded-md px-2 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                {item.label}
              </Link>
            ))}
            <div className="mt-2 flex flex-col gap-2 border-t pt-3">
              <Button variant="outline" size="sm" asChild>
                <a href={githubUrl} target="_blank" rel="noreferrer">
                  <GitHubIcon className="size-4" />
                  GitHub repository
                  <ExternalLink className="size-3.5" aria-hidden />
                </a>
              </Button>
              <Button variant="secondary" size="sm" asChild>
                <Link to="/login" onClick={() => setMobileOpen(false)}>
                  Sign in
                </Link>
              </Button>
              <Button size="sm" asChild>
                <Link to="/login" onClick={() => setMobileOpen(false)}>
                  Start free
                  <ArrowRight className="size-3.5" aria-hidden />
                </Link>
              </Button>
            </div>
          </nav>
        </div>
      ) : null}
    </header>
  );
}

export function PublicFooter() {
  const githubUrl = `https://github.com/${BRAND.githubRepo}`;
  return (
    <footer className="border-t bg-card/40">
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-3 lg:col-span-1">
            <Link to="/" aria-label={`${BRAND.displayName} home`}>
              <Wordmark />
            </Link>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              The self-hosted and cloud AI code reviewer that reads your code graph and learns your
              team.
            </p>
            <p className="font-mono text-[11px] text-muted-foreground">
              Zero ad trackers · Self-hosted fonts
            </p>
          </div>

          <div className="space-y-3">
            <h2 className="eyebrow">Product</h2>
            <ul className="space-y-2 text-sm text-muted-foreground">
              <li>
                <Link to="/" hash="features" className="transition-colors hover:text-foreground">
                  Code graph &amp; memory
                </Link>
              </li>
              <li>
                <Link
                  to="/"
                  hash="how-it-works"
                  className="transition-colors hover:text-foreground"
                >
                  How it works
                </Link>
              </li>
              <li>
                <Link to="/" hash="cli" className="transition-colors hover:text-foreground">
                  CLI &amp; Agent Skill
                </Link>
              </li>
              <li>
                <Link to="/" hash="security" className="transition-colors hover:text-foreground">
                  Security &amp; self-hosting
                </Link>
              </li>
              <li>
                <Link to="/" hash="pricing" className="transition-colors hover:text-foreground">
                  Pricing
                </Link>
              </li>
              <li>
                <Link
                  to="/self-hosted-ai-code-review"
                  className="transition-colors hover:text-foreground"
                >
                  Self-hosted AI code review
                </Link>
              </li>
              <li>
                <Link to="/compare/coderabbit" className="transition-colors hover:text-foreground">
                  {BRAND.displayName} vs CodeRabbit
                </Link>
              </li>
            </ul>
          </div>

          <div className="space-y-3">
            <h2 className="eyebrow">Resources</h2>
            <ul className="space-y-2 text-sm text-muted-foreground">
              <li>
                <a
                  href={githubUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
                >
                  GitHub repository
                  <ExternalLink className="size-3" aria-hidden />
                </a>
              </li>
              <li>
                <a href="/llms.txt" className="transition-colors hover:text-foreground">
                  Agent docs (llms.txt)
                </a>
              </li>
              <li>
                <a href="/skill.md" className="transition-colors hover:text-foreground">
                  Agent Skill (SKILL.md)
                </a>
              </li>
              <li>
                <Link to="/" hash="faq" className="transition-colors hover:text-foreground">
                  Frequently asked questions
                </Link>
              </li>
              <li>
                <Link to="/login" className="transition-colors hover:text-foreground">
                  Sign in
                </Link>
              </li>
              <li>
                <Link to="/app" className="transition-colors hover:text-foreground">
                  Open dashboard
                </Link>
              </li>
              <li>
                <a
                  href={contactMailto(`${BRAND.displayName} support`)}
                  className="transition-colors hover:text-foreground"
                >
                  Support
                </a>
              </li>
            </ul>
          </div>

          <div className="space-y-3">
            <h2 className="eyebrow">Legal &amp; Compliance</h2>
            <ul className="space-y-2 text-sm text-muted-foreground">
              <li>
                <Link to="/privacy" className="transition-colors hover:text-foreground">
                  Privacy Policy
                </Link>
              </li>
              <li>
                <Link to="/terms" className="transition-colors hover:text-foreground">
                  Terms of Service
                </Link>
              </li>
              <li>
                <Link to="/cookies" className="transition-colors hover:text-foreground">
                  Cookie Policy &amp; Settings
                </Link>
              </li>
              <li>
                <a
                  href="mailto:privacy@cucabot.com"
                  className="transition-colors hover:text-foreground"
                >
                  privacy@cucabot.com
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-10 flex flex-wrap items-center justify-between gap-4 border-t pt-6 text-xs text-muted-foreground">
          <p>© 2026 {BRAND.displayName}. All rights reserved.</p>
          <div className="flex flex-wrap items-center gap-4">
            <Link to="/privacy" className="hover:text-foreground">
              Privacy
            </Link>
            <Link to="/terms" className="hover:text-foreground">
              Terms
            </Link>
            <Link to="/cookies" className="hover:text-foreground">
              Cookies
            </Link>
          </div>
        </div>
      </div>
    </footer>
  );
}

/** Accessible, low-friction cookie & storage notice synced with the Cookie Policy page. */
export function CookieConsentBanner() {
  const { consent, hydrated, acceptAll, acceptEssentialOnly } = useCookieConsent();
  const pathname = useRouterState({ select: (state) => state.location.pathname });

  if (!hydrated || consent !== null || pathname === "/cookies") {
    return null;
  }

  return (
    <aside
      aria-label="Cookie and storage notice"
      className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-2xl rounded-xl border bg-popover p-4 shadow-xl shadow-black/20 sm:inset-x-auto sm:right-5 sm:bottom-5 sm:left-auto sm:w-[440px]"
    >
      <div className="flex items-start gap-3">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
          <Cookie className="size-4 text-link" aria-hidden />
        </div>
        <div className="min-w-0 flex-1 space-y-3">
          <div className="space-y-1">
            <p className="text-sm font-semibold text-foreground">Cookies &amp; local storage</p>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {BRAND.displayName} uses strictly necessary cookies for authentication, optional local
              storage for your theme, and, if you allow it, Google Analytics to see how people find
              us. No ad trackers.{" "}
              <Link to="/cookies" className="text-link underline underline-offset-4">
                Read Cookie Policy
              </Link>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              onClick={() => {
                const { persisted } = acceptAll();
                if (!persisted) {
                  toast.info("Applied for this session only (browser storage unavailable)");
                }
              }}
            >
              Accept all
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                const { persisted } = acceptEssentialOnly();
                if (!persisted) {
                  toast.info(
                    "Essential-only applied for this session only (browser storage unavailable)",
                  );
                }
              }}
            >
              Essential only
            </Button>
            <Button size="sm" variant="ghost" asChild>
              <Link to="/cookies">Manage</Link>
            </Button>
          </div>
        </div>
      </div>
    </aside>
  );
}

export function PublicLayout({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex min-h-svh flex-col bg-background text-foreground">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground"
      >
        Skip to content
      </a>
      <PublicHeader />
      <main id="main-content" className="flex-1">
        {children}
      </main>
      <PublicFooter />
      <CookieConsentBanner />
    </div>
  );
}

export interface LegalSectionItem {
  readonly id: string;
  readonly title: string;
}

export function LegalPageLayout({
  eyebrow,
  title,
  summary,
  effectiveDate,
  sections,
  children,
}: {
  readonly eyebrow: string;
  readonly title: string;
  readonly summary: string;
  readonly effectiveDate: string;
  readonly sections: ReadonlyArray<LegalSectionItem>;
  readonly children: ReactNode;
}) {
  return (
    <PublicLayout>
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:py-16">
        <div className="max-w-3xl space-y-4">
          <span className="eyebrow">{eyebrow}</span>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
          <p className="text-base leading-relaxed text-muted-foreground">{summary}</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 font-mono text-xs text-muted-foreground">
            <span>Effective: {effectiveDate}</span>
            <span aria-hidden>·</span>
            <span>Applies to {BRAND.url}</span>
          </div>
        </div>

        <div className="mt-10 grid gap-10 lg:grid-cols-[220px_minmax(0,1fr)]">
          <aside className="lg:sticky lg:top-24 lg:self-start">
            <nav aria-label="On this page" className="space-y-3 rounded-xl border bg-card p-4">
              <p className="eyebrow">On this page</p>
              <ul className="space-y-1.5 text-xs">
                {sections.map((section) => (
                  <li key={section.id}>
                    <a
                      href={`#${section.id}`}
                      className="block rounded-sm py-1 text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {section.title}
                    </a>
                  </li>
                ))}
              </ul>
              <div className="border-t pt-3">
                <p className="mb-1.5 eyebrow">Compliance docs</p>
                <ul className="space-y-1 text-xs">
                  <li>
                    <Link to="/privacy" className="text-link hover:underline">
                      Privacy Policy
                    </Link>
                  </li>
                  <li>
                    <Link to="/terms" className="text-link hover:underline">
                      Terms of Service
                    </Link>
                  </li>
                  <li>
                    <Link to="/cookies" className="text-link hover:underline">
                      Cookie Policy
                    </Link>
                  </li>
                </ul>
              </div>
            </nav>
          </aside>

          <article className="min-w-0 max-w-3xl space-y-10 text-sm leading-relaxed text-muted-foreground [&_section[id]]:scroll-mt-24 [&_h2]:scroll-mt-24 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_h2]:text-foreground [&_h3]:text-base [&_h3]:font-semibold [&_h3]:text-foreground [&_strong]:font-medium [&_strong]:text-foreground">
            {children}
          </article>
        </div>
      </div>
    </PublicLayout>
  );
}
