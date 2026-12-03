import { BRAND } from "@cucabot/contract";
import type { LandingPlan } from "#lib/landing-data";

const SITE_URL = BRAND.url.replace(/\/+$/, "");
const OG_IMAGE_URL = `${SITE_URL}/og-image.png`;
const LOGO_URL = `${SITE_URL}/logo.jpg`;

export interface SeoInput {
  readonly title: string;
  readonly description: string;
  readonly path: string;
  readonly ogType?: "website" | "article";
  readonly noIndex?: boolean;
  readonly jsonLd?: ReadonlyArray<Readonly<Record<string, unknown>>>;
}

const canonicalUrl = (path: string): string => {
  if (path === "/" || path === "") {
    return `${SITE_URL}/`;
  }
  return `${SITE_URL}${path.startsWith("/") ? path : `/${path}`}`;
};

const serializeJsonLd = (schema: Readonly<Record<string, unknown>>): string =>
  JSON.stringify(schema).replaceAll("<", "\\u003c");

export function buildSeoHead({
  title,
  description,
  path,
  ogType = "website",
  noIndex = false,
  jsonLd = [],
}: SeoInput) {
  const url = canonicalUrl(path);
  return {
    meta: [
      { title },
      { name: "description", content: description },
      { name: "robots", content: noIndex ? "noindex, nofollow" : "index, follow" },
      { property: "og:type", content: ogType },
      { property: "og:site_name", content: BRAND.displayName },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
      { property: "og:url", content: url },
      { property: "og:image", content: OG_IMAGE_URL },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      {
        property: "og:image:alt",
        content: `${BRAND.displayName} — AI code review that reads your code graph and learns your team`,
      },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: title },
      { name: "twitter:description", content: description },
      { name: "twitter:image", content: OG_IMAGE_URL },
    ],
    links: [{ rel: "canonical", href: url }],
    scripts: jsonLd.map((schema) => ({
      type: "application/ld+json",
      children: serializeJsonLd(schema),
    })),
  };
}

export function buildHomeJsonLd(
  faqs: ReadonlyArray<{ readonly question: string; readonly answer: string }>,
  plans: ReadonlyArray<LandingPlan>,
): ReadonlyArray<Readonly<Record<string, unknown>>> {
  const pricedPlans = plans.filter((plan) => !plan.contactSales && plan.monthlyPriceUsd !== null);
  const prices = pricedPlans.map((plan) => plan.monthlyPriceUsd ?? 0);
  const lowPrice = prices.length > 0 ? Math.min(...prices) : 0;
  const highPrice = prices.length > 0 ? Math.max(...prices) : 0;

  return [
    {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "Organization",
          "@id": `${SITE_URL}/#organization`,
          name: BRAND.displayName,
          url: `${SITE_URL}/`,
          logo: LOGO_URL,
          sameAs: [`https://github.com/${BRAND.githubRepo}`],
        },
        {
          "@type": "WebSite",
          "@id": `${SITE_URL}/#website`,
          url: `${SITE_URL}/`,
          name: BRAND.displayName,
          description: BRAND.tagline,
          publisher: { "@id": `${SITE_URL}/#organization` },
        },
        {
          "@type": "SoftwareApplication",
          "@id": `${SITE_URL}/#software`,
          name: BRAND.displayName,
          url: `${SITE_URL}/`,
          applicationCategory: "DeveloperApplication",
          applicationSubCategory: "AI Code Review & Static Analysis",
          operatingSystem: "Linux, macOS, Windows, Web",
          description:
            "AI code review for GitHub pull requests backed by a tree-sitter code graph, durable team review memory, CI & review fixer agents, and a thin Bun CLI. Self-host with Docker or run on cloud with BYOK, GitHub Models, or Google Vertex AI.",
          offers: {
            "@type": "AggregateOffer",
            priceCurrency: "USD",
            lowPrice: String(lowPrice),
            highPrice: String(highPrice),
            offerCount: String(pricedPlans.length),
            offers: pricedPlans.map((plan) => ({
              "@type": "Offer",
              name: plan.name,
              price: String(plan.monthlyPriceUsd ?? 0),
              priceCurrency: "USD",
              description: plan.tagline,
            })),
          },
          featureList: [
            "Tree-sitter code graph with tsconfig path-alias and monorepo resolution across 7 languages",
            "Multi-pass correctness, security, and design reviews with skeptic verification pass",
            "Findings at a Glance summary, review risk/effort badges, and auto-resolving fixed threads",
            "Durable review memory with org-wide norm promotion, negative-feedback learning, and guideline dry-run playground",
            "Diff-aware CI Fixer, multi-file Review Fixer, Release Notes, and SOC 2 compliance scan agents",
            "Deterministic secret scanner and GitHub Check Run annotations",
            "Shared-prefix prompt caching, token/cost-per-PR analytics, and AES-256-GCM BYOK encryption",
            "Native MCP server (cucabot mcp), thin Bun CLI, and Agent Skill for Claude Code, Cursor, Codex, Windsurf, Antigravity, and T3 Code",
          ],
        },
      ],
    },
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: faqs.map((item) => ({
        "@type": "Question",
        name: item.question,
        acceptedAnswer: {
          "@type": "Answer",
          text: item.answer,
        },
      })),
    },
  ];
}

export function buildLegalPageJsonLd({
  name,
  description,
  path,
  dateModified,
}: {
  readonly name: string;
  readonly description: string;
  readonly path: string;
  readonly dateModified: string;
}): ReadonlyArray<Readonly<Record<string, unknown>>> {
  const url = canonicalUrl(path);
  return [
    {
      "@context": "https://schema.org",
      "@type": "WebPage",
      name,
      description,
      url,
      dateModified,
      isPartOf: { "@id": `${SITE_URL}/#website` },
      publisher: { "@id": `${SITE_URL}/#organization` },
    },
  ];
}
