import { describe, expect, test } from "bun:test";
import { dollarsToCents } from "../src/lib/money.ts";

describe("dollarsToCents", () => {
  test("reads whole and decimal dollar amounts", () => {
    expect(dollarsToCents("6000")).toBe(600_000);
    expect(dollarsToCents("$1,250.50")).toBe(125_050);
    expect(dollarsToCents(" 49.9 ")).toBe(4990);
  });

  test("rejects anything that isn't a price", () => {
    expect(dollarsToCents("")).toBeNull();
    expect(dollarsToCents("-5")).toBeNull();
    expect(dollarsToCents("1.234")).toBeNull();
    expect(dollarsToCents("ten")).toBeNull();
  });
});
