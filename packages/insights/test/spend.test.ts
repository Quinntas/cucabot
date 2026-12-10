import { describe, expect, test } from "bun:test";
import { monthStart, spendDecision, spendStatus } from "../src/index.ts";

describe("spend cap", () => {
  test("reports uncapped, ok, warning and over", () => {
    expect(spendStatus(12, undefined).state).toBe("uncapped");
    expect(spendStatus(10, { monthlyCapUsd: 100 }).state).toBe("ok");
    expect(spendStatus(80, { monthlyCapUsd: 100 }).state).toBe("warning");
    expect(spendStatus(50, { monthlyCapUsd: 100, warnPercent: 50 }).state).toBe("warning");
    expect(spendStatus(100, { monthlyCapUsd: 100 })).toMatchObject({
      state: "over",
      ratio: 1,
      overCap: "downgrade",
    });
  });

  test("over the cap, downgrade moves review work to the fast model", () => {
    const over = spendStatus(120, { monthlyCapUsd: 100 });
    expect(spendDecision(over, "review")).toEqual({ _tag: "Use", tier: "fast" });
    expect(spendDecision(over, "fast")).toEqual({ _tag: "Use", tier: "fast" });
    expect(spendDecision(spendStatus(10, { monthlyCapUsd: 100 }), "review")).toEqual({
      _tag: "Use",
      tier: "review",
    });
  });

  test("over the cap, pause stops LLM work with a message naming the cap", () => {
    const decision = spendDecision(
      spendStatus(100, { monthlyCapUsd: 100, overCap: "pause" }),
      "fast",
    );
    expect(decision._tag).toBe("Pause");
    expect(decision._tag === "Pause" ? decision.message : "").toContain("$100.00");
  });

  test("the month starts at 00:00 UTC on the first", () => {
    expect(monthStart(Date.parse("2026-12-31T23:59:59Z")).toISOString()).toBe(
      "2026-12-01T00:00:00.000Z",
    );
  });
});
