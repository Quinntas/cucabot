import { describe, expect, test } from "bun:test";
import {
  acceptedCalls,
  allowedTools,
  type AvailableTool,
  fromBrave,
  parseRpcReply,
  renderResearch,
  toolResultText,
} from "../src/index.ts";

describe("MCP replies", () => {
  test("reads a plain JSON reply", () => {
    const reply = parseRpcReply(
      "application/json",
      JSON.stringify({ jsonrpc: "2.0", id: 2, result: 1 }),
      2,
    );
    expect(reply?.result).toBe(1);
  });

  test("reads the matching message from an SSE stream", () => {
    const body = [
      "event: message",
      `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress" })}`,
      "",
      "event: message",
      `data: ${JSON.stringify({ jsonrpc: "2.0", id: 3, result: { tools: [] } })}`,
      "",
    ].join("\n");
    expect(parseRpcReply("text/event-stream", body, 3)?.result).toEqual({ tools: [] });
    expect(parseRpcReply("text/event-stream", body, 4)).toBeUndefined();
  });

  test("tool text is joined and capped", () => {
    const text = toolResultText(
      { content: [{ type: "text", text: "a".repeat(10) }, { type: "image" }] },
      5,
    );
    expect(text).toBe("aaaaa\n…(truncated)");
  });

  test("only allowlisted tools are offered", () => {
    const tools = [{ name: "search_issues" }, { name: "delete_issue" }];
    expect(allowedTools(tools, ["search_issues"]).map((tool) => tool.name)).toEqual([
      "search_issues",
    ]);
    expect(allowedTools(tools, ["*"])).toHaveLength(2);
  });
});

const call = (overrides: Record<string, unknown>) => ({
  kind: "tool" as const,
  server: "linear",
  tool: "search_issues",
  argumentsJson: '{"query":"checkout"}',
  query: null,
  reason: "ticket context",
  ...overrides,
});

describe("planning", () => {
  const tools: ReadonlyArray<AvailableTool> = [
    { server: "linear", tool: { name: "search_issues" } },
  ];

  test("keeps only listed tools, valid arguments, enabled search, and the call budget", () => {
    const accepted = acceptedCalls(
      {
        calls: [
          call({}),
          call({}),
          call({ tool: "delete_issue" }),
          call({ argumentsJson: "not json" }),
          call({ kind: "web", server: null, tool: null, query: "stripe idempotency keys" }),
          call({ argumentsJson: '{"query":"refunds"}' }),
        ],
      },
      tools,
      false,
      5,
    );
    expect(accepted).toEqual([
      {
        _tag: "Tool",
        server: "linear",
        tool: "search_issues",
        arguments: { query: "checkout" },
        reason: "ticket context",
      },
      {
        _tag: "Tool",
        server: "linear",
        tool: "search_issues",
        arguments: { query: "refunds" },
        reason: "ticket context",
      },
    ]);
    expect(
      acceptedCalls({ calls: [call({}), call({ argumentsJson: "{}" })] }, tools, true, 1),
    ).toHaveLength(1);
  });

  test("renders successful results only", () => {
    expect(
      renderResearch([
        { label: "linear · search_issues", ok: true, text: "ENG-12: refunds" },
        { label: "web search: x", ok: false, text: "" },
      ]),
    ).toBe("### linear · search_issues\nENG-12: refunds");
  });

  test("normalizes Brave results", () => {
    expect(
      fromBrave({
        web: {
          results: [{ title: "<b>Docs</b>", url: "https://x.dev", description: "API <b>ref</b>" }],
        },
      }),
    ).toEqual([{ title: "Docs", url: "https://x.dev", snippet: "API ref" }]);
  });
});
