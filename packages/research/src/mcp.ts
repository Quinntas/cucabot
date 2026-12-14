/**
 * A minimal MCP client over Streamable HTTP: `initialize`, `tools/list`, `tools/call`.
 * Servers may answer a POST with JSON or with an SSE stream; both are handled.
 */
import { Schema } from "effect";

export const MCP_PROTOCOL_VERSION = "2025-06-18";

export interface JsonRpcResponse {
  readonly id?: number | string | null;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * Pure: the JSON-RPC response with `id` from a reply body. An SSE body carries one JSON
 * message per `data:` event; notifications and other ids are skipped.
 */
export const parseRpcReply = (
  contentType: string,
  body: string,
  id: number,
): JsonRpcResponse | undefined => {
  const messages: Array<unknown> = [];
  if (contentType.includes("text/event-stream")) {
    for (const event of body.split(/\r?\n\r?\n/)) {
      const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (data !== "") {
        messages.push(parseJson(data));
      }
    }
  } else {
    const parsed = parseJson(body);
    if (Array.isArray(parsed)) {
      for (const message of parsed as ReadonlyArray<unknown>) {
        messages.push(message);
      }
    } else {
      messages.push(parsed);
    }
  }
  return messages.find(
    (message): message is JsonRpcResponse => isRecord(message) && message["id"] === id,
  );
};

export const McpTool = Schema.Struct({
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  inputSchema: Schema.optionalKey(Schema.Unknown),
});
export type McpTool = typeof McpTool.Type;

export const ToolsListResult = Schema.Struct({ tools: Schema.Array(McpTool) });

export const ToolCallResult = Schema.Struct({
  content: Schema.Array(
    Schema.Struct({
      type: Schema.String,
      text: Schema.optionalKey(Schema.String),
    }),
  ),
  isError: Schema.optionalKey(Schema.Boolean),
});
export type ToolCallResult = typeof ToolCallResult.Type;

/** Pure: the text parts of a tool result, capped. */
export const toolResultText = (result: ToolCallResult, limit: number): string => {
  const text = result.content
    .flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
    .join("\n")
    .trim();
  return text.length > limit ? `${text.slice(0, limit)}\n…(truncated)` : text;
};

/** Pure: only tools the admin allowlisted (exact names; `*` allows every tool). */
export const allowedTools = (
  tools: ReadonlyArray<McpTool>,
  allowlist: ReadonlyArray<string>,
): ReadonlyArray<McpTool> =>
  allowlist.includes("*") ? tools : tools.filter((tool) => allowlist.includes(tool.name));
