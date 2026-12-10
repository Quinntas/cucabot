import { Schema } from "effect";

export class RateLimitedError extends Schema.TaggedError<RateLimitedError>()("RateLimitedError", {
  message: Schema.String,
}) {}

export interface RateLimiter {
  /** Records a hit for `key`; false when the key is already at its limit (nothing recorded). */
  hit(key: string, now: number): boolean;
  /** True when `key` is at its limit, without recording anything. */
  blocked(key: string, now: number): boolean;
}

/**
 * In-memory sliding-window limiter, per process. Good enough to blunt floods and
 * runaway scripts on a self-hosted server; it is not shared across replicas.
 * The oldest keys are dropped once `maxKeys` is exceeded so memory stays bounded.
 */
export const makeRateLimiter = (options: {
  readonly windowMillis: number;
  readonly limit: number;
  readonly maxKeys?: number;
}): RateLimiter => {
  const maxKeys = options.maxKeys ?? 10_000;
  const history = new Map<string, ReadonlyArray<number>>();
  const recent = (key: string, now: number) =>
    (history.get(key) ?? []).filter((timestamp) => now - timestamp < options.windowMillis);
  return {
    hit: (key, now) => {
      const kept = recent(key, now);
      if (kept.length >= options.limit) {
        history.set(key, kept);
        return false;
      }
      history.delete(key);
      history.set(key, [...kept, now]);
      if (history.size > maxKeys) {
        const oldest = history.keys().next().value;
        if (oldest !== undefined) {
          history.delete(oldest);
        }
      }
      return true;
    },
    blocked: (key, now) => recent(key, now).length >= options.limit,
  };
};

/**
 * Pure: the client address, or `"unknown"`. Uses the last `x-forwarded-for` hop,
 * the one the nearest proxy appended: earlier hops come from the client and can
 * be rotated to get around the limiter.
 */
export const clientAddress = (headers: Readonly<Record<string, string | undefined>>): string =>
  headers["x-forwarded-for"]?.split(",").at(-1)?.trim() ||
  headers["x-real-ip"]?.trim() ||
  "unknown";
