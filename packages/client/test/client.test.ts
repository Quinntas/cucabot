import { describe, expect, test } from "bun:test";
import {
  ApiError,
  createApi,
  type Fetcher,
  formatDuration,
  formatHours,
  formatTimestamp,
  isUnauthorized,
  queryKeys,
} from "../src/index.ts";

const respond =
  (status: number, body: unknown): Fetcher =>
  () =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));

const settle = <A>(promise: Promise<A>) =>
  promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

describe("createApi", () => {
  test("decodes responses with the contract", async () => {
    const installation = {
      id: 1,
      account: "acme",
      type: "Organization",
      suspended: false,
      role: "admin",
    } as const;
    const api = createApi("", respond(200, [installation]));
    expect(await api.installations()).toEqual([installation]);
  });

  test("surfaces server errors as ApiError with the message", async () => {
    const api = createApi("", respond(401, { error: "Sign in required" }));
    const result = await settle(api.me());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBeInstanceOf(ApiError);
      expect(isUnauthorized(result.error)).toBe(true);
      expect(result.error instanceof ApiError ? result.error.message : "").toBe("Sign in required");
    }
  });

  test("rejects responses that drift from the contract", async () => {
    const api = createApi("", respond(200, [{ id: "not-a-number" }]));
    expect((await settle(api.installations())).ok).toBe(false);
  });
});

describe("format", () => {
  test("durations", () => {
    expect(formatDuration(42)).toBe("42s");
    expect(formatDuration(180)).toBe("3m");
    expect(formatHours(2.4)).toBe("2.4h");
    expect(formatHours(null)).toBe("—");
  });

  test("timestamps are relative within a week", () => {
    const now = Date.UTC(2026, 11, 1, 12);
    expect(formatTimestamp(new Date(now - 3 * 3600_000).toISOString(), now)).toBe("3h ago");
    expect(formatTimestamp("2026-10-01T00:00:00Z", now)).toBe("Oct 1, 2026");
  });

  test("query keys nest under the installation", () => {
    expect(queryKeys.insights(7, 30).slice(0, 2)).toEqual([...queryKeys.installation(7)]);
  });
});
