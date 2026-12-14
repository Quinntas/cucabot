import { agentInstructionCandidates, type CliFileSnapshot } from "@cucabot/contract";
import { Option } from "effect";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

export interface GitRemoteRepo {
  readonly owner: string;
  readonly repo: string;
}

const HTTPS_REMOTE = /github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i;

/** Pure: extracts `owner` and `repo` from a GitHub HTTPS or SSH remote URL. */
export const parseGitHubRemote = (url: string): Option.Option<GitRemoteRepo> => {
  const match = HTTPS_REMOTE.exec(url.trim());
  if (match?.[1] === undefined || match[2] === undefined) {
    return Option.none();
  }
  return Option.some({ owner: match[1], repo: match[2] });
};

/** Pure: extracts `b/<path>` paths from a unified git diff. */
export const diffFilePaths = (diff: string): ReadonlyArray<string> => {
  const paths = new Set<string>();
  for (const line of diff.split("\n")) {
    const match = /^diff --git a\/.+ b\/(.+)$/.exec(line.trimEnd());
    if (match?.[1] !== undefined) {
      paths.add(match[1]);
    }
  }
  return [...paths];
};

const runGit = async (
  args: ReadonlyArray<string>,
  cwd = process.cwd(),
): Promise<{ readonly ok: boolean; readonly stdout: string; readonly stderr: string }> => {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { ok: code === 0, stdout, stderr };
};

export const gitRoot = async (cwd = process.cwd()): Promise<string | undefined> => {
  const result = await runGit(["rev-parse", "--show-toplevel"], cwd);
  return result.ok ? result.stdout.trim() : undefined;
};

export const detectOriginRepo = async (
  cwd = process.cwd(),
): Promise<Option.Option<GitRemoteRepo>> => {
  const result = await runGit(["remote", "get-url", "origin"], cwd);
  return result.ok ? parseGitHubRemote(result.stdout) : Option.none();
};

export const currentBranch = async (cwd = process.cwd()): Promise<string | undefined> => {
  const result = await runGit(["rev-parse", "--abbrev-ref", "HEAD"], cwd);
  return result.ok ? result.stdout.trim() : undefined;
};

export interface DiffOptions {
  readonly staged?: boolean;
  readonly branch?: string;
  readonly file?: string;
}

const COMMIT_SHA = /^[0-9a-f]{40,64}$/i;

/** Resolves a user-supplied branch/ref to a verified commit SHA with option parsing disabled. */
export const resolveCommitRef = async (ref: string, cwd = process.cwd()): Promise<string> => {
  const trimmed = ref.trim();
  if (trimmed === "" || trimmed.startsWith("-") || /[\0\r\n]/.test(trimmed)) {
    throw new Error(`Invalid git ref: ${ref}`);
  }
  const resolved = await runGit(
    ["rev-parse", "--verify", "--end-of-options", `${trimmed}^{commit}`],
    cwd,
  );
  const sha = resolved.stdout.trim();
  if (!resolved.ok || !COMMIT_SHA.test(sha)) {
    throw new Error(resolved.stderr.trim() || `Unknown git ref: ${ref}`);
  }
  return sha;
};

/** Collects a unified diff from a patch file, branch comparison, staged changes, or working tree. */
export const collectDiff = async (
  options: DiffOptions,
  cwd = process.cwd(),
): Promise<{ readonly diff: string; readonly label: string }> => {
  if (options.file !== undefined) {
    const full = resolve(cwd, options.file);
    return { diff: readFileSync(full, "utf8"), label: `patch ${options.file}` };
  }
  if (options.branch !== undefined) {
    const targetSha = await resolveCommitRef(options.branch, cwd);
    const mergeBase = await runGit(["merge-base", targetSha, "HEAD"], cwd);
    const base =
      mergeBase.ok && COMMIT_SHA.test(mergeBase.stdout.trim())
        ? mergeBase.stdout.trim()
        : targetSha;
    const diff = await runGit(["diff", "--no-color", "--unified=3", base, "--"], cwd);
    if (!diff.ok) {
      throw new Error(diff.stderr.trim() || `git diff against ${options.branch} failed`);
    }
    return { diff: diff.stdout, label: `branch vs ${options.branch}` };
  }
  if (options.staged === true) {
    const diff = await runGit(["diff", "--cached", "--no-color", "--unified=3"], cwd);
    if (!diff.ok) {
      throw new Error(diff.stderr.trim() || "git diff --cached failed");
    }
    return { diff: diff.stdout, label: "staged changes" };
  }
  const headDiff = await runGit(["diff", "HEAD", "--no-color", "--unified=3"], cwd);
  if (headDiff.ok) {
    return { diff: headDiff.stdout, label: "uncommitted changes" };
  }
  const unstaged = await runGit(["diff", "--no-color", "--unified=3"], cwd);
  if (!unstaged.ok) {
    throw new Error(unstaged.stderr.trim() || "Not inside a git repository");
  }
  return { diff: unstaged.stdout, label: "working tree changes" };
};

const MAX_FILE_BYTES = 100_000;
const MAX_SNAPSHOT_FILES = 30;
const WINDOWS_DRIVE_PREFIX = /^[a-zA-Z]:/;

/** Pure: true when `rel` is a non-empty repository-relative path without parent traversal or `.git`. */
export const isSafeRepoRelativePath = (rel: string): boolean => {
  if (rel === "" || rel.includes("\0") || isAbsolute(rel) || WINDOWS_DRIVE_PREFIX.test(rel)) {
    return false;
  }
  if (rel.startsWith("/") || rel.startsWith("\\")) {
    return false;
  }
  const segments = rel.split(/[\\/]+/);
  return !segments.some((segment) => segment === ".." || segment.toLowerCase() === ".git");
};

/** Excludes paths ignored by git (e.g. `.env` secrets) before reading local snapshots. */
export const filterUnignoredPaths = async (
  root: string,
  paths: ReadonlyArray<string>,
): Promise<ReadonlyArray<string>> => {
  const realRoot = realpathSync(root);
  const candidates = paths.filter((path) => {
    const target = resolveInsideRepo(root, path);
    // Only send direct paths. An alias can point to ignored files or Git metadata.
    return target !== undefined && relative(realRoot, target).split(sep).join("/") === path;
  });
  if (candidates.length === 0) {
    return [];
  }
  const proc = Bun.spawn(["git", "check-ignore", "--stdin", "-z"], {
    cwd: root,
    stdin: new TextEncoder().encode(`${candidates.join("\0")}\0`),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  // git check-ignore exits 0 when one or more paths are ignored, 1 when none are ignored.
  if (code !== 0 && code !== 1) {
    return [];
  }
  const ignored = new Set(stdout.split("\0").filter((entry) => entry !== ""));
  return candidates.filter((path) => !ignored.has(path));
};

/**
 * Resolves a repository-relative path and verifies its real (symlink-resolved)
 * target stays inside `root`. Returns `undefined` if invalid, missing, or escaping `root`.
 */
export const resolveInsideRepo = (root: string, rel: string): string | undefined => {
  if (!isSafeRepoRelativePath(rel)) {
    return undefined;
  }
  const abs = resolve(root, rel);
  if (!existsSync(abs)) {
    return undefined;
  }
  try {
    const realRoot = realpathSync(root);
    const realTarget = realpathSync(abs);
    const relFromRoot = relative(realRoot, realTarget);
    if (
      relFromRoot === "" ||
      relFromRoot === ".." ||
      relFromRoot.startsWith("../") ||
      relFromRoot.startsWith("..\\") ||
      isAbsolute(relFromRoot)
    ) {
      return undefined;
    }
    return realTarget;
  } catch {
    return undefined;
  }
};

/** Validates that caller-supplied paths are repo-relative and do not resolve outside `root`. */
export const assertRepoRelativePaths = (
  root: string | undefined,
  paths: ReadonlyArray<string>,
): void => {
  for (const rel of paths) {
    if (!isSafeRepoRelativePath(rel)) {
      throw new Error(`Path must be relative to the repository root: ${rel}`);
    }
    if (root !== undefined) {
      const abs = resolve(root, rel);
      let entryExists = false;
      try {
        lstatSync(abs);
        entryExists = true;
      } catch {
        entryExists = false;
      }
      if (entryExists && resolveInsideRepo(root, rel) === undefined) {
        throw new Error(`Path resolves outside the repository root: ${rel}`);
      }
    }
  }
};

/** Reads bounded snapshots of local changed files so the server's code graph can inspect them. */
export const readFileSnapshots = (
  root: string,
  paths: ReadonlyArray<string>,
): ReadonlyArray<CliFileSnapshot> => {
  const snapshots: Array<CliFileSnapshot> = [];
  for (const rel of paths.slice(0, MAX_SNAPSHOT_FILES)) {
    const target = resolveInsideRepo(root, rel);
    if (target === undefined) {
      continue;
    }
    try {
      const info = statSync(target);
      if (!info.isFile() || info.size > MAX_FILE_BYTES) {
        continue;
      }
      snapshots.push({ path: rel, content: readFileSync(target, "utf8") });
    } catch {
      // Skip unreadable or binary files.
    }
  }
  return snapshots;
};

/**
 * Collects `REVIEW.md` and other AI tools' instruction files (`AGENTS.md`, `CLAUDE.md`, …)
 * from the repo root and ancestor directories of changed paths. The server decides
 * which ones apply.
 */
export const readLocalInstructionFiles = (
  root: string,
  changedPaths: ReadonlyArray<string>,
  agentInstructions = true,
): ReadonlyArray<CliFileSnapshot> => {
  const candidates = new Set<string>([
    "REVIEW.md",
    ...(agentInstructions
      ? agentInstructionCandidates(changedPaths.filter(isSafeRepoRelativePath))
      : []),
  ]);
  for (const path of changedPaths) {
    if (!isSafeRepoRelativePath(path)) {
      continue;
    }
    const parts = path.split(/[\\/]+/);
    for (let i = 1; i < parts.length; i += 1) {
      candidates.add(`${parts.slice(0, i).join("/")}/REVIEW.md`);
    }
  }
  const files: Array<CliFileSnapshot> = [];
  for (const rel of candidates) {
    const target = resolveInsideRepo(root, rel);
    if (target === undefined) {
      continue;
    }
    try {
      const info = statSync(target);
      if (info.isFile() && info.size <= MAX_FILE_BYTES) {
        files.push({ path: rel, content: readFileSync(target, "utf8") });
      }
    } catch {
      // Skip unreadable files.
    }
  }
  return files;
};
