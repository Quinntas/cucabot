import * as React from "react";

const MOBILE_QUERY = "(max-width: 767px)";

const subscribe = (onChange: () => void) => {
  const media = window.matchMedia(MOBILE_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
};

const isMobileViewport = () => window.matchMedia(MOBILE_QUERY).matches;

/** True below the `md` breakpoint (768px). */
export function useIsMobile(): boolean {
  return React.useSyncExternalStore(subscribe, isMobileViewport, () => false);
}
