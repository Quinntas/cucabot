import type { CliFileSnapshot } from "@cucabot/contract";
import { Option } from "effect";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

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
    const mergeBase = await runGit(["merge-base", options.branch, "HEAD"], cwd);
    const base = mergeBase.ok ? mergeBase.stdout.trim() : options.branch;
    const diff = await runGit(["diff", "--no-color", "--unified=3", base], cwd);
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

/** Reads bounded snapshots of local changed files so the server's code graph can inspect them. */
export const readFileSnapshots = (
  root: string,
  paths: ReadonlyArray<string>,
): ReadonlyArray<CliFileSnapshot> => {
  const snapshots: Array<CliFileSnapshot> = [];
  for (const rel of paths.slice(0, MAX_SNAPSHOT_FILES)) {
    const abs = resolve(root, rel);
    if (!existsSync(abs)) {
      continue;
    }
    try {
      const info = statSync(abs);
      if (!info.isFile() || info.size > MAX_FILE_BYTES) {
        continue;
      }
      snapshots.push({ path: rel, content: readFileSync(abs, "utf8") });
    } catch {
      // Skip unreadable or binary files.
    }
  }
  return snapshots;
};
