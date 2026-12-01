import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { isAccountProvider, oauthProviderFor, parseModelSpec } from "../src/index.ts";

describe("providers", () => {
  test("parseModelSpec splits provider and model", () => {
    const spec = parseModelSpec("github-models:openai/gpt-4.1");
    expect(Option.getOrNull(spec.provider)).toBe("github-models");
    expect(spec.model).toBe("openai/gpt-4.1");
  });

  test("parseModelSpec keeps unknown prefixes as part of the model", () => {
    const spec = parseModelSpec("my-model:latest");
    expect(Option.isNone(spec.provider)).toBe(true);
    expect(spec.model).toBe("my-model:latest");
  });

  test("account providers map to oauth providers", () => {
    expect(isAccountProvider("vertex")).toBe(true);
    expect(isAccountProvider("openai")).toBe(false);
    expect(oauthProviderFor("github-models")).toBe("github");
  });
});
