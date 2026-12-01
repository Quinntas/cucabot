import * as React from "react";

export type Theme = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "cucabot-theme";
const THEME_EVENT = "cucabot-theme-change";

const isTheme = (value: unknown): value is Theme =>
  value === "light" || value === "dark" || value === "system";

const readTheme = (): Theme => {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isTheme(stored) ? stored : "system";
  } catch {
    return "system";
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
 * (avoids a flash of the wrong theme during SSR hydration).
 */
export const themeScript = `(function(){try{var t=localStorage.getItem("${STORAGE_KEY}");var d=t==="dark"||((t===null||t==="system")&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",d);document.documentElement.style.colorScheme=d?"dark":"light"}catch(e){}})()`;

export function useTheme() {
  const theme = React.useSyncExternalStore(subscribe, readTheme, (): Theme => "system");
  const system = React.useSyncExternalStore(subscribe, systemTheme, (): ResolvedTheme => "dark");
  const resolvedTheme = resolveTheme(theme, system);

  React.useEffect(() => paint(resolvedTheme), [resolvedTheme]);

  const setTheme = React.useCallback((next: Theme) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Storage can be unavailable (private mode); the class still applies.
    }
    apply(next);
    window.dispatchEvent(new Event(THEME_EVENT));
  }, []);

  return { theme, resolvedTheme, setTheme };
}
