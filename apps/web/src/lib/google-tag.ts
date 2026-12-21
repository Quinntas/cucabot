import { BRAND } from "@cucabot/contract";
import { useEffect } from "react";
import { useCookieConsent } from "#lib/cookie-consent";

type Gtag = (...args: ReadonlyArray<unknown>) => void;

declare global {
  interface Window {
    dataLayer?: Array<unknown>;
    gtag?: Gtag;
  }
}

/**
 * Pure: whether the Google tag may run here. Only the hosted site loads it, so a self-hosted
 * install on its own domain never sends visitors to Google.
 */
export const googleTagAllowed = (
  hostname: string,
  tagId: string | undefined,
  siteUrl: string,
): tagId is string => {
  if (tagId === undefined || tagId === "") {
    return false;
  }
  const site = new URL(siteUrl).hostname.replace(/^www\./, "");
  return hostname.replace(/^www\./, "") === site;
};

let loaded = false;

// gtag.js only reads entries pushed as an `arguments` object, as in Google's snippet.
// oxlint-disable-next-line prefer-rest-params
function gtag(..._args: ReadonlyArray<unknown>): void {
  window.dataLayer = window.dataLayer ?? [];
  // oxlint-disable-next-line prefer-rest-params
  window.dataLayer.push(arguments);
}

/** Loads the Google tag once analytics is allowed; ad storage stays denied. */
const loadGoogleTag = (tagId: string) => {
  if (loaded) {
    return;
  }
  loaded = true;
  window.gtag = gtag;
  gtag("consent", "default", {
    analytics_storage: "granted",
    ad_storage: "denied",
    ad_user_data: "denied",
    ad_personalization: "denied",
  });
  gtag("js", new Date());
  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(tagId)}`;
  document.head.append(script);
};

/** Mount once at the root: follows the visitor's analytics choice in the cookie notice. */
function useGoogleTag() {
  const { consent, hydrated } = useCookieConsent();
  const analytics = consent?.analytics === true;
  useEffect(() => {
    if (!hydrated || !googleTagAllowed(window.location.hostname, BRAND.googleTagId, BRAND.url)) {
      return;
    }
    if (!loaded) {
      if (analytics) {
        loadGoogleTag(BRAND.googleTagId);
      }
      return;
    }
    window.gtag?.("consent", "update", { analytics_storage: analytics ? "granted" : "denied" });
  }, [hydrated, analytics]);
}

/** Renders nothing; place once in the document so the tag follows consent on every page. */
export function GoogleTag() {
  useGoogleTag();
  return null;
}
