import { describe, expect, test } from "bun:test";
import { AppConfig, type AppConfigShape } from "@cucabot/config";
import { BRAND, CLI_VERSION } from "@cucabot/contract";
import { Layer, Option, Redacted } from "effect";
import { HttpRouter } from "effect/http";
import { DocsRoutes } from "../src/docs.ts";

const testAppConfig: AppConfigShape = {
  port: 3000,
  publicUrl: "https://review.example.com",
  databaseUrl: Redacted.make("postgres://localhost/test"),
  encryptionKey: Redacted.make("0".repeat(64)),
  authSecret: Redacted.make("test-secret"),
  trustedOrigins: [],
  cacheDir: "/tmp/cucabot-test",
  role: "all",
  github: {
    appId: "1",
    appSlug: BRAND.botAlias,
    privateKey: Redacted.make("key"),
    webhookSecret: Redacted.make("secret"),
    clientId: "cid",
    clientSecret: Redacted.make("csec"),
    apiUrl: "https://api.github.com",
  },
  google: Option.none(),
  fallbackModel: Option.none(),
  worker: { concurrency: 1, pollIntervalMillis: 1000 },
};

const makeWebHandler = () =>
  HttpRouter.toWebHandler(DocsRoutes.pipe(Layer.provide(Layer.succeed(AppConfig, testAppConfig))));

describe("HTTP DocsRoutes", () => {
  test("serves unauthenticated Markdown and JSON agent docs endpoints", async () => {
    const { handler, dispose } = makeWebHandler();
    try {
      const llms = await handler(new Request("https://review.example.com/api/docs/llms.txt"));
      expect(llms.status).toBe(200);
      expect(llms.headers.get("content-type")).toContain("text/plain");
      expect(await llms.text()).toContain("https://review.example.com/llms-full.txt");

      const full = await handler(new Request("https://review.example.com/api/docs/llms-full.txt"));
      expect(full.status).toBe(200);
      expect(full.headers.get("content-type")).toContain("text/markdown");
      expect(await full.text()).toContain("# cucabot — Complete Agent Documentation");

      const skill = await handler(new Request("https://review.example.com/api/docs/skill.md"));
      expect(skill.status).toBe(200);
      expect(await skill.text()).toContain("name: cucabot");

      const jsonRes = await handler(new Request("https://review.example.com/api/docs?format=json"));
      expect(jsonRes.status).toBe(200);
      expect(jsonRes.headers.get("content-type")).toContain("application/json");
      expect(await jsonRes.json()).toMatchObject({
        version: CLI_VERSION,
        product: { serverUrl: "https://review.example.com" },
      });

      const acceptJsonRes = await handler(
        new Request("https://review.example.com/api/docs?topic=cli", {
          headers: { accept: "application/json" },
        }),
      );
      expect(acceptJsonRes.status).toBe(200);
      expect(acceptJsonRes.headers.get("vary")).toBe("Accept");
      expect(await acceptJsonRes.json()).toMatchObject({ id: "cli" });

      const extlessTopic = await handler(new Request("https://review.example.com/api/docs/cli"));
      expect(extlessTopic.status).toBe(200);
      expect(extlessTopic.headers.get("vary")).toBe("Accept");

      const topicMd = await handler(new Request("https://review.example.com/api/docs/mcp.md"));
      expect(topicMd.status).toBe(200);
      expect(await topicMd.text()).toContain("cucabot mcp");

      const topicJson = await handler(
        new Request("https://review.example.com/api/docs/config.json"),
      );
      expect(topicJson.status).toBe(200);
      expect(await topicJson.json()).toMatchObject({ id: "config" });

      const missing = await handler(new Request("https://review.example.com/api/docs/nope"));
      expect(missing.status).toBe(404);
    } finally {
      await dispose();
    }
  });
});
