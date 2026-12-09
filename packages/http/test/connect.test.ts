import { describe, expect, test } from "bun:test";
import { connectErrorPage, modelsReturnUrl } from "../src/index.ts";

describe("connect callback", () => {
  test("returns to the Models page in the scope the flow started in", () => {
    expect(modelsReturnUrl("https://app.example.com", 42, 7, { connected: "openrouter" })).toBe(
      "https://app.example.com/42/models?repo=7&connected=openrouter",
    );
    const url = new URL(
      modelsReturnUrl("https://app.example.com", 42, null, { connect_error: "Denied & gone" }),
    );
    expect(url.pathname).toBe("/42/models");
    expect(url.searchParams.has("repo")).toBe(false);
    expect(url.searchParams.get("connect_error")).toBe("Denied & gone");
  });

  test("error page escapes the message", () => {
    const page = connectErrorPage('<script>alert("x")</script>', "https://app.example.com/app");
    expect(page).not.toContain("<script>");
    expect(page).toContain("&lt;script&gt;");
    expect(page).toContain('href="https://app.example.com/app"');
  });
});
