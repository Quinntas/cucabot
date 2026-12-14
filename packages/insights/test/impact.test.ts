import { describe, expect, test } from "bun:test";
import { impact, type ImpactFinding, resolutionRate, weekOf } from "../src/index.ts";

const finding = (overrides: Partial<ImpactFinding>): ImpactFinding => ({
  id: "1",
  repoId: 1,
  repo: "acme/shop",
  prNumber: 7,
  title: "Off by one",
  blocker: false,
  path: "src/app.ts",
  severity: "high",
  category: "bug",
  status: "open",
  createdAt: new Date("2026-12-07T10:00:00Z"),
  updatedAt: new Date("2026-12-08T10:00:00Z"),
  ...overrides,
});

describe("impact", () => {
  test("resolution rate counts settled findings only", () => {
    expect(
      resolutionRate([
        { status: "fixed" },
        { status: "resolved" },
        { status: "dismissed" },
        { status: "unaddressed" },
        { status: "open" },
      ]),
    ).toBe(0.5);
    expect(resolutionRate([{ status: "open" }])).toBeNull();
  });

  test("weeks start on Monday (UTC)", () => {
    expect(weekOf(new Date("2026-12-13T23:00:00Z"))).toBe("2026-12-07");
    expect(weekOf(new Date("2026-12-14T00:00:00Z"))).toBe("2026-12-14");
  });

  test("totals, buckets, weekly trend and rules", () => {
    const report = impact(
      30,
      [
        finding({ id: "1", status: "fixed", blocker: true }),
        finding({ id: "2", status: "unaddressed", severity: "medium" }),
        finding({ id: "3", status: "dismissed", category: "style", severity: "low" }),
        finding({ id: "4", status: "open" }),
      ],
      [
        {
          id: "r1",
          pattern: "Validate input",
          category: "bug",
          state: "active",
          appliedCount: 4,
          reinforcedCount: 3,
          weakenedCount: 1,
        },
        {
          id: "r2",
          pattern: "Never used",
          category: "bug",
          state: "active",
          appliedCount: 0,
          reinforcedCount: 0,
          weakenedCount: 0,
        },
      ],
    );
    expect(report.totals).toEqual({
      findings: 4,
      fixed: 1,
      dismissed: 1,
      unaddressed: 1,
      open: 1,
      blockersCaught: 1,
      blockersFixed: 1,
    });
    expect(report.resolutionRate).toBe(0.33);
    expect(report.bySeverity.map((bucket) => bucket.key)).toEqual(["high", "medium", "low"]);
    expect(report.weekly).toEqual([{ week: "2026-12-07", found: 4, fixed: 1 }]);
    expect(report.recentFixes.map((fix) => fix.id)).toEqual(["1"]);
    expect(report.topRules).toEqual([expect.objectContaining({ id: "r1", hitRate: 0.75 })]);
  });
});
