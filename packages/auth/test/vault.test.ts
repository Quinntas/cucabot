import { describe, expect, test } from "bun:test";
import { deriveKey, open, seal } from "../src/Vault.ts";

describe("vault", () => {
  test("seal/open round-trips and uses random IVs", () => {
    const key = deriveKey("passphrase");
    const first = seal(key, "sk-secret");
    const second = seal(key, "sk-secret");
    expect(first).not.toBe(second);
    expect(open(key, first)).toBe("sk-secret");
  });

  test("open fails with the wrong key", () => {
    const sealed = seal(deriveKey("a"), "secret");
    expect(() => open(deriveKey("b"), sealed)).toThrow();
  });
});
