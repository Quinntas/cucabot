import { setThemePersistenceAllowed } from "@cucabot/ui/hooks/use-theme";
import { useCallback, useSyncExternalStore } from "react";

export interface CookieConsent {
  readonly essential: true;
  readonly preferences: boolean;
  readonly updatedAt: string;
}

export interface PersistConsentResult {
  readonly consent: CookieConsent;
  readonly persisted: boolean;
}

export const COOKIE_CONSENT_STORAGE_KEY = "cucabot-cookie-consent";
const CONSENT_EVENT = "cucabot-cookie-consent-change";

let cachedRaw: string | null | undefined;
let cachedParsed: CookieConsent | null = null;
let memoryConsent: CookieConsent | null = null;
let hasUnsavedMemoryConsent = false;

const parseConsent = (raw: string | null): CookieConsent | null => {
  if (raw === null) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "essential" in parsed &&
      parsed.essential === true &&
      "preferences" in parsed &&
      typeof parsed.preferences === "boolean" &&
      "updatedAt" in parsed &&
      typeof parsed.updatedAt === "string"
    ) {
      return {
        essential: true,
        preferences: parsed.preferences,
        updatedAt: parsed.updatedAt,
      };
    }
    return null;
  } catch {
    return null;
  }
};

const readConsent = (): CookieConsent | null => {
  if (hasUnsavedMemoryConsent && memoryConsent !== null) {
    return memoryConsent;
  }
  try {
    const raw = window.localStorage.getItem(COOKIE_CONSENT_STORAGE_KEY);
    if (raw !== null) {
      if (raw === cachedRaw) {
        return cachedParsed;
      }
      cachedRaw = raw;
      cachedParsed = parseConsent(raw);
      return cachedParsed ?? memoryConsent;
    }
    return memoryConsent;
  } catch {
    return memoryConsent;
  }
};

const isNewerConsent = (candidate: CookieConsent | null, baseline: CookieConsent): boolean => {
  if (candidate === null) {
    return false;
  }
  const candidateTime = Date.parse(candidate.updatedAt);
  const baselineTime = Date.parse(baseline.updatedAt);
  return (
    Number.isFinite(candidateTime) && Number.isFinite(baselineTime) && candidateTime > baselineTime
  );
};

const subscribe = (onChange: () => void) => {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === COOKIE_CONSENT_STORAGE_KEY) {
      if (hasUnsavedMemoryConsent && memoryConsent !== null) {
        const stored = parseConsent(event.newValue);
        if (isNewerConsent(stored, memoryConsent)) {
          hasUnsavedMemoryConsent = false;
          setThemePersistenceAllowed(null);
        }
      } else {
        setThemePersistenceAllowed(null);
      }
    }
    onChange();
  };
  window.addEventListener(CONSENT_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CONSENT_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
  };
};

const persistConsent = (preferences: boolean): PersistConsentResult => {
  const next: CookieConsent = {
    essential: true,
    preferences,
    updatedAt: new Date().toISOString(),
  };
  const serialized = JSON.stringify(next);
  memoryConsent = next;
  let persisted = false;
  try {
    window.localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY, serialized);
    cachedRaw = serialized;
    cachedParsed = next;
    hasUnsavedMemoryConsent = false;
    persisted = true;
  } catch {
    hasUnsavedMemoryConsent = true;
    persisted = false;
  }
  if (!preferences) {
    try {
      window.localStorage.removeItem("cucabot-theme");
    } catch {
      // Ignore storage errors in restricted contexts.
    }
  }
  setThemePersistenceAllowed(persisted ? null : preferences);
  window.dispatchEvent(new Event(CONSENT_EVENT));
  return { consent: next, persisted };
};

export function useCookieConsent() {
  const consent = useSyncExternalStore(subscribe, readConsent, () => null);
  const hydrated = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );

  const acceptAll = useCallback(() => persistConsent(true), []);
  const acceptEssentialOnly = useCallback(() => persistConsent(false), []);
  const savePreferences = useCallback((preferences: boolean) => persistConsent(preferences), []);

  return {
    consent,
    hydrated,
    acceptAll,
    acceptEssentialOnly,
    savePreferences,
  };
}
