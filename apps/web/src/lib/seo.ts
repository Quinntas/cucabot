import { BRAND } from "@cucabot/contract";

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
      children: JSON.stringify(schema),
    })),
  };
}

export function buildHomeJsonLd(
  faqs: ReadonlyArray<{ readonly question: string; readonly answer: string }>,
): ReadonlyArray<Readonly<Record<string, unknown>>> {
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
            lowPrice: "0",
            highPrice: "99",
            offerCount: "4",
            offers: [
              {
                "@type": "Offer",
                name: "Free",
                price: "0",
                priceCurrency: "USD",
                description:
                  "Core AI code reviews, code graph, repo memory, and local CLI for small projects.",
              },
              {
                "@type": "Offer",
                name: "Plus",
                price: "29",
                priceCurrency: "USD",
                description:
                  "Interactive PR agents, headless CI tokens, Slack digests, and higher quotas per billing period.",
              },
              {
                "@type": "Offer",
                name: "Pro",
                price: "99",
                priceCurrency: "USD",
                description:
                  "Full automation suite with CI fixer, SOC 2 compliance scans, shared rules, and Jira, ClickUp, and Notion integrations.",
              },
            ],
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
