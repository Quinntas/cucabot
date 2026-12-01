import { describe, expect, test } from "bun:test";
import { toChangedFile } from "@cucabot/github";
import { entropy, maskSecret, renderComplianceReport, scanSecrets } from "../src/index.ts";

const fileWith = (path: string, lines: ReadonlyArray<string>) =>
  toChangedFile({
    filename: path,
    status: "modified",
    additions: lines.length,
    deletions: 0,
    patch: [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join("\n"),
  });

describe("secret scanning", () => {
  test("detects provider tokens and private keys on added lines", () => {
    const findings = scanSecrets([
      fileWith("src/config.ts", [
        'const aws = "AKIAABCDEFGHIJKLMNOP";',
        `const gh = "ghp_${"a".repeat(36)}";`,
        "-----BEGIN RSA PRIVATE KEY-----",
        "const ok = process.env.TOKEN;",
      ]),
    ]);
    expect(findings.map((finding) => [finding.ruleId, finding.line])).toEqual([
      ["aws-access-key", 1],
      ["github-token", 2],
      ["private-key", 3],
    ]);
    expect(findings[0]!.preview).toBe("AKIA…OP");
  });

  test("generic assignments need entropy and skip placeholders", () => {
    const findings = scanSecrets([
      fileWith("src/a.ts", [
        'password = "Zx9!qP2#vL7@mK4$"',
        'password = "changeme-changeme"',
        'apiKey: "aaaaaaaaaaaaaaaa"',
      ]),
    ]);
    expect(findings.map((finding) => finding.line)).toEqual([1]);
  });

  test("ignores lockfiles", () => {
    expect(scanSecrets([fileWith("bun.lock", ['"AKIAABCDEFGHIJKLMNOP"'])])).toEqual([]);
  });

  test("entropy and masking helpers", () => {
    expect(entropy("aaaa")).toBe(0);
    expect(entropy("abcd")).toBe(2);
    expect(maskSecret("short")).toBe("****");
  });

  test("renders an empty compliance report", () => {
    expect(renderComplianceReport({ summary: "ok", findings: [] })).toContain(
      "No compliance issues",
    );
  });
});
