/** Pure planning: which allowlisted tools and searches a review should run. */
import { Schema } from "effect";
import type { McpTool } from "./mcp.ts";

export const PlannedCall = Schema.Struct({
  kind: Schema.Literals(["tool", "web"]),
  server: Schema.NullOr(Schema.String).annotate({ description: "MCP server name for a tool call" }),
  tool: Schema.NullOr(Schema.String).annotate({ description: "Tool name for a tool call" }),
  argumentsJson: Schema.NullOr(Schema.String).annotate({
    description: "Tool arguments as a JSON object string, matching the tool's input schema",
  }),
  query: Schema.NullOr(Schema.String).annotate({ description: "Search query for a web call" }),
  reason: Schema.String.annotate({ description: "What the reviewer needs to learn" }),
});
export type PlannedCall = typeof PlannedCall.Type;

export const ResearchPlan = Schema.Struct({ calls: Schema.Array(PlannedCall) });
export type ResearchPlan = typeof ResearchPlan.Type;

export interface AvailableTool {
  readonly server: string;
  readonly tool: McpTool;
}

export type ResearchCall =
  | {
      readonly _tag: "Tool";
      readonly server: string;
      readonly tool: string;
      readonly arguments: Readonly<Record<string, unknown>>;
      readonly reason: string;
    }
  | { readonly _tag: "Web"; readonly query: string; readonly reason: string };

export const PLANNER_SYSTEM = `You prepare a code review. You can look things up before the reviewer reads the change: call the listed tools, or search the web when it is enabled.

Plan only lookups that could change the review, such as the API of a library the change starts using, a ticket or incident the change mentions, or an advisory for a dependency. Use each tool only as its description says, and give arguments that match its input schema. Return an empty list when nothing is worth looking up. Never plan more lookups than allowed.`;

const schemaText = (schema: unknown) => {
  const text = JSON.stringify(schema ?? {});
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
};

/** Pure: the planner prompt. */
export const plannerPrompt = (input: {
  readonly title: string;
  readonly description: string;
  readonly paths: ReadonlyArray<string>;
  readonly tools: ReadonlyArray<AvailableTool>;
  readonly webSearch: boolean;
  readonly maxCalls: number;
}): string =>
  [
    `# Pull request: ${input.title}`,
    input.description.trim() === "" ? "" : `## Description\n${input.description.slice(0, 1_500)}`,
    `## Changed files\n${input.paths.slice(0, 60).join("\n")}`,
    input.tools.length === 0
      ? "## Tools\nNone."
      : `## Tools\n${input.tools
          .map(
            ({ server, tool }) =>
              `- server \`${server}\`, tool \`${tool.name}\`: ${(tool.description ?? "").slice(0, 300)}\n  input schema: ${schemaText(tool.inputSchema)}`,
          )
          .join("\n")}`,
    `## Web search\n${input.webSearch ? 'Enabled (kind "web" with a query).' : "Disabled."}`,
    `Plan at most ${input.maxCalls} lookups.`,
  ]
    .filter((part) => part !== "")
    .join("\n\n");

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseArguments = (text: string | null): Readonly<Record<string, unknown>> | undefined => {
  if (text === null || text.trim() === "") {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Pure: the planned calls the review may actually run: only listed (allowlisted) tools,
 * web queries only when search is on, valid arguments, no duplicates, at most `maxCalls`.
 */
export const acceptedCalls = (
  plan: ResearchPlan,
  tools: ReadonlyArray<AvailableTool>,
  webSearch: boolean,
  maxCalls: number,
): ReadonlyArray<ResearchCall> => {
  const available = new Set(tools.map(({ server, tool }) => `${server}\u0000${tool.name}`));
  const seen = new Set<string>();
  const accepted: Array<ResearchCall> = [];
  for (const call of plan.calls) {
    if (accepted.length >= maxCalls) {
      break;
    }
    if (call.kind === "web") {
      const query = call.query?.trim() ?? "";
      if (!webSearch || query === "" || seen.has(`web:${query}`)) {
        continue;
      }
      seen.add(`web:${query}`);
      accepted.push({ _tag: "Web", query: query.slice(0, 200), reason: call.reason });
      continue;
    }
    if (call.server === null || call.tool === null) {
      continue;
    }
    const args = parseArguments(call.argumentsJson);
    const key = `${call.server}\u0000${call.tool}`;
    const dedupe = `tool:${key}:${call.argumentsJson ?? ""}`;
    if (!available.has(key) || args === undefined || seen.has(dedupe)) {
      continue;
    }
    seen.add(dedupe);
    accepted.push({
      _tag: "Tool",
      server: call.server,
      tool: call.tool,
      arguments: args,
      reason: call.reason,
    });
  }
  return accepted;
};

export interface ResearchResult {
  readonly label: string;
  readonly ok: boolean;
  readonly text: string;
}

/** Most characters of all research results together in the review prompt. */
export const MAX_RESEARCH_CHARS = 12_000;

/** Pure: research results as one prompt section body (empty when nothing came back). */
export const renderResearch = (results: ReadonlyArray<ResearchResult>): string => {
  let budget = MAX_RESEARCH_CHARS;
  const parts: Array<string> = [];
  for (const result of results) {
    if (!result.ok || result.text === "" || budget <= 0) {
      continue;
    }
    const text = result.text.slice(0, Math.min(budget, 4_000));
    budget -= text.length;
    parts.push(`### ${result.label}\n${text}`);
  }
  return parts.join("\n\n");
};
