import { describe, expect, it } from "bun:test";
import {
  BRAND,
  CLI_VERSION,
  DOC_TOPIC_IDS,
  matchAgentDocsResponse,
  renderSkillMarkdown,
  resolveAgentDocsPath,
} from "@cucabot/contract";
import { Predicate } from "effect";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderCliDocs } from "../src/docs.ts";
import { handleMcpRequest, MCP_TOOLS } from "../src/mcp.ts";

const repoRoot = resolve(import.meta.dir, "../../..");

const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  Predicate.isObject(value) && !Array.isArray(value) ? value : {};

const asArray = (value: unknown): ReadonlyArray<unknown> => (Array.isArray(value) ? value : []);

describe("Agent-friendly CLI docs", () => {
  it("renders concise overview with fast path, topics, and online endpoints", () => {
    const out = renderCliDocs({ serverUrl: "https://review.example.com" });
    expect(out).toContain(`# ${BRAND.displayName} Agent Documentation (v${CLI_VERSION})`);
    expect(out).toContain(`${BRAND.cliCommand} review --agent --json`);
    expect(out).toContain("https://review.example.com/llms.txt");
    expect(out).toContain("https://review.example.com/llms-full.txt");
    for (const topic of DOC_TOPIC_IDS) {
      expect(out).toContain(`\`${topic}\``);
    }
  });

  it("supports --list in text and JSON formats", () => {
    const text = renderCliDocs({ list: true });
    expect(text).toContain("Available");
    expect(text).toContain("quickstart");
    expect(text).toContain("mcp");

    const parsed = asRecord(JSON.parse(renderCliDocs({ topic: "list", json: true })));
    const ids = asArray(parsed["topics"]).map((item) => asRecord(item)["id"]);
    expect(ids).toEqual([...DOC_TOPIC_IDS]);
  });

  it("renders every topic ID and common aliases in Markdown and JSON", () => {
    for (const topicId of DOC_TOPIC_IDS) {
      const md = renderCliDocs({ topic: topicId, serverUrl: "https://bot.internal" });
      expect(md.length).toBeGreaterThan(80);
      const parsed = asRecord(
        JSON.parse(
          renderCliDocs({ topic: topicId, json: true, serverUrl: "https://bot.internal" }),
        ),
      );
      expect(parsed["id"]).toBe(topicId);
      expect(typeof parsed["markdown"]).toBe("string");
    }

    expect(renderCliDocs({ topic: "mcp-server" })).toBe(renderCliDocs({ topic: "mcp" }));
    expect(renderCliDocs({ topic: ".cucabot.json" })).toBe(renderCliDocs({ topic: "config" }));
    expect(renderCliDocs({ topic: "REVIEW.md" })).toBe(renderCliDocs({ topic: "guidelines" }));
    expect(renderCliDocs({ topic: "install" })).toBe(renderCliDocs({ topic: "quickstart" }));

    // Markdown table cells escape literal pipes while JSON keeps raw command usage.
    const cliMd = renderCliDocs({ topic: "cli" });
    expect(cliMd).toContain("low\\|medium\\|high");
    const jsonPayload = asRecord(JSON.parse(renderCliDocs({ json: true })));
    const reviewCmd = asArray(jsonPayload["commands"]).find(
      (item) => asRecord(item)["name"] === "review",
    );
    expect(String(asRecord(reviewCmd)["usage"])).toContain("low|medium|high");
  });

  it("renders full Markdown and structured JSON bundles", () => {
    const full = renderCliDocs({ full: true, serverUrl: "https://cucabot.com" });
    expect(full).toContain("Complete Agent Documentation");
    expect(full).toContain("# Quickstart & Installation");
    expect(full).toContain("# MCP Server for AI Coding Agents");

    const payload = asRecord(
      JSON.parse(renderCliDocs({ json: true, serverUrl: "https://cucabot.com" })),
    );
    expect(payload["version"]).toBe(CLI_VERSION);
    expect(payload["cliCommand"]).toBe(BRAND.cliCommand);
    expect(payload["links"]).toMatchObject({
      llmsTxt: "https://cucabot.com/llms.txt",
      llmsFullTxt: "https://cucabot.com/llms-full.txt",
      skillMd: "https://cucabot.com/skill.md",
      docsJson: "https://cucabot.com/docs.json",
    });
    const commandNames = asArray(payload["commands"]).map((item) => asRecord(item)["name"]);
    expect(commandNames).toContain("docs");
    const toolNames = asArray(payload["mcpTools"]).map((item) => asRecord(item)["name"]);
    expect(toolNames).toContain("cucabot_docs");
  });

  it("throws a helpful error listing valid topics for unknown topic names", () => {
    expect(() => renderCliDocs({ topic: "nonexistent" })).toThrow("Available topics:");
  });

  it("keeps skills/cucabot/SKILL.md synchronized with renderSkillMarkdown()", () => {
    const diskSkill = readFileSync(resolve(repoRoot, "skills", BRAND.name, "SKILL.md"), "utf8");
    const generated = renderSkillMarkdown();
    expect(diskSkill.replaceAll("\r\n", "\n")).toBe(generated);
  });

  it("exposes cucabot_docs in MCP_TOOLS", async () => {
    expect(MCP_TOOLS.some((tool) => tool.name === "cucabot_docs")).toBe(true);
    const response = await handleMcpRequest(
      {
        id: 7,
        method: "tools/call",
        params: { name: "cucabot_docs", arguments: { topic: "cli", format: "markdown" } },
      },
      async (_name, args) =>
        renderCliDocs({
          ...(typeof args["topic"] === "string" ? { topic: args["topic"] } : {}),
          json: args["format"] === "json",
        }),
    );
    const result = asRecord(response?.result);
    const firstItem = asRecord(asArray(result["content"])[0]);
    expect(firstItem["type"]).toBe("text");
    expect(String(firstItem["text"])).toContain("# cucabot CLI Reference");
  });
});

describe("Public agent docs HTTP endpoints", () => {
  it("resolves llms.txt, llms-full.txt, skill.md, docs.md, docs.json, and per-topic routes", () => {
    const llms = resolveAgentDocsPath("/llms.txt", { serverUrl: "https://cucabot.com" });
    expect(llms?.status).toBe(200);
    expect(llms?.contentType).toContain("text/plain");
    expect(llms?.body).toContain("https://cucabot.com/llms-full.txt");

    const full = resolveAgentDocsPath("/llms-full.txt", { serverUrl: "https://cucabot.com" });
    expect(full?.status).toBe(200);
    expect(full?.contentType).toContain("text/markdown");

    const skill = resolveAgentDocsPath("/skill.md", { serverUrl: "https://cucabot.com" });
    expect(skill?.status).toBe(200);
    expect(skill?.body).toContain("name: cucabot");

    const jsonDoc = resolveAgentDocsPath("/docs.json", { serverUrl: "https://cucabot.com" });
    expect(jsonDoc?.status).toBe(200);
    expect(jsonDoc?.contentType).toContain("application/json");
    expect(JSON.parse(jsonDoc?.body ?? "{}")).toMatchObject({ version: CLI_VERSION });

    const topicMd = resolveAgentDocsPath("/docs/mcp.md", { serverUrl: "https://cucabot.com" });
    expect(topicMd?.status).toBe(200);
    expect(topicMd?.body).toContain("cucabot mcp");

    const topicJson = resolveAgentDocsPath("/docs/config.json", {
      serverUrl: "https://cucabot.com",
    });
    expect(topicJson?.status).toBe(200);
    expect(JSON.parse(topicJson?.body ?? "{}")).toMatchObject({ id: "config" });

    const missing = resolveAgentDocsPath("/docs/unknown-topic.md");
    expect(missing?.status).toBe(404);

    expect(resolveAgentDocsPath("/login")).toBeUndefined();
  });

  it("handles GET and HEAD requests and derives serverUrl from request origin", async () => {
    const getRes = matchAgentDocsResponse(new Request("https://selfhosted.dev/llms.txt"));
    expect(getRes?.status).toBe(200);
    expect(await getRes?.text()).toContain("https://selfhosted.dev/llms-full.txt");

    const proxiedRes = matchAgentDocsResponse(
      new Request("http://127.0.0.1:3001/llms.txt", {
        headers: {
          "x-forwarded-proto": "https",
          "x-forwarded-host": "cucabot.com",
        },
      }),
    );
    expect(proxiedRes?.status).toBe(200);
    const proxiedBody = await proxiedRes?.text();
    expect(proxiedBody).toContain("https://cucabot.com/llms-full.txt");
    expect(proxiedBody).not.toContain("http://127.0.0.1:3001");

    const headRes = matchAgentDocsResponse(
      new Request("https://selfhosted.dev/skill.md", { method: "HEAD" }),
    );
    expect(headRes?.status).toBe(200);
    expect(await headRes?.text()).toBe("");

    const postRes = matchAgentDocsResponse(
      new Request("https://selfhosted.dev/llms.txt", { method: "POST" }),
    );
    expect(postRes).toBeUndefined();
  });
});
