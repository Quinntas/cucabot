import { createApi } from "@cucabot/client";
import { BRAND, CLI_ENV_API_KEY, CLI_ENV_API_URL } from "@cucabot/contract";
import { Option } from "effect";
import {
  boolFlag,
  cliHelpText,
  parseArgs,
  parsePrAction,
  parseSensitivity,
  stringFlag,
} from "./args.ts";
import {
  clearStoredCredentials,
  credentialsPath,
  resolveAuth,
  type ActiveAuth,
} from "./credentials.ts";
import { formatReviewOutput, formatSecretLine } from "./format.ts";
import {
  collectDiff,
  currentBranch,
  detectOriginRepo,
  diffFilePaths,
  gitRoot,
  readFileSnapshots,
} from "./git.ts";
import { runBrowserLogin } from "./login.ts";

const print = (text: string) => process.stdout.write(`${text}\n`);
const printJson = (value: unknown) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);

const requireAuth = (serverOverride?: string): ActiveAuth => {
  const auth = resolveAuth(serverOverride);
  if (Option.isNone(auth)) {
    throw new Error(
      `Not signed in. Run \`${BRAND.cliCommand} login --server <url>\` or set ${CLI_ENV_API_KEY}.`,
    );
  }
  return auth.value;
};

const resolveScope = async (
  api: ReturnType<typeof createApi>,
  repoFlag: string | undefined,
  installationFlag: string | undefined,
) => {
  if (repoFlag !== undefined && repoFlag.includes("/")) {
    const [owner = "", repo = ""] = repoFlag.split("/");
    const resolved = await api.cliResolveRepo({ owner, repo });
    return { installationId: resolved.installationId, repoId: resolved.repoId, resolved };
  }
  const detected = await detectOriginRepo();
  if (Option.isSome(detected)) {
    try {
      const resolved = await api.cliResolveRepo(detected.value);
      return { installationId: resolved.installationId, repoId: resolved.repoId, resolved };
    } catch {
      // Repo may not be synced yet; fall back to the user's first installation.
    }
  }
  if (installationFlag !== undefined && !Number.isNaN(Number(installationFlag))) {
    return { installationId: Number(installationFlag), repoId: undefined, resolved: undefined };
  }
  const installations = await api.installations();
  const [first] = installations;
  if (first === undefined) {
    throw new Error("No installations linked to your account. Open the dashboard and sync first.");
  }
  return { installationId: first.id, repoId: undefined, resolved: undefined };
};

/** Executes a CLI invocation and returns the desired process exit code. */
export const runCli = async (argv: ReadonlyArray<string>): Promise<number> => {
  const parsed = parseArgs(argv);
  const json = boolFlag(parsed, "json");
  const serverOverride = stringFlag(parsed, "server");

  if (boolFlag(parsed, "version")) {
    print(`${BRAND.cliCommand} 0.1.0`);
    return 0;
  }
  if (boolFlag(parsed, "help") || parsed.command === "help") {
    print(cliHelpText());
    return 0;
  }

  switch (parsed.command) {
    case "login": {
      const existing = Option.getOrUndefined(resolveAuth(serverOverride));
      const serverUrl =
        serverOverride ??
        process.env[CLI_ENV_API_URL] ??
        existing?.serverUrl ??
        "http://localhost:3091";
      await runBrowserLogin({ serverUrl, noBrowser: boolFlag(parsed, "no-browser") });
      return 0;
    }

    case "logout": {
      const removed = clearStoredCredentials();
      print(removed ? `Removed credentials at ${credentialsPath()}` : "No stored credentials.");
      return 0;
    }

    case "status": {
      const auth = resolveAuth(serverOverride);
      if (Option.isNone(auth)) {
        if (json) {
          printJson({ authenticated: false });
        } else {
          print(`Not authenticated. Run \`${BRAND.cliCommand} login --server <url>\`.`);
        }
        return 1;
      }
      const api = createApi(auth.value.serverUrl, undefined, auth.value.token);
      const [me, installations, detected] = await Promise.all([
        api.me(),
        api.installations(),
        detectOriginRepo(),
      ]);
      const resolved = Option.isSome(detected)
        ? await api.cliResolveRepo(detected.value).catch(() => undefined)
        : undefined;
      if (json) {
        printJson({
          authenticated: true,
          serverUrl: auth.value.serverUrl,
          source: auth.value.source,
          user: { name: me.name, email: me.email },
          installations,
          repository: resolved ?? null,
        });
      } else {
        print(`Server: ${auth.value.serverUrl} (${auth.value.source})`);
        print(`User:   ${me.name} <${me.email}>`);
        print(
          `Orgs:   ${installations.map((i) => `${i.account} (${i.role})`).join(", ") || "none"}`,
        );
        if (resolved !== undefined) {
          print(
            `Repo:   ${resolved.owner}/${resolved.name} (${resolved.enabled ? "enabled" : "disabled"}${resolved.indexedSha ? `, indexed ${resolved.indexedSha.slice(0, 7)}` : ""})`,
          );
        }
      }
      return 0;
    }

    case "setup": {
      if (parsed.positionals[0] !== "ci") {
        throw new Error(`Unknown setup target. Use \`${BRAND.cliCommand} setup ci\`.`);
      }
      const auth = requireAuth(serverOverride);
      const api = createApi(auth.serverUrl, undefined, auth.token);
      const label = stringFlag(parsed, "label") ?? "CI";
      const ttlRaw = stringFlag(parsed, "ttl");
      const ttlDays = ttlRaw === undefined ? 180 : Number(ttlRaw);
      const created = await api.createCliToken({ label, ttlDays });
      if (json) {
        printJson({ ...created, serverUrl: auth.serverUrl });
      } else {
        print(`Created CI token "${created.label}" (expires ${created.expiresAt}):`);
        print(`  export ${CLI_ENV_API_URL}="${auth.serverUrl}"`);
        print(`  export ${CLI_ENV_API_KEY}="${created.token}"`);
      }
      return 0;
    }

    case "review": {
      const auth = requireAuth(serverOverride);
      const api = createApi(auth.serverUrl, undefined, auth.token);
      const scope = await resolveScope(
        api,
        stringFlag(parsed, "repo"),
        stringFlag(parsed, "installation"),
      );
      const branch = stringFlag(parsed, "branch", "base");
      const file = stringFlag(parsed, "file");
      const { diff, label } = await collectDiff({
        staged: boolFlag(parsed, "staged"),
        ...(branch === undefined ? {} : { branch }),
        ...(file === undefined ? {} : { file }),
      });
      if (diff.trim() === "") {
        if (json) {
          printJson({ verdict: "ready_to_merge", reviewedFiles: 0, findings: [], secrets: [] });
        } else {
          print(`No changes to review (${label}).`);
        }
        return 0;
      }
      const root = await gitRoot();
      const files =
        root !== undefined && (boolFlag(parsed, "agent") || scope.repoId !== undefined)
          ? readFileSnapshots(root, diffFilePaths(diff))
          : [];
      const current = await currentBranch();
      const sensitivity = parseSensitivity(stringFlag(parsed, "sensitivity"));
      const result = await api.cliReview({
        installationId: scope.installationId,
        ...(scope.repoId === undefined ? {} : { repoId: scope.repoId }),
        diff,
        ...(files.length === 0 ? {} : { files }),
        title:
          stringFlag(parsed, "title") ?? (current ? `Local branch ${current} (${label})` : label),
        ...(sensitivity === undefined ? {} : { sensitivity }),
      });
      if (json) {
        printJson(result);
      } else {
        print(formatReviewOutput(result));
      }
      return result.verdict === "needs_changes" ? 2 : 0;
    }

    case "summary": {
      const auth = requireAuth(serverOverride);
      const api = createApi(auth.serverUrl, undefined, auth.token);
      const scope = await resolveScope(
        api,
        stringFlag(parsed, "repo"),
        stringFlag(parsed, "installation"),
      );
      const branch = stringFlag(parsed, "branch", "base");
      const file = stringFlag(parsed, "file");
      const { diff, label } = await collectDiff({
        staged: boolFlag(parsed, "staged"),
        ...(branch === undefined ? {} : { branch }),
        ...(file === undefined ? {} : { file }),
      });
      if (diff.trim() === "") {
        print(`No changes to summarize (${label}).`);
        return 0;
      }
      const root = await gitRoot();
      const files = root === undefined ? [] : readFileSnapshots(root, diffFilePaths(diff));
      const result = await api.cliSummary({
        installationId: scope.installationId,
        ...(scope.repoId === undefined ? {} : { repoId: scope.repoId }),
        diff,
        ...(files.length === 0 ? {} : { files }),
        title: stringFlag(parsed, "title") ?? label,
      });
      if (json) {
        printJson(result);
      } else {
        print(result.markdown);
      }
      return 0;
    }

    case "security":
    case "compliance": {
      const auth = requireAuth(serverOverride);
      const api = createApi(auth.serverUrl, undefined, auth.token);
      const scope = await resolveScope(
        api,
        stringFlag(parsed, "repo"),
        stringFlag(parsed, "installation"),
      );
      const branch = stringFlag(parsed, "branch", "base");
      const file = stringFlag(parsed, "file");
      const { diff, label } = await collectDiff({
        staged: boolFlag(parsed, "staged"),
        ...(branch === undefined ? {} : { branch }),
        ...(file === undefined ? {} : { file }),
      });
      if (diff.trim() === "") {
        print(`No changes to scan (${label}).`);
        return 0;
      }
      const root = await gitRoot();
      const files = root === undefined ? [] : readFileSnapshots(root, diffFilePaths(diff));
      const result = await api.cliCompliance({
        installationId: scope.installationId,
        ...(scope.repoId === undefined ? {} : { repoId: scope.repoId }),
        diff,
        ...(files.length === 0 ? {} : { files }),
      });
      if (json) {
        printJson(result);
      } else {
        if (result.secrets.length > 0) {
          print("Possible secrets:");
          for (const secret of result.secrets) {
            print(formatSecretLine(secret));
          }
          print("");
        }
        print(result.markdown);
      }
      return result.secrets.length > 0 || result.findingsCount > 0 ? 2 : 0;
    }

    case "ask": {
      const question = parsed.positionals.join(" ").trim();
      if (question === "") {
        throw new Error(`Provide a question: \`${BRAND.cliCommand} ask "Why does X happen?"\``);
      }
      const auth = requireAuth(serverOverride);
      const api = createApi(auth.serverUrl, undefined, auth.token);
      const scope = await resolveScope(
        api,
        stringFlag(parsed, "repo"),
        stringFlag(parsed, "installation"),
      );
      const branch = stringFlag(parsed, "branch", "base");
      const collected = await collectDiff({
        staged: boolFlag(parsed, "staged"),
        ...(branch === undefined ? {} : { branch }),
      }).catch(() => ({ diff: "", label: "" }));
      const root = await gitRoot();
      const files =
        root !== undefined && collected.diff.trim() !== ""
          ? readFileSnapshots(root, diffFilePaths(collected.diff))
          : [];
      const result = await api.cliAsk({
        installationId: scope.installationId,
        ...(scope.repoId === undefined ? {} : { repoId: scope.repoId }),
        question,
        ...(collected.diff.trim() === "" ? {} : { diff: collected.diff }),
        ...(files.length === 0 ? {} : { files }),
      });
      if (json) {
        printJson(result);
      } else {
        print(result.answer);
      }
      return 0;
    }

    case "graph": {
      const auth = requireAuth(serverOverride);
      const api = createApi(auth.serverUrl, undefined, auth.token);
      const scope = await resolveScope(
        api,
        stringFlag(parsed, "repo"),
        stringFlag(parsed, "installation"),
      );
      if (scope.repoId === undefined) {
        throw new Error("Could not resolve this repository on the server. Pass --repo owner/name.");
      }
      let paths = [...parsed.positionals];
      if (paths.length === 0) {
        const branch = stringFlag(parsed, "branch", "base");
        const { diff } = await collectDiff(branch === undefined ? {} : { branch });
        paths = [...diffFilePaths(diff)];
      }
      if (paths.length === 0) {
        throw new Error(
          `Pass file paths or have local changes: \`${BRAND.cliCommand} graph src/foo.ts\``,
        );
      }
      const root = await gitRoot();
      const files = root === undefined ? [] : readFileSnapshots(root, paths);
      const result = await api.cliGraphImpact({
        installationId: scope.installationId,
        repoId: scope.repoId,
        paths,
        ...(files.length === 0 ? {} : { files }),
      });
      if (json) {
        printJson(result);
      } else if (!result.indexed) {
        print("Repository code graph is not indexed yet. Enable and re-index it first.");
      } else {
        print(result.context || "No graph connections found for the specified files.");
      }
      return 0;
    }

    case "pr": {
      const action = parsePrAction(parsed.positionals[0]);
      const prNumber = Number(parsed.positionals[1]);
      if (action === undefined || !Number.isInteger(prNumber) || prNumber <= 0) {
        throw new Error(
          `Usage: \`${BRAND.cliCommand} pr <review|summary|release-notes|compliance> <number> [--full]\``,
        );
      }
      const auth = requireAuth(serverOverride);
      const api = createApi(auth.serverUrl, undefined, auth.token);
      const scope = await resolveScope(
        api,
        stringFlag(parsed, "repo"),
        stringFlag(parsed, "installation"),
      );
      if (scope.repoId === undefined) {
        throw new Error("Could not resolve repository. Pass --repo owner/name.");
      }
      const result = await api.cliTriggerPr({
        installationId: scope.installationId,
        repoId: scope.repoId,
        prNumber,
        action,
        full: boolFlag(parsed, "full"),
      });
      if (json) {
        printJson(result);
      } else {
        print(`Queued ${result.action} on PR #${result.prNumber}.`);
      }
      return 0;
    }

    case "repos": {
      const auth = requireAuth(serverOverride);
      const api = createApi(auth.serverUrl, undefined, auth.token);
      const sub = parsed.positionals[0] ?? "list";
      const scope = await resolveScope(
        api,
        parsed.positionals[1] ?? stringFlag(parsed, "repo"),
        stringFlag(parsed, "installation"),
      );
      if (sub === "list") {
        const repos = await api.repositories(scope.installationId);
        if (json) {
          printJson(repos);
        } else {
          for (const repo of repos) {
            const flag = repo.enabled ? "[on] " : "[off]";
            print(`${flag} ${repo.owner}/${repo.name} (${repo.defaultBranch})`);
          }
        }
        return 0;
      }
      if (scope.repoId === undefined) {
        throw new Error("Specify a repository (owner/repo) or run inside a synced git repo.");
      }
      if (sub === "enable" || sub === "disable") {
        await api.setRepositoryEnabled(scope.installationId, scope.repoId, sub === "enable");
        print(`${sub === "enable" ? "Enabled" : "Disabled"} repository #${scope.repoId}.`);
        return 0;
      }
      if (sub === "reindex") {
        const res = await api.reindex(scope.installationId, scope.repoId);
        if (json) {
          printJson(res);
        } else {
          print(`Queued re-index at ${res.sha.slice(0, 7)}.`);
        }
        return 0;
      }
      throw new Error(`Unknown repos action "${sub}". Use list, enable, disable, or reindex.`);
    }

    default:
      throw new Error(`Unknown command "${parsed.command}". Run \`${BRAND.cliCommand} --help\`.`);
  }
};
