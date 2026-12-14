import { describe, expect, test } from "bun:test";
import {
  confidenceAfter,
  confidenceFor,
  findMatch,
  isUsable,
  memoryHitRate,
  type Memory,
  nextState,
  proposeNorms,
  rankMemories,
  reinforcedMemories,
} from "../src/index.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 1);

const memory = (overrides: Partial<Memory>): Memory => ({
  id: "m1",
  repoId: 1,
  category: "bug",
  pattern: "Always check the result of findUser for null before dereferencing",
  rationale: "null user crashed checkout",
  pathGlob: null,
  confidence: 0.75,
  observations: 2,
  state: "active",
  pinned: false,
  edited: false,
  disabled: false,
  lastSeenAt: new Date(NOW),
  ...overrides,
});

describe("memory lifecycle", () => {
  test("confidence grows with observations", () => {
    expect(confidenceFor(1)).toBe(0.5);
    expect(confidenceFor(3)).toBe(0.875);
  });

  test("transitions by idleness, confidence and protection", () => {
    expect(nextState(memory({}), NOW)).toBe("active");
    expect(nextState(memory({ lastSeenAt: new Date(NOW - 90 * DAY) }), NOW)).toBe("aging");
    expect(nextState(memory({ lastSeenAt: new Date(NOW - 200 * DAY) }), NOW)).toBe("archived");
    expect(nextState(memory({ confidence: 0.1 }), NOW)).toBe("low_confidence");
    expect(nextState(memory({ pinned: true, lastSeenAt: new Date(0) }), NOW)).toBe("protected");
  });

  test("findMatch detects the same rule phrased similarly", () => {
    const existing = [memory({})];
    expect(
      findMatch(
        { category: "bug", pattern: "check findUser result for null before dereferencing" },
        existing,
      ),
    ).toBeDefined();
    expect(
      findMatch({ category: "security", pattern: "check findUser result for null" }, existing),
    ).toBeUndefined();
  });

  test("rankMemories respects path scope and usability", () => {
    const ranked = rankMemories(
      [
        memory({ id: "scoped", pathGlob: "billing/**" }),
        memory({ id: "disabled", disabled: true }),
        memory({ id: "match" }),
      ],
      ["checkout/user.ts"],
      "const user = findUser(id); user.name",
      5,
    );
    expect(ranked.map((entry) => entry.id)).toEqual(["match"]);
  });

  test("proposeNorms promotes patterns seen in two repositories", () => {
    const norms = proposeNorms(
      [
        memory({ id: "a", repoId: 1 }),
        memory({ id: "b", repoId: 2 }),
        memory({ id: "c", repoId: 3, category: "security" }),
      ],
      [],
    );
    expect(norms).toHaveLength(1);
    expect(norms[0]!.repoIds).toEqual([1, 2]);
    expect(
      proposeNorms([memory({ repoId: 1 }), memory({ repoId: 2 })], [memory({ repoId: null })]),
    ).toHaveLength(0);
  });
});

describe("positive signals", () => {
  const fixed = {
    path: "src/checkout/cart.ts",
    category: "bug",
    title: "findUser result dereferenced without a null check",
    body: "Check the result of findUser for null before reading user.id.",
  };

  test("a fixed finding backs up the repo memory it repeats", () => {
    expect(reinforcedMemories([fixed], [memory({})]).map((item) => item.id)).toEqual(["m1"]);
  });

  test("category, path scope and unrelated wording all block reinforcement", () => {
    expect(reinforcedMemories([{ ...fixed, category: "security" }], [memory({})])).toEqual([]);
    expect(reinforcedMemories([fixed], [memory({ pathGlob: "src/billing/**" })])).toEqual([]);
    expect(
      reinforcedMemories(
        [{ ...fixed, title: "Unbounded loop over orders", body: "Paginate the query." }],
        [memory({})],
      ),
    ).toEqual([]);
  });

  test("suppression rules and low-confidence memories are never reinforced", () => {
    expect(
      reinforcedMemories(
        [fixed],
        [
          memory({
            id: "quiet",
            pattern: "Do not flag missing null checks on the findUser result in checkout",
          }),
          memory({
            id: "intent",
            pattern: "It is intentional that findUser results skip null checks",
          }),
          memory({ id: "weak", state: "low_confidence", confidence: 0.2 }),
        ],
      ),
    ).toEqual([]);
  });

  test("common words alone don't count as a match", () => {
    expect(
      reinforcedMemories(
        [{ ...fixed, title: "This should not be done before that", body: "Make sure of it." }],
        [memory({ pattern: "This should always be done before that, make sure" })],
      ),
    ).toEqual([]);
  });

  test("org norms, disabled and archived memories are never reinforced", () => {
    expect(
      reinforcedMemories(
        [fixed],
        [
          memory({ id: "norm", repoId: null }),
          memory({ id: "off", disabled: true }),
          memory({ id: "old", state: "archived" }),
        ],
      ),
    ).toEqual([]);
  });

  test("convention memories match maintainability and style findings", () => {
    const convention = memory({
      category: "convention",
      pattern: "Use the shared logger instead of console.log",
    });
    expect(
      reinforcedMemories(
        [
          {
            ...fixed,
            category: "style",
            title: "console.log left in",
            body: "Use the shared logger.",
          },
        ],
        [convention],
      ),
    ).toHaveLength(1);
  });
});

describe("memory governance", () => {
  test("pending rules wait for approval and are never used", () => {
    const pending = memory({ state: "pending", lastSeenAt: new Date(NOW - 400 * DAY) });
    expect(nextState(pending, NOW)).toBe("pending");
    expect(isUsable(pending)).toBe(false);
  });

  test("a rule with no support left has no confidence", () => {
    expect(confidenceAfter(0)).toBe(0);
    expect(confidenceAfter(2)).toBe(0.75);
  });

  test("hit rate compares confirmations with dismissals", () => {
    expect(memoryHitRate(memory({}))).toBeNull();
    expect(memoryHitRate(memory({ reinforcedCount: 3, weakenedCount: 1 }))).toBe(0.75);
  });
});
