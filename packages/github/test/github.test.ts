import { describe, expect, test } from "bun:test";
import { Effect, Option } from "effect";
import { createHmac, generateKeyPairSync, createVerify } from "node:crypto";
import {
  addedLines,
  commentableLines,
  decodeWebhook,
  parsePatch,
  signAppJwt,
  toChangedFile,
  verifySignature,
} from "../src/index.ts";

const patch = [
  "@@ -1,4 +1,5 @@",
  " import a from 'a';",
  "-const x = 1;",
  "+const x = 2;",
  "+const y = 3;",
  " export { x };",
  "\\ No newline at end of file",
].join("\n");

describe("diff", () => {
  test("parsePatch assigns new and old line numbers", () => {
    const [hunk] = parsePatch(patch);
    expect(hunk?.lines.map((line) => [line.kind, line.newLine, line.oldLine])).toEqual([
      ["context", 1, 1],
      ["delete", undefined, 2],
      ["add", 2, undefined],
      ["add", 3, undefined],
      ["context", 4, 3],
    ]);
  });

  test("commentable and added lines", () => {
    const file = toChangedFile({
      filename: "a.ts",
      status: "modified",
      additions: 2,
      deletions: 1,
      patch,
    });
    expect([...commentableLines(file)]).toEqual([1, 2, 3, 4]);
    expect(addedLines(file).map((line) => line.line)).toEqual([2, 3]);
  });
});

describe("webhooks", () => {
  test("verifySignature accepts valid and rejects invalid signatures", () => {
    const body = JSON.stringify({ hello: "world" });
    const signature = `sha256=${createHmac("sha256", "secret").update(body).digest("hex")}`;
    expect(verifySignature("secret", body, signature)).toBe(true);
    expect(verifySignature("other", body, signature)).toBe(false);
    expect(verifySignature("secret", body, undefined)).toBe(false);
  });

  test("unknown events decode to None", async () => {
    const result = await Effect.runPromise(decodeWebhook("star", {}));
    expect(Option.isNone(result)).toBe(true);
  });

  test("issue_comment payloads decode", async () => {
    const result = await Effect.runPromise(
      decodeWebhook("issue_comment", {
        action: "created",
        issue: { number: 3, pull_request: { url: "x" } },
        comment: { id: 9, body: "@cucabot review", user: { login: "dev", id: 1, type: "User" } },
        repository: {
          id: 5,
          name: "repo",
          full_name: "acme/repo",
          owner: { login: "acme" },
          default_branch: "main",
          private: true,
        },
        installation: { id: 77 },
      }),
    );
    expect(Option.getOrThrow(result)._tag).toBe("IssueComment");
  });
});

describe("jwt", () => {
  test("signAppJwt produces a verifiable RS256 token", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = privateKey.export({ type: "pkcs1", format: "pem" });
    const token = signAppJwt("123", pem, 1_000_000);
    const [header, payload, signature] = token.split(".");
    const verified = createVerify("RSA-SHA256")
      .update(`${header}.${payload}`)
      .verify(publicKey, Buffer.from(signature!, "base64url"));
    expect(verified).toBe(true);
    expect(JSON.parse(Buffer.from(payload!, "base64url").toString())).toEqual({
      iat: 999_940,
      exp: 1_000_540,
      iss: "123",
    });
  });
});
