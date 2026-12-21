import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { canPersistThemePreference } from "@cucabot/ui/hooks/use-theme";
import { LANDING_FAQS, LANDING_PLANS, LEGAL_EFFECTIVE_ISO } from "../src/lib/landing-data";
import { buildHomeJsonLd, buildLegalPageJsonLd, buildSeoHead } from "../src/lib/seo";

describe("SEO metadata and structured data", () => {
  test("builds canonical, OpenGraph, Twitter, and JSON-LD head tags for public routes", () => {
    const head = buildSeoHead({
      title: "cucabot — AI code review",
      description: "Tree-sitter code graph reviews.",
      path: "/",
      jsonLd: buildHomeJsonLd(LANDING_FAQS, LANDING_PLANS),
    });

    expect(head.links).toEqual([{ rel: "canonical", href: "https://cucabot.com/" }]);
    expect(head.meta).toContainEqual({ name: "robots", content: "index, follow" });
    expect(head.meta).toContainEqual({
      property: "og:image",
      content: "https://cucabot.com/og-image.png",
    });
    expect(head.meta).toContainEqual({ name: "twitter:card", content: "summary_large_image" });
    expect(head.scripts).toHaveLength(2);
    expect(head.scripts[0]?.children).not.toContain("<");

    const faqSchema: unknown = JSON.parse(head.scripts[1]?.children ?? "{}");
    expect(typeof faqSchema === "object" && faqSchema !== null).toBe(true);
    if (typeof faqSchema === "object" && faqSchema !== null && "@type" in faqSchema) {
      expect(faqSchema["@type"]).toBe("FAQPage");
    }
    if (
      typeof faqSchema === "object" &&
      faqSchema !== null &&
      "mainEntity" in faqSchema &&
      Array.isArray(faqSchema.mainEntity)
    ) {
      expect(faqSchema.mainEntity.length).toBe(LANDING_FAQS.length);
    } else {
      throw new Error("Expected FAQPage mainEntity array");
    }
  });

  test("marks noIndex routes with noindex, nofollow", () => {
    const head = buildSeoHead({
      title: "Sign in · cucabot",
      description: "Sign in",
      path: "/login",
      noIndex: true,
    });

    expect(head.meta).toContainEqual({ name: "robots", content: "noindex, nofollow" });
    expect(head.links).toEqual([{ rel: "canonical", href: "https://cucabot.com/login" }]);
  });

  test("builds WebPage JSON-LD for legal pages", () => {
    const schemas = buildLegalPageJsonLd({
      name: "Privacy Policy · cucabot",
      description: "Privacy details",
      path: "/privacy",
      dateModified: LEGAL_EFFECTIVE_ISO,
    });

    expect(schemas).toHaveLength(1);
    expect(schemas[0]?.["@type"]).toBe("WebPage");
    expect(schemas[0]?.["url"]).toBe("https://cucabot.com/privacy");

    const escaped = buildSeoHead({
      title: "Escaped",
      description: "Escaped",
      path: "/privacy",
      jsonLd: [{ "@type": "WebPage", name: "</script><img src=x>" }],
    });
    expect(escaped.scripts[0]?.children).not.toContain("<");
    expect(escaped.scripts[0]?.children).toContain("\\u003c/script>");
  });

  test("robots.txt and sitemap.xml include public compliance pages and allow /app noindex discovery", () => {
    const publicDir = resolve(import.meta.dir, "..", "public");
    const robots = readFileSync(resolve(publicDir, "robots.txt"), "utf8");
    const sitemap = readFileSync(resolve(publicDir, "sitemap.xml"), "utf8");

    expect(robots).toContain("Disallow: /api/");
    expect(robots).not.toContain("Disallow: /app");
    expect(robots).toContain("Sitemap: https://cucabot.com/sitemap.xml");

    for (const path of [
      "/",
      "/self-hosted-ai-code-review",
      "/compare/coderabbit",
      "/privacy",
      "/terms",
      "/cookies",
    ]) {
      expect(sitemap).toContain(`<loc>https://cucabot.com${path}</loc>`);
    }
  });

  test("blocks theme persistence in localStorage when essential-only consent is saved", () => {
    expect(canPersistThemePreference(null)).toBe(true);
    expect(
      canPersistThemePreference(
        JSON.stringify({ essential: true, preferences: true, updatedAt: "2026-12-03T00:00:00Z" }),
      ),
    ).toBe(true);
    expect(
      canPersistThemePreference(
        JSON.stringify({ essential: true, preferences: false, updatedAt: "2026-12-03T00:00:00Z" }),
      ),
    ).toBe(false);
  });
});
