import { describe, expect, test } from "bun:test";
import { fingerprint, similarity, takeWithinBudget, truncate } from "../src/index.ts";

describe("text", () => {
  test("truncate keeps short strings untouched", () => {
    expect(truncate("abc", 10)).toBe("abc");
    expect(truncate("abcdefghijklmnop", 10, "…")).toBe("abcdefghi…");
  });

  test("takeWithinBudget keeps order and stops at budget", () => {
    expect(takeWithinBudget([3, 4, 5, 1], 8, (n) => n)).toEqual([3, 4, 1]);
  });

  test("similarity is 1 for identical text and 0 for disjoint text", () => {
    expect(similarity("missing null check", "missing null check")).toBe(1);
    expect(similarity("alpha beta", "gamma delta")).toBe(0);
  });

  test("fingerprint is stable and case insensitive", () => {
    expect(fingerprint("A.ts", "Bug")).toBe(fingerprint("a.ts ", "bug"));
  });
});
