import { describe, expect, test } from "bun:test";
import { OverviewView, RunView } from "@cucabot/contract";
import { overview } from "@cucabot/insights";
import { Schema } from "effect";
import { allowWithinWindow, statusFor } from "../src/index.ts";

/** Simulates the wire: what the server serializes is what the dashboard decodes. */
const overTheWire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe("API contract", () => {
  test("insights overview decodes as OverviewView", () => {
    const data = overview(
      30,
      [
        {
          number: 1,
          repoId: 1,
          author: "ada",
          state: "merged",
          openedAt: new Date("2026-11-01T00:00:00Z"),
          firstReviewAt: new Date("2026-11-01T02:00:00Z"),
          mergedAt: new Date("2026-11-01T10:00:00Z"),
        },
      ],
      [{ severity: "high", category: "bug", status: "fixed" }],
      [{ kind: "review", status: "succeeded", model: "m", durationMillis: 1200 }],
    );
    expect(Schema.decodeUnknownOption(OverviewView)(overTheWire(data))._tag).toBe("Some");
  });

  test("agent runs decode with dates as ISO strings", () => {
    const run = {
      id: "r1",
      kind: "review",
      status: "failed",
      repoId: 1,
      prNumber: 2,
      model: null,
      summary: "boom",
      durationMillis: 10,
      createdAt: new Date("2026-12-01T00:00:00Z"),
    };
    expect(Schema.decodeUnknownOption(RunView)(overTheWire(run))._tag).toBe("Some");
  });
});

describe("http helpers", () => {
  test("statusFor maps tagged errors", () => {
    expect(statusFor({ _tag: "ForbiddenError" })).toBe(403);
    expect(statusFor({ _tag: "UnauthorizedError" })).toBe(401);
    expect(statusFor(new Error("x"))).toBe(500);
  });

  test("re-map limiter allows 3 calls per window", () => {
    const first = allowWithinWindow([], 0, 600_000, 3);
    const second = allowWithinWindow(first.history, 1, 600_000, 3);
    const third = allowWithinWindow(second.history, 2, 600_000, 3);
    expect(allowWithinWindow(third.history, 3, 600_000, 3).allowed).toBe(false);
    expect(allowWithinWindow(third.history, 700_000, 600_000, 3).allowed).toBe(true);
  });
});
