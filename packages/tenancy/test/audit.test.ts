import { describe, expect, test } from "bun:test";
import { decodeAuditCursor, encodeAuditCursor } from "../src/index.ts";

describe("audit cursor", () => {
  test("round-trips the last entry's time and id", () => {
    const entry = {
      createdAt: new Date("2026-12-09T10:00:00.123Z"),
      id: "0b6c1f0e-4c1a-4f7e-9a51-2d8f3c2b1a90",
    };
    expect(decodeAuditCursor(encodeAuditCursor(entry))).toEqual(entry);
  });

  test("rejects anything else", () => {
    expect(decodeAuditCursor("2026-12-09T10:00:00Z")).toBeUndefined();
    expect(decodeAuditCursor("not-a-date~0b6c1f0e-4c1a-4f7e-9a51-2d8f3c2b1a90")).toBeUndefined();
    expect(decodeAuditCursor("2026-12-09T10:00:00Z~1; drop table")).toBeUndefined();
  });
});
