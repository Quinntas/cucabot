import { BRAND } from "@cucabot/contract";
import { useEffect } from "react";
import { COOKIE_CONSENT_STORAGE_KEY, useCookieConsent } from "#lib/cookie-consent";

type Gtag = (...args: ReadonlyArray<unknown>) => void;

declare global {
  interface Window {
    dataLayer?: Array<unknown>;
    gtag?: Gtag;
  }
}

const siteHostname = (siteUrl: string): string => new URL(siteUrl).hostname.replace(/^www\./, "");

/**
 * Pure: whether the Google tag may run here. Only the hosted site loads it, so a self-hosted
 * install on its own domain never sends visitors to Google.
 */
export const googleTagAllowed = (
  hostname: string,
  tagId: string | undefined,
  siteUrl: string,
): tagId is string =>
  tagId !== undefined && tagId !== "" && hostname.replace(/^www\./, "") === siteHostname(siteUrl);

/**
 * Pure: the inline `<head>` script that installs the Google tag, as in Google's snippet. It runs
 * only on the hosted site. Consent Mode starts with analytics storage denied unless the visitor
 * already allowed analytics, so no Google Analytics cookie is set before consent; ad storage,
 * ad user data and ad personalization are always denied.
 */
export const googleTagScript = (
  tagId: string | undefined,
  siteUrl: string,
  consentKey: string = COOKIE_CONSENT_STORAGE_KEY,
): string | undefined => {
  if (tagId === undefined || tagId === "") {
    return undefined;
  }
  const site = JSON.stringify(siteHostname(siteUrl));
  const key = JSON.stringify(consentKey);
  const src = JSON.stringify(
    `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(tagId)}`,
  );
  return `(function(){try{if(location.hostname.replace(/^www\\./,"")!==${site})return;var w=window;w.dataLayer=w.dataLayer||[];w.gtag=function(){w.dataLayer.push(arguments)};var a=false;try{var c=JSON.parse(localStorage.getItem(${key})||"null");a=!!c&&c.analytics===true}catch(e){}w.gtag("consent","default",{analytics_storage:a?"granted":"denied",ad_storage:"denied",ad_user_data:"denied",ad_personalization:"denied"});w.gtag("js",new Date());var s=document.createElement("script");s.async=true;s.src=${src};document.head.appendChild(s)}catch(e){}})()`;
};

/** Sends the visitor's analytics choice to the Google tag whenever it changes. */
function useGoogleTagConsent() {
  const { consent, hydrated } = useCookieConsent();
  const analytics = consent?.analytics === true;
  useEffect(() => {
    if (!hydrated || !googleTagAllowed(window.location.hostname, BRAND.googleTagId, BRAND.url)) {
      return;
    }
    window.gtag?.("consent", "update", { analytics_storage: analytics ? "granted" : "denied" });
  }, [hydrated, analytics]);
}

/** Renders nothing; place once in the document so the tag follows the cookie notice. */
export function GoogleTag() {
  useGoogleTagConsent();
  return null;
}
