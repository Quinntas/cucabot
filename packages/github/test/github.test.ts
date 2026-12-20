import { describe, expect, test } from "bun:test";
import { Effect, Option, Redacted } from "effect";
import { HttpClient, HttpClientResponse, UrlParams } from "effect/http";
import { createHmac, generateKeyPairSync, createVerify } from "node:crypto";
import {
  addedLines,
  commentableLines,
  decodeWebhook,
  makeGitHubClient,
  parsePatch,
  renderNumberedDiff,
  makeRest,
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
    expect(renderNumberedDiff(file)).toContain(
      "1 import a from 'a';\n-const x = 1;\n2+const x = 2;",
    );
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

const fakeGitHub = (respond: (url: URL) => { status: number; body: unknown }) => {
  const urls: Array<URL> = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const url = new URL(request.url);
      url.search = UrlParams.toString(request.urlParams);
      urls.push(url);
      const { status, body } = respond(url);
      return HttpClientResponse.fromWeb(request, new Response(JSON.stringify(body), { status }));
    }),
  );
  const rest = makeRest(http, "https://api.test", Effect.succeed(Redacted.make("token")));
  return { client: makeGitHubClient(rest), urls };
};

describe("organisation lookups", () => {
  test("getOrgInstallation returns none when the App is not installed", async () => {
    const { client, urls } = fakeGitHub(() => ({ status: 404, body: { message: "Not Found" } }));
    const result = await Effect.runPromise(client.getOrgInstallation("acme corp"));
    expect(Option.isNone(result)).toBe(true);
    expect(urls[0]?.pathname).toBe("/orgs/acme%20corp/installation");
  });

  test("getOrgInstallation returns the installation when the App is installed", async () => {
    const { client } = fakeGitHub(() => ({
      status: 200,
      body: { id: 7, account: { login: "acme", id: 42, type: "Organization" } },
    }));
    const result = await Effect.runPromise(client.getOrgInstallation("acme"));
    expect(Option.getOrNull(result)?.id).toBe(7);
  });

  test("getOrgInstallation surfaces other errors", async () => {
    const { client } = fakeGitHub(() => ({ status: 403, body: { message: "Forbidden" } }));
    const exit = await Effect.runPromiseExit(client.getOrgInstallation("acme"));
    expect(exit._tag).toBe("Failure");
  });

  test("listUserOrgMemberships asks only for active memberships", async () => {
    const { client, urls } = fakeGitHub(() => ({
      status: 200,
      body: [{ state: "active", role: "admin", organization: { login: "acme", id: 42 } }],
    }));
    const memberships = await Effect.runPromise(client.listUserOrgMemberships());
    expect(memberships).toEqual([
      { state: "active", role: "admin", organization: { login: "acme", id: 42 } },
    ]);
    expect(urls[0]?.pathname).toBe("/user/memberships/orgs");
    expect(urls[0]?.searchParams.get("state")).toBe("active");
  });
});
