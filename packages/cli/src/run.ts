import { createApi } from "@cucabot/client";
import {
  BRAND,
  CLI_ENV_API_KEY,
  CLI_ENV_API_URL,
  CLI_VERSION,
  type RepositoryView,
} from "@cucabot/contract";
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
import { renderCliDocs } from "./docs.ts";
import { formatReviewOutput, formatSecretLine } from "./format.ts";
import {
  collectDiff,
  currentBranch,
  detectOriginRepo,
  diffFilePaths,
  gitRoot,
  readFileSnapshots,
  readLocalInstructionFiles,
} from "./git.ts";
import { runBrowserLogin } from "./login.ts";
import { runMcpServer } from "./mcp.ts";

const print = (text: string) => process.stdout.write(`${text}\n`);
const printJson = (value: unknown) => process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
const formatCap = (used: number, max: number | null) =>
  max === null ? `${used}/∞` : `${used}/${max}`;

const requireAuth = (serverOverride?: string): ActiveAuth => {
  const auth = resolveAuth(serverOverride);
  if (Option.isNone(auth)) {
    throw new Error(
      `Not signed in. Run \`${BRAND.cliCommand} login --server <url>\` or set ${CLI_ENV_API_KEY}.`,
    );
  }
  return auth.value;
};

/** Pure: matches a repository by numeric ID, `owner/name`, or short `name` (case-insensitive). */
export const matchRepository = (
  repositories: ReadonlyArray<RepositoryView>,
  selector: string,
): Option.Option<RepositoryView> => {
  const trimmed = selector.trim();
  if (trimmed === "") {
    return Option.none();
  }
  const lower = trimmed.toLowerCase();
  const byId = /^\d+$/.test(trimmed)
    ? repositories.find((repo) => String(repo.id) === trimmed)
    : undefined;
  if (byId !== undefined) {
    return Option.some(byId);
  }
  const byFull = repositories.find((repo) => `${repo.owner}/${repo.name}`.toLowerCase() === lower);
  if (byFull !== undefined) {
    return Option.some(byFull);
  }
  const byName = repositories.filter((repo) => repo.name.toLowerCase() === lower);
  if (byName.length === 1 && byName[0] !== undefined) {
    return Option.some(byName[0]);
  }
  if (byName.length > 1) {
    throw new Error(
      `Multiple repositories named "${trimmed}" found (${byName.map((r) => `${r.owner}/${r.name}`).join(", ")}). Pass owner/name.`,
    );
  }
  return Option.none();
};

interface ResolvedScope {
  readonly installationId: number;
  readonly repoId: number | undefined;
  readonly repoLabel: string | undefined;
}

const resolveScope = async (
  api: ReturnType<typeof createApi>,
  repoFlag: string | undefined,
  installationFlag: string | undefined,
): Promise<ResolvedScope> => {
  const explicitInstallation =
    installationFlag !== undefined && !Number.isNaN(Number(installationFlag))
      ? Number(installationFlag)
      : undefined;

  if (repoFlag !== undefined && repoFlag.trim() !== "") {
    const target = repoFlag.trim();
    if (target.includes("/")) {
      const [owner = "", repo = ""] = target.split("/");
      const resolved = await api.cliResolveRepo({ owner, repo });
      return {
        installationId: resolved.installationId,
        repoId: resolved.repoId,
        repoLabel: `${resolved.owner}/${resolved.name}`,
      };
    }
    const installationIds =
      explicitInstallation !== undefined
        ? [explicitInstallation]
        : (await api.installations()).map((item) => item.id);
    const lists = await Promise.all(
      installationIds.map(async (instId) => ({
        instId,
        repos: await api.repositories(instId),
      })),
    );
    for (const { instId, repos } of lists) {
      const matched = matchRepository(repos, target);
      if (Option.isSome(matched)) {
        return {
          installationId: instId,
          repoId: matched.value.id,
          repoLabel: `${matched.value.owner}/${matched.value.name}`,
        };
      }
    }
    throw new Error(
      `Repository "${target}" not found. Run \`${BRAND.cliCommand} repos list\` to see available repositories.`,
    );
  }

  const detected = await detectOriginRepo();
  if (Option.isSome(detected)) {
    try {
      const resolved = await api.cliResolveRepo(detected.value);
      return {
        installationId: resolved.installationId,
        repoId: resolved.repoId,
        repoLabel: `${resolved.owner}/${resolved.name}`,
      };
    } catch {
      // Repo may not be synced yet; fall back to the user's first installation.
    }
  }
  if (explicitInstallation !== undefined) {
    return { installationId: explicitInstallation, repoId: undefined, repoLabel: undefined };
  }
  const installations = await api.installations();
  const [first] = installations;
  if (first === undefined) {
    throw new Error("No installations linked to your account. Open the dashboard and sync first.");
  }
  return { installationId: first.id, repoId: undefined, repoLabel: undefined };
};

const toggleRepositories = async (
  api: ReturnType<typeof createApi>,
  enabled: boolean,
  targets: ReadonlyArray<string>,
  installationFlag: string | undefined,
  json: boolean,
): Promise<number> => {
  const effectiveTargets = targets.length === 0 ? [undefined] : targets;
  const results = await Promise.all(
    effectiveTargets.map(async (target) => {
      const scope = await resolveScope(api, target, installationFlag);
      if (scope.repoId === undefined) {
        throw new Error(
          "Specify a repository (owner/repo, repo name, or ID) or run inside a synced git repo.",
        );
      }
      await api.setRepositoryEnabled(scope.installationId, scope.repoId, enabled);
      const repository = scope.repoLabel ?? `#${scope.repoId}`;
      return { id: scope.repoId, repository, enabled };
    }),
  );

  if (json) {
    printJson(results.length === 1 ? results[0] : results);
  } else {
    for (const item of results) {
      print(`${item.enabled ? "Enabled" : "Disabled"} ${item.repository} (#${item.id}).`);
    }
  }
  return 0;
};

/** Executes a CLI invocation and returns the desired process exit code. */
export const runCli = async (argv: ReadonlyArray<string>): Promise<number> => {
  const parsed = parseArgs(argv);
  const json = boolFlag(parsed, "json");
  const serverOverride = stringFlag(parsed, "server");

  if (boolFlag(parsed, "version")) {
    print(`${BRAND.cliCommand} ${CLI_VERSION}`);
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
        serverOverride ?? process.env[CLI_ENV_API_URL] ?? existing?.serverUrl ?? BRAND.url;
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
      const activeInstallationId = resolved?.installationId ?? installations[0]?.id;
      const billing =
        activeInstallationId !== undefined
          ? await api.billing(activeInstallationId).catch(() => undefined)
          : undefined;
      if (json) {
        printJson({
          authenticated: true,
          serverUrl: auth.value.serverUrl,
          source: auth.value.source,
          user: { name: me.name, email: me.email },
          installations,
          repository: resolved ?? null,
          billing: billing
            ? {
                billingMode: billing.billingMode,
                plan: billing.effectivePlan,
                status: billing.status,
                usage: billing.usage,
                limits: billing.limits,
              }
            : null,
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
        if (billing !== undefined) {
          const planSummary =
            billing.billingMode === "self_hosted"
              ? "self-hosted (unlimited)"
              : `${billing.effectivePlan} (${billing.status}) · reviews ${formatCap(billing.usage.reviewsUsed, billing.limits.reviewsPerMonth)} · agents ${formatCap(billing.usage.agentRunsUsed, billing.limits.agentRunsPerMonth)} · repos ${formatCap(billing.usage.enabledRepos, billing.limits.maxEnabledRepos)}`;
          print(`Plan:   ${planSummary}`);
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
      const scope = await resolveScope(
        api,
        stringFlag(parsed, "repo"),
        stringFlag(parsed, "installation"),
      );
      const label = stringFlag(parsed, "label") ?? "CI";
      const ttlRaw = stringFlag(parsed, "ttl");
      const ttlDays = ttlRaw === undefined ? 180 : Number(ttlRaw);
      const created = await api.createCliToken({
        label,
        ttlDays,
        kind: "ci",
        installationId: scope.installationId,
      });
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
      const changedPaths = diffFilePaths(diff);
      const files =
        root !== undefined && (boolFlag(parsed, "agent") || scope.repoId !== undefined)
          ? readFileSnapshots(root, changedPaths)
          : [];
      const instructionFiles =
        root !== undefined ? readLocalInstructionFiles(root, changedPaths) : [];
      const current = await currentBranch();
      const sensitivity = parseSensitivity(stringFlag(parsed, "sensitivity"));
      const result = await api.cliReview({
        installationId: scope.installationId,
        ...(scope.repoId === undefined ? {} : { repoId: scope.repoId }),
        diff,
        ...(files.length === 0 ? {} : { files }),
        ...(instructionFiles.length === 0 ? {} : { instructionFiles }),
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
      if (parsed.positionals[0] === "prompt") {
        const prNumber = Number(parsed.positionals[1]);
        if (!Number.isInteger(prNumber) || prNumber <= 0) {
          throw new Error(`Usage: \`${BRAND.cliCommand} pr prompt <number> [--repo owner/name]\``);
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
        const result = await api.cliPrPrompt({
          installationId: scope.installationId,
          repoId: scope.repoId,
          prNumber,
        });
        if (json) {
          printJson(result);
        } else if (result.prompt === null) {
          process.stderr.write(`No open findings on PR #${result.prNumber}.\n`);
          return 1;
        } else {
          // Prompt only on stdout so `claude "$(cucabot pr prompt 12)"` works.
          print(result.prompt);
        }
        return 0;
      }
      const action = parsePrAction(parsed.positionals[0]);
      const prNumber = Number(parsed.positionals[1]);
      if (action === undefined || !Number.isInteger(prNumber) || prNumber <= 0) {
        throw new Error(
          `Usage: \`${BRAND.cliCommand} pr <review|summary|release-notes|compliance|prompt> <number> [--full]\``,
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

    case "enable":
    case "disable": {
      const auth = requireAuth(serverOverride);
      const api = createApi(auth.serverUrl, undefined, auth.token);
      const repoFlag = stringFlag(parsed, "repo");
      const targets =
        parsed.positionals.length > 0
          ? parsed.positionals
          : repoFlag === undefined
            ? []
            : [repoFlag];
      return toggleRepositories(
        api,
        parsed.command === "enable",
        targets,
        stringFlag(parsed, "installation"),
        json,
      );
    }

    case "repos": {
      const auth = requireAuth(serverOverride);
      const api = createApi(auth.serverUrl, undefined, auth.token);
      const sub = parsed.positionals[0] ?? "list";
      const installationFlag = stringFlag(parsed, "installation");
      const repoFlag = stringFlag(parsed, "repo");

      if (sub === "enable" || sub === "disable") {
        const rest = parsed.positionals.slice(1);
        const targets = rest.length > 0 ? rest : repoFlag === undefined ? [] : [repoFlag];
        return toggleRepositories(api, sub === "enable", targets, installationFlag, json);
      }

      const scope = await resolveScope(api, parsed.positionals[1] ?? repoFlag, installationFlag);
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
        throw new Error(
          "Specify a repository (owner/repo, repo name, or ID) or run inside a synced git repo.",
        );
      }
      if (sub === "reindex") {
        const res = await api.reindex(scope.installationId, scope.repoId);
        if (json) {
          printJson(res);
        } else {
          print(
            `Queued re-index for ${scope.repoLabel ?? `#${scope.repoId}`} at ${res.sha.slice(0, 7)}.`,
          );
        }
        return 0;
      }
      throw new Error(`Unknown repos action "${sub}". Use list, enable, disable, or reindex.`);
    }

    case "docs": {
      const existing = Option.getOrUndefined(resolveAuth(serverOverride));
      const serverUrl =
        serverOverride ?? process.env[CLI_ENV_API_URL] ?? existing?.serverUrl ?? BRAND.url;
      const topic = parsed.positionals[0];
      print(
        renderCliDocs({
          ...(topic === undefined ? {} : { topic }),
          list: boolFlag(parsed, "list"),
          full: boolFlag(parsed, "full"),
          json,
          serverUrl,
        }),
      );
      return 0;
    }

    case "mcp":
      return runMcpServer(serverOverride);

    default:
      throw new Error(`Unknown command "${parsed.command}". Run \`${BRAND.cliCommand} --help\`.`);
  }
};
