import { describe, expect, test } from "bun:test";
import { isWithinDirectory, matchesGlob } from "../src/index.ts";

describe("glob", () => {
  test("patterns without slash match at any depth", () => {
    expect(matchesGlob("*.proto", "api/v1/user.proto")).toBe(true);
    expect(matchesGlob("*.proto", "user.proto")).toBe(true);
  });

  test("patterns with slash are anchored", () => {
    expect(matchesGlob("db/migrations/*.sql", "db/migrations/001.sql")).toBe(true);
    expect(matchesGlob("db/migrations/*.sql", "other/db/migrations/001.sql")).toBe(false);
    expect(matchesGlob("**/migrations/*.sql", "other/db/migrations/001.sql")).toBe(true);
  });

  test("directory containment", () => {
    expect(isWithinDirectory("", "a/b.ts")).toBe(true);
    expect(isWithinDirectory("a", "a/b.ts")).toBe(true);
    expect(isWithinDirectory("a", "ab/c.ts")).toBe(false);
  });
});
