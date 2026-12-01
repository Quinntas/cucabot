import { AppConfig } from "@cucabot/config";
import { Context, Effect, FileSystem, Layer, Path, Redacted, Semaphore, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { GitError, type GitHubError } from "./errors.ts";
import { GitHubApp } from "./GitHubApp.ts";

export interface CheckoutTarget {
  readonly installationId: number;
  readonly owner: string;
  readonly repo: string;
}

export interface GitOptions {
  readonly authenticated?: boolean;
  readonly allowFailure?: boolean;
}

export interface GitResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

const BOT_IDENTITY = [
  "-c",
  "user.name=cucabot",
  "-c",
  "user.email=cucabot@users.noreply.github.com",
];

const authHeader = (token: Redacted.Redacted) =>
  `http.extraHeader=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${Redacted.value(token)}`).toString("base64")}`;

export class Checkout extends Context.Service<
  Checkout,
  {
    /** Directory holding the working copy for a repository. */
    directory(target: CheckoutTarget): string;
    /** Runs `use` while holding the repository lock, after making sure the clone exists. */
    withRepository<A, E, R>(
      target: CheckoutTarget,
      use: (directory: string) => Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E | GitError | GitHubError, R>;
    /** Runs a git command inside a working copy (optionally with installation credentials). */
    git(
      target: CheckoutTarget,
      args: ReadonlyArray<string>,
      options?: GitOptions,
    ): Effect.Effect<GitResult, GitError | GitHubError>;
    /** Shallow-fetches and checks out a commit; returns the working directory. */
    checkoutSha(target: CheckoutTarget, sha: string): Effect.Effect<string, GitError | GitHubError>;
    listFiles(target: CheckoutTarget): Effect.Effect<ReadonlyArray<string>, GitError | GitHubError>;
    readFile(target: CheckoutTarget, path: string): Effect.Effect<string, GitError>;
  }
>()("@cucabot/github/Checkout") {
  static readonly layer = Layer.effect(
    Checkout,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const github = yield* GitHubApp;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const locks = new Map<string, Semaphore.Semaphore>();

      const directory = (target: CheckoutTarget) =>
        path.resolve(config.cacheDir, "repos", target.owner, target.repo);

      const lockFor = (key: string) =>
        Effect.gen(function* () {
          const existing = locks.get(key);
          if (existing !== undefined) {
            return existing;
          }
          const created = yield* Semaphore.make(1);
          locks.set(key, created);
          return created;
        });

      const exec = (cwd: string, args: ReadonlyArray<string>, allowFailure: boolean) =>
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(
              ChildProcess.make("git", [...args], {
                cwd,
                extendEnv: true,
                env: { GIT_TERMINAL_PROMPT: "0" },
              }),
            );
            const [stdout, stderr, exitCode] = yield* Effect.all(
              [
                Stream.mkString(Stream.decodeText(handle.stdout)),
                Stream.mkString(Stream.decodeText(handle.stderr)),
                handle.exitCode,
              ],
              { concurrency: "unbounded" },
            );
            const result: GitResult = { stdout, stderr, exitCode: Number(exitCode) };
            if (result.exitCode !== 0 && !allowFailure) {
              return yield* new GitError({
                command: args.filter((arg) => !arg.startsWith("http.extraHeader")).join(" "),
                message: stderr.trim() || `exit code ${result.exitCode}`,
              });
            }
            return result;
          }),
        ).pipe(
          Effect.mapError((error) =>
            error instanceof GitError
              ? error
              : new GitError({ command: args[0] ?? "git", message: error.message }),
          ),
        );

      const ensureClone = Effect.fn("Checkout.ensureClone")(function* (target: CheckoutTarget) {
        const dir = directory(target);
        const initialized = yield* fs
          .exists(path.join(dir, ".git"))
          .pipe(Effect.orElseSucceed(() => false));
        if (!initialized) {
          yield* fs
            .makeDirectory(dir, { recursive: true })
            .pipe(
              Effect.mapError(
                (error) => new GitError({ command: "mkdir", message: error.message }),
              ),
            );
          yield* exec(dir, ["init", "--quiet"], false);
          yield* exec(
            dir,
            ["remote", "add", "origin", `https://github.com/${target.owner}/${target.repo}.git`],
            false,
          );
        }
        return dir;
      });

      const git = (target: CheckoutTarget, args: ReadonlyArray<string>, options: GitOptions = {}) =>
        Effect.gen(function* () {
          const dir = yield* ensureClone(target);
          const auth =
            options.authenticated === true
              ? ["-c", authHeader(yield* github.installationToken(target.installationId))]
              : [];
          return yield* exec(
            dir,
            [...auth, ...BOT_IDENTITY, ...args],
            options.allowFailure ?? false,
          );
        });

      const withRepository = <A, E, R>(
        target: CheckoutTarget,
        use: (directory: string) => Effect.Effect<A, E, R>,
      ) =>
        Effect.gen(function* () {
          const lock = yield* lockFor(`${target.owner}/${target.repo}`);
          return yield* Semaphore.withPermit(lock)(ensureClone(target).pipe(Effect.flatMap(use)));
        });

      const checkoutSha = (target: CheckoutTarget, sha: string) =>
        Effect.gen(function* () {
          yield* git(target, ["fetch", "--quiet", "--depth", "1", "origin", sha], {
            authenticated: true,
          });
          yield* git(target, ["checkout", "--quiet", "--force", "--detach", "FETCH_HEAD"]);
          yield* git(target, ["clean", "-fdq"]);
          return directory(target);
        });

      const listFiles = (target: CheckoutTarget) =>
        git(target, ["ls-files"]).pipe(
          Effect.map((result) => result.stdout.split("\n").filter((line) => line.length > 0)),
        );

      const readFile = (target: CheckoutTarget, file: string) =>
        fs
          .readFileString(path.join(directory(target), file))
          .pipe(
            Effect.mapError((error) => new GitError({ command: "read", message: error.message })),
          );

      return Checkout.of({ directory, withRepository, git, checkoutSha, listFiles, readFile });
    }),
  );
}
