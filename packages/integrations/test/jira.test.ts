import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { extractJiraKey, jiraSection } from "../src/index.ts";

const key = (title: string, branch = "main") => Option.getOrNull(extractJiraKey(title, branch));

describe("extractJiraKey", () => {
  test("accepted title forms", () => {
    expect(key("[ABC-123] Add login")).toEqual({
      key: "ABC-123",
      bracketed: true,
      source: "title",
    });
    expect(key("(abc-7) lowercase is fine in brackets")).toEqual({
      key: "ABC-7",
      bracketed: true,
      source: "title",
    });
    expect(key("ABC-123: Add login")).toEqual({
      key: "ABC-123",
      bracketed: false,
      source: "title",
    });
    expect(key("ABC-123 Add login")).toEqual({ key: "ABC-123", bracketed: false, source: "title" });
  });

  test("unbracketed keys must be uppercase and leading", () => {
    expect(key("abc-123 add login")).toBeNull();
    expect(key("Add login for ABC-123")).toBeNull();
  });

  test("title wins over branch, branch is the fallback", () => {
    expect(key("[ABC-1] x", "feature/XYZ-9-y")?.key).toBe("ABC-1");
    expect(key("Add login", "feature/xyz-9-login")).toEqual({
      key: "XYZ-9",
      bracketed: false,
      source: "branch",
    });
  });

  test("first key wins", () => {
    expect(key("[ABC-1] [DEF-2] two keys")?.key).toBe("ABC-1");
  });
});

describe("jiraSection", () => {
  test("only bracketed missing keys are flagged", () => {
    const missing = { _tag: "Missing", key: "ABC-1", reason: "404" } as const;
    expect(
      Option.isSome(jiraSection({ key: "ABC-1", bracketed: true, source: "title" }, missing)),
    ).toBe(true);
    expect(
      Option.isNone(jiraSection({ key: "ABC-1", bracketed: false, source: "title" }, missing)),
    ).toBe(true);
  });
});
