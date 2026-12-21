import { describe, expect, test } from "bun:test";
import { googleTagAllowed } from "../src/lib/google-tag.ts";

describe("googleTagAllowed", () => {
  test("only the hosted site loads the Google tag", () => {
    expect(googleTagAllowed("cucabot.com", "GTM-TEST", "https://cucabot.com")).toBe(true);
    expect(googleTagAllowed("www.cucabot.com", "GTM-TEST", "https://cucabot.com")).toBe(true);
    expect(googleTagAllowed("review.example.org", "GTM-TEST", "https://cucabot.com")).toBe(false);
    expect(googleTagAllowed("localhost", "GTM-TEST", "https://cucabot.com")).toBe(false);
  });

  test("no tag id, no tag", () => {
    expect(googleTagAllowed("cucabot.com", undefined, "https://cucabot.com")).toBe(false);
    expect(googleTagAllowed("cucabot.com", "", "https://cucabot.com")).toBe(false);
  });
});
