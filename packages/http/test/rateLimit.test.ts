import { describe, expect, test } from "bun:test";
import { clientAddress, makeRateLimiter } from "../src/rateLimit.ts";

describe("clientAddress", () => {
  test("uses the hop the nearest proxy appended, not what the client sent", () => {
    expect(clientAddress({ "x-forwarded-for": "6.6.6.6, 203.0.113.9" })).toBe("203.0.113.9");
    expect(clientAddress({ "x-forwarded-for": "203.0.113.9" })).toBe("203.0.113.9");
  });

  test("falls back to x-real-ip, then unknown", () => {
    expect(clientAddress({ "x-real-ip": " 198.51.100.4 " })).toBe("198.51.100.4");
    expect(clientAddress({})).toBe("unknown");
  });
});

describe("makeRateLimiter", () => {
  test("blocks a key at the limit until its window passes", () => {
    const limiter = makeRateLimiter({ limit: 2, windowMillis: 1000 });
    expect(limiter.blocked("a", 0)).toBe(false);
    limiter.hit("a", 0);
    limiter.hit("a", 10);
    expect(limiter.blocked("a", 20)).toBe(true);
    expect(limiter.blocked("b", 20)).toBe(false);
    expect(limiter.blocked("a", 1011)).toBe(false);
  });
});
