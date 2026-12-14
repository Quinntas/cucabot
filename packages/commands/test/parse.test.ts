import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { helpText, parseCommand } from "../src/index.ts";

const parse = (body: string) => Option.getOrNull(parseCommand(body, "cucabot"));

describe("parseCommand", () => {
  test("review variants", () => {
    expect(parse("@cucabot review")).toEqual({ _tag: "Review", full: false });
    expect(parse("@cucabot full review")).toEqual({ _tag: "Review", full: true });
    expect(parse("Cucabot can you review this")).toEqual({ _tag: "Review", full: false });
    expect(parse("@cucabot please review this PR")).toEqual({ _tag: "Review", full: false });
  });

  test("other commands", () => {
    expect(parse("@cucabot summary")?._tag).toBe("Summary");
    expect(parse("@cucabot release notes")?._tag).toBe("ReleaseNotes");
    expect(parse("@cucabot compliance")?._tag).toBe("Compliance");
    expect(parse("@cucabot help")?._tag).toBe("Help");
    expect(parse("@cucabot")?._tag).toBe("Help");
  });

  test("remember carries the rule", () => {
    expect(parse("@cucabot remember we never log request bodies")).toEqual({
      _tag: "Remember",
      rule: "we never log request bodies",
    });
    expect(parse("@cucabot remember that: money is integer cents")).toEqual({
      _tag: "Remember",
      rule: "money is integer cents",
    });
    expect(helpText("cucabot")).toContain("remember <rule>");
  });

  test("fix carries the instruction", () => {
    expect(parse("cucabot apply this fix")).toEqual({ _tag: "Fix", instruction: "" });
    expect(parse("@cucabot fix this but keep the old signature")).toEqual({
      _tag: "Fix",
      instruction: "but keep the old signature",
    });
  });

  test("free text becomes a question", () => {
    expect(parse("@cucabot why does this need a mutex?")).toEqual({
      _tag: "Ask",
      question: "why does this need a mutex?",
    });
  });

  test("ignores comments without a trigger", () => {
    expect(parse("looks good to me")).toBeNull();
    expect(parse("mycucabot review")).toBeNull();
    expect(parse("#cucabot review")).toBeNull();
  });

  test("helpText documents @ mentions", () => {
    const text = helpText("cucabot");
    expect(text).toContain("`@cucabot review`");
    expect(text).toContain("`@cucabot full review`");
    expect(text).not.toContain("#cucabot");
  });
});
