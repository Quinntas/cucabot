import { describe, expect, test } from "bun:test";
import { setupSteps } from "../src/lib/setup";

describe("setupSteps", () => {
  test("starts with only the App installed", () => {
    const steps = setupSteps({
      credentials: 0,
      repositories: [{ enabled: false }],
      reviewed: false,
    });
    expect(steps.map((step) => step.done)).toEqual([true, false, false, false]);
  });

  test("marks each step from the installation's state", () => {
    const steps = setupSteps({
      credentials: 1,
      repositories: [{ enabled: false }, { enabled: true }],
      reviewed: true,
    });
    expect(steps.every((step) => step.done)).toBe(true);
  });
});
