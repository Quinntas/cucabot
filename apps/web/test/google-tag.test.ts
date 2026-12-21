import { describe, expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { googleTagAllowed, googleTagScript } from "../src/lib/google-tag.ts";

const SITE = "https://cucabot.com";
const KEY = "consent-key";

interface FakePage {
  readonly dataLayer: Array<ArrayLike<unknown>>;
  readonly scripts: Array<{ async: boolean; src: string }>;
}

/** Runs the inline head script against a fake page and returns what it did. */
const runScript = (hostname: string, storedConsent: string | null): FakePage => {
  const script = googleTagScript("GTM-TEST", SITE, KEY);
  if (script === undefined) {
    throw new Error("expected a script");
  }
  const scripts: Array<{ async: boolean; src: string }> = [];
  const win: { dataLayer?: Array<ArrayLike<unknown>> } = {};
  const fakeDocument = {
    createElement: () => ({ async: false, src: "" }),
    head: { appendChild: (el: { async: boolean; src: string }) => scripts.push(el) },
  };
  const fakeStorage = { getItem: (key: string) => (key === KEY ? storedConsent : null) };
  runInNewContext(script, {
    location: { hostname },
    localStorage: fakeStorage,
    document: fakeDocument,
    window: win,
  });
  return { dataLayer: win.dataLayer ?? [], scripts };
};

const consentDefault = (page: FakePage): unknown =>
  Array.from(page.dataLayer.find((entry) => entry[0] === "consent") ?? [])[2];

describe("googleTagAllowed", () => {
  test("only the hosted site loads the Google tag", () => {
    expect(googleTagAllowed("cucabot.com", "GTM-TEST", SITE)).toBe(true);
    expect(googleTagAllowed("www.cucabot.com", "GTM-TEST", SITE)).toBe(true);
    expect(googleTagAllowed("review.example.org", "GTM-TEST", SITE)).toBe(false);
    expect(googleTagAllowed("localhost", "GTM-TEST", SITE)).toBe(false);
  });

  test("no tag id, no tag", () => {
    expect(googleTagAllowed("cucabot.com", undefined, SITE)).toBe(false);
    expect(googleTagAllowed("cucabot.com", "", SITE)).toBe(false);
  });
});

describe("googleTagScript", () => {
  test("no tag id, no script", () => {
    expect(googleTagScript(undefined, SITE)).toBeUndefined();
    expect(googleTagScript("", SITE)).toBeUndefined();
  });

  test("loads the tag on the hosted site with analytics denied until consent", () => {
    const page = runScript("www.cucabot.com", null);
    expect(page.scripts).toEqual([
      { async: true, src: "https://www.googletagmanager.com/gtm.js?id=GTM-TEST" },
    ]);
    expect(consentDefault(page)).toEqual({
      analytics_storage: "denied",
      ad_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied",
    });
    expect(page.dataLayer.some((entry) => entry[0] === "js")).toBe(true);
  });

  test("grants analytics storage only when the visitor allowed analytics", () => {
    const allowed = runScript("cucabot.com", JSON.stringify({ analytics: true }));
    expect(consentDefault(allowed)).toMatchObject({
      analytics_storage: "granted",
      ad_storage: "denied",
    });
    const refused = runScript("cucabot.com", JSON.stringify({ analytics: false }));
    expect(consentDefault(refused)).toMatchObject({ analytics_storage: "denied" });
    const broken = runScript("cucabot.com", "{not json");
    expect(consentDefault(broken)).toMatchObject({ analytics_storage: "denied" });
  });

  test("does nothing on a self-hosted domain", () => {
    const page = runScript("review.example.org", JSON.stringify({ analytics: true }));
    expect(page.scripts).toEqual([]);
    expect(page.dataLayer).toEqual([]);
  });
});
