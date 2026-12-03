import * as React from "react";

export type Theme = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "cucabot-theme";
const CONSENT_STORAGE_KEY = "cucabot-cookie-consent";
const THEME_EVENT = "cucabot-theme-change";

let sessionTheme: Theme | null = null;
let sessionPersistenceOverride: boolean | null = null;

/**
 * Sets an in-memory fallback override when persisting cookie consent to localStorage fails.
 * Pass `null` after a successful storage write so open tabs always read the latest stored choice.
 */
export const setThemePersistenceAllowed = (allowed: boolean | null): void => {
  sessionPersistenceOverride = allowed;
  if (!isPersistenceAllowed()) {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors in restricted contexts.
    }
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(THEME_EVENT));
  }
};

const isTheme = (value: unknown): value is Theme =>
  value === "light" || value === "dark" || value === "system";

/** Returns false only when the user explicitly declined functional preferences. */
export const canPersistThemePreference = (rawConsent: string | null): boolean => {
  if (rawConsent === null) {
    return true;
  }
  try {
    const parsed: unknown = JSON.parse(rawConsent);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "preferences" in parsed &&
      parsed.preferences === false
    ) {
      return false;
    }
    return true;
  } catch {
    return true;
  }
};

const isPersistenceAllowed = (): boolean => {
  if (sessionPersistenceOverride !== null) {
    return sessionPersistenceOverride;
  }
  try {
    return canPersistThemePreference(window.localStorage.getItem(CONSENT_STORAGE_KEY));
  } catch {
    return false;
  }
};

const readTheme = (): Theme => {
  if (!isPersistenceAllowed()) {
    return sessionTheme ?? "system";
  }
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isTheme(stored) ? stored : (sessionTheme ?? "system");
  } catch {
    return sessionTheme ?? "system";
  }
};

const systemTheme = (): ResolvedTheme =>
  window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";

/** Pure: the theme actually painted for a preference. */
export const resolveTheme = (theme: Theme, system: ResolvedTheme): ResolvedTheme =>
  theme === "system" ? system : theme;

const paint = (resolved: ResolvedTheme) => {
  document.documentElement.classList.toggle("dark", resolved === "dark");
  document.documentElement.style.colorScheme = resolved;
};

const apply = (theme: Theme) => paint(resolveTheme(theme, systemTheme()));

const subscribe = (onChange: () => void) => {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", onChange);
  window.addEventListener(THEME_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    media.removeEventListener("change", onChange);
    window.removeEventListener(THEME_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
};

/**
 * Inline script for `<head>` that applies the stored theme before first paint
 * (avoids a flash of the wrong theme during SSR hydration) unless functional
 * storage was declined.
 */
export const themeScript = `(function(){try{var c=localStorage.getItem("${CONSENT_STORAGE_KEY}");var ok=true;if(c){try{ok=JSON.parse(c).preferences!==false}catch(e){}}var t=ok?localStorage.getItem("${STORAGE_KEY}"):null;var d=t==="dark"||((t===null||t==="system")&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",d);document.documentElement.style.colorScheme=d?"dark":"light"}catch(e){}})()`;

export function useTheme() {
  const theme = React.useSyncExternalStore(subscribe, readTheme, (): Theme => "system");
  const system = React.useSyncExternalStore(subscribe, systemTheme, (): ResolvedTheme => "dark");
  const resolvedTheme = resolveTheme(theme, system);

  React.useEffect(() => paint(resolvedTheme), [resolvedTheme]);

  const setTheme = React.useCallback((next: Theme) => {
    sessionTheme = next;
    if (isPersistenceAllowed()) {
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // Storage can be unavailable (private mode); the class still applies.
      }
    }
    apply(next);
    window.dispatchEvent(new Event(THEME_EVENT));
  }, []);

  return { theme, resolvedTheme, setTheme };
}
