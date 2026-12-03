import { createApi } from "@cucabot/client";
import {
  AGENT_MCP_TOOLS,
  BRAND,
  CLI_ENV_API_KEY,
  CLI_ENV_API_URL,
  CLI_VERSION,
} from "@cucabot/contract";
import { Option, Predicate } from "effect";
import { createInterface } from "node:readline";
import { resolveAuth } from "./credentials.ts";
import { renderCliDocs } from "./docs.ts";
import {
  assertRepoRelativePaths,
  collectDiff,
  currentBranch,
  detectOriginRepo,
  diffFilePaths,
  filterUnignoredPaths,
  gitRoot,
  readFileSnapshots,
  readLocalInstructionFiles,
} from "./git.ts";

export interface JsonRpcRequest {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

export interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export const MCP_TOOLS: ReadonlyArray<McpToolDefinition> = AGENT_MCP_TOOLS.map(
  ({ name, description, inputSchema }) => ({ name, description, inputSchema }),
);

export type McpToolExecutor = (
  name: string,
  args: Readonly<Record<string, unknown>>,
) => Promise<unknown>;

const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  Predicate.isObject(value) && !Array.isArray(value) ? value : {};

const parseJsonRpcRequest = (text: string): JsonRpcRequest | undefined => {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Predicate.isObject(parsed) || Array.isArray(parsed)) {
      return undefined;
    }
    const method = parsed["method"];
    if (typeof method !== "string") {
      return undefined;
    }
    const rawId = parsed["id"];
    const id =
      typeof rawId === "string" || typeof rawId === "number" || rawId === null ? rawId : undefined;
    const params = asRecord(parsed["params"]);
    return {
      ...(typeof parsed["jsonrpc"] === "string" ? { jsonrpc: parsed["jsonrpc"] } : {}),
      ...(id === undefined ? {} : { id }),
      method,
      params,
    };
  } catch {
    return undefined;
  }
};

/** Pure JSON-RPC 2.0 MCP request dispatcher (returns `null` for notifications with no id). */
export const handleMcpRequest = async (
  request: JsonRpcRequest,
  executeTool: McpToolExecutor,
): Promise<JsonRpcResponse | null> => {
  const id = request.id;
  const isNotification = id === undefined;

  if (
    request.method === "notifications/initialized" ||
    request.method === "notifications/cancelled"
  ) {
    return null;
  }

  const ok = (result: unknown): JsonRpcResponse | null =>
    isNotification ? null : { jsonrpc: "2.0", id, result };

  const fail = (code: number, message: string): JsonRpcResponse | null =>
    isNotification ? null : { jsonrpc: "2.0", id, error: { code, message } };

  switch (request.method) {
    case "initialize":
      return ok({
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: BRAND.cliCommand, version: CLI_VERSION },
      });

    case "ping":
      return ok({});

    case "tools/list":
      return ok({ tools: MCP_TOOLS });

    case "tools/call": {
      const params = asRecord(request.params);
      const name = typeof params["name"] === "string" ? params["name"] : "";
      const args = asRecord(params["arguments"]);
      if (!MCP_TOOLS.some((tool) => tool.name === name)) {
        return fail(-32602, `Unknown tool: ${name}`);
      }
      try {
        const result = await executeTool(name, args);
        return ok({
          content: [
            {
              type: "text",
              text: typeof result === "string" ? result : JSON.stringify(result, null, 2),
            },
          ],
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return ok({
          isError: true,
          content: [{ type: "text", text: message }],
        });
      }
    }

    default:
      return fail(-32601, `Method not found: ${request.method}`);
  }
};

const optionalString = (
  record: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined =>
  typeof record[key] === "string" && record[key].trim() !== "" ? record[key].trim() : undefined;

const optionalBool = (record: Readonly<Record<string, unknown>>, key: string): boolean =>
  record[key] === true;

const createLiveExecutor = (serverOverride?: string): McpToolExecutor => {
  const resolveClientAndScope = async (repoOverride?: string) => {
    const auth = resolveAuth(serverOverride);
    if (Option.isNone(auth)) {
      throw new Error(
        `Not signed in. Run \`${BRAND.cliCommand} login --server <url>\` or set ${CLI_ENV_API_KEY}.`,
      );
    }
    const api = createApi(auth.value.serverUrl, undefined, auth.value.token);
    if (repoOverride !== undefined) {
      const parts = repoOverride.split("/").map((part) => part.trim());
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        throw new Error(`Invalid \`repo\` override "${repoOverride}". Expected "owner/name".`);
      }
      const resolved = await api.cliResolveRepo({ owner: parts[0], repo: parts[1] });
      return { api, installationId: resolved.installationId, repoId: resolved.repoId };
    }
    const detected = await detectOriginRepo();
    if (Option.isSome(detected)) {
      try {
        const resolved = await api.cliResolveRepo(detected.value);
        return { api, installationId: resolved.installationId, repoId: resolved.repoId };
      } catch {
        // Fall back to first installation below.
      }
    }
    const [first] = await api.installations();
    if (first === undefined) {
      throw new Error("No installations linked to your account.");
    }
    return { api, installationId: first.id, repoId: undefined };
  };

  return async (name, args) => {
    if (name === "cucabot_docs") {
      const existing = Option.getOrUndefined(resolveAuth(serverOverride));
      const serverUrl =
        serverOverride ?? process.env[CLI_ENV_API_URL] ?? existing?.serverUrl ?? BRAND.url;
      const topic = optionalString(args, "topic");
      const format = optionalString(args, "format");
      return renderCliDocs({
        ...(topic === undefined ? {} : { topic }),
        json: format === "json",
        serverUrl,
      });
    }

    const repoFlag = optionalString(args, "repo");
    const branch = optionalString(args, "branch");
    const staged = optionalBool(args, "staged");
    const { api, installationId, repoId } = await resolveClientAndScope(repoFlag);
    const root = await gitRoot();

    switch (name) {
      case "cucabot_review": {
        const { diff, label } = await collectDiff({
          staged,
          ...(branch === undefined ? {} : { branch }),
        });
        if (diff.trim() === "") {
          return { verdict: "ready_to_merge", reviewedFiles: 0, findings: [], secrets: [] };
        }
        const changedPaths = diffFilePaths(diff);
        const files = root === undefined ? [] : readFileSnapshots(root, changedPaths);
        const instructionFiles =
          root === undefined ? [] : readLocalInstructionFiles(root, changedPaths);
        const current = await currentBranch();
        const rawSensitivity = optionalString(args, "sensitivity");
        const sensitivity =
          rawSensitivity === "low" || rawSensitivity === "medium" || rawSensitivity === "high"
            ? rawSensitivity
            : undefined;
        return api.cliReview({
          installationId,
          ...(repoId === undefined ? {} : { repoId }),
          diff,
          ...(files.length === 0 ? {} : { files }),
          ...(instructionFiles.length === 0 ? {} : { instructionFiles }),
          title: current ? `Local branch ${current} (${label})` : label,
          ...(sensitivity === undefined ? {} : { sensitivity }),
        });
      }

      case "cucabot_graph": {
        if (repoId === undefined) {
          throw new Error("Could not resolve repository on server. Pass `repo: 'owner/name'`.");
        }
        const rawPaths = Array.isArray(args["paths"])
          ? args["paths"].filter((item): item is string => typeof item === "string")
          : [];
        if (rawPaths.length > 0) {
          assertRepoRelativePaths(root, rawPaths);
        }
        const paths =
          rawPaths.length > 0
            ? rawPaths
            : diffFilePaths((await collectDiff(branch === undefined ? {} : { branch })).diff);
        if (paths.length === 0) {
          throw new Error("Provide `paths` or have local changes to inspect.");
        }
        const snapshotPaths = root === undefined ? [] : await filterUnignoredPaths(root, paths);
        const files = root === undefined ? [] : readFileSnapshots(root, snapshotPaths);
        return api.cliGraphImpact({
          installationId,
          repoId,
          paths,
          ...(files.length === 0 ? {} : { files }),
        });
      }

      case "cucabot_ask": {
        const question = optionalString(args, "question");
        if (question === undefined) {
          throw new Error("`question` is required.");
        }
        const collected = await collectDiff({
          staged,
          ...(branch === undefined ? {} : { branch }),
        }).catch(() => ({ diff: "", label: "" }));
        const files =
          root !== undefined && collected.diff.trim() !== ""
            ? readFileSnapshots(root, diffFilePaths(collected.diff))
            : [];
        return api.cliAsk({
          installationId,
          ...(repoId === undefined ? {} : { repoId }),
          question,
          ...(collected.diff.trim() === "" ? {} : { diff: collected.diff }),
          ...(files.length === 0 ? {} : { files }),
        });
      }

      case "cucabot_security": {
        const { diff } = await collectDiff({
          staged,
          ...(branch === undefined ? {} : { branch }),
        });
        if (diff.trim() === "") {
          return { secrets: [], markdown: "No changes to scan.", findingsCount: 0 };
        }
        const files = root === undefined ? [] : readFileSnapshots(root, diffFilePaths(diff));
        return api.cliCompliance({
          installationId,
          ...(repoId === undefined ? {} : { repoId }),
          diff,
          ...(files.length === 0 ? {} : { files }),
        });
      }

      case "cucabot_summary": {
        const { diff, label } = await collectDiff({
          staged,
          ...(branch === undefined ? {} : { branch }),
        });
        if (diff.trim() === "") {
          return { overview: "No changes.", markdown: "No changes to summarize." };
        }
        const files = root === undefined ? [] : readFileSnapshots(root, diffFilePaths(diff));
        return api.cliSummary({
          installationId,
          ...(repoId === undefined ? {} : { repoId }),
          diff,
          ...(files.length === 0 ? {} : { files }),
          title: label,
        });
      }

      default:
        throw new Error(`Unsupported tool: ${name}`);
    }
  };
};

/** Runs a newline-delimited JSON-RPC 2.0 MCP server over stdin/stdout. */
export const runMcpServer = async (serverOverride?: string): Promise<number> => {
  const executor = createLiveExecutor(serverOverride);
  const rl = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  const inFlight = new Set<Promise<void>>();
  for await (const line of rl) {
    const trimmed = line.trim();
    if (trimmed === "") {
      continue;
    }
    const parsed = parseJsonRpcRequest(trimmed);
    if (parsed === undefined) {
      const errorResp: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      };
      process.stdout.write(`${JSON.stringify(errorResp)}\n`);
      continue;
    }
    const task: Promise<void> = handleMcpRequest(parsed, executor)
      .then((response) => {
        if (response !== null) {
          process.stdout.write(`${JSON.stringify(response)}\n`);
        }
        return undefined;
      })
      .catch((error: unknown) => {
        if (parsed.id !== undefined) {
          const errorResp: JsonRpcResponse = {
            jsonrpc: "2.0",
            id: parsed.id,
            error: {
              code: -32603,
              message: error instanceof Error ? error.message : String(error),
            },
          };
          process.stdout.write(`${JSON.stringify(errorResp)}\n`);
        }
      })
      .finally(() => {
        inFlight.delete(task);
      });
    inFlight.add(task);
  }
  await Promise.all(inFlight);
  return 0;
};
