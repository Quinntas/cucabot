import { type JobOf } from "@cucabot/jobs";
import { Effect } from "effect";

import { type RunReport, makeHandlerContext } from "./shared.ts";

/** Installation sync and code-graph indexing. */
export const makeRepositoryHandlers = Effect.gen(function* () {
  const { github, tenancy, graph, queue, repoContext, recorded } = yield* makeHandlerContext;

  const SyncInstallation = (job: JobOf<"SyncInstallation">) =>
    Effect.gen(function* () {
      const client = github.forInstallation(job.installationId);
      const repositories = yield* client.listInstallationRepositories();
      yield* tenancy.syncRepositories(
        job.installationId,
        repositories.map((repository) => ({
          id: repository.id,
          owner: repository.owner.login,
          name: repository.name,
          defaultBranch: repository.default_branch,
          private: repository.private,
        })),
      );
      const stored = yield* tenancy.listRepositories(job.installationId);
      const enabledIds = new Set(stored.filter((repo) => repo.enabled).map((repo) => repo.id));
      yield* Effect.forEach(
        repositories.filter((repository) => enabledIds.has(repository.id)),
        (repository) =>
          client
            .getBranchSha(
              { owner: repository.owner.login, repo: repository.name },
              repository.default_branch,
            )
            .pipe(
              Effect.flatMap((sha) =>
                queue.enqueue(
                  {
                    _tag: "IndexRepository",
                    installationId: job.installationId,
                    repoId: repository.id,
                    owner: repository.owner.login,
                    repo: repository.name,
                    sha,
                  },
                  { dedupeKey: `index:${repository.id}:${sha}` },
                ),
              ),
              Effect.catchTag("GitHubError", (error) =>
                Effect.logWarning(`Cannot index ${repository.full_name}: ${error.message}`),
              ),
            ),
        { discard: true, concurrency: 4 },
      );
    });

  const IndexRepository = (job: JobOf<"IndexRepository">) =>
    recorded(
      "index",
      job,
      Effect.gen(function* () {
        const context = yield* repoContext(job);
        if (!context.enabled) {
          return { status: "skipped", summary: "repository disabled" } satisfies RunReport;
        }
        const config = yield* context.config(job.sha);
        if (!config.codeGraph.enabled) {
          return { status: "skipped", summary: "code graph disabled" } satisfies RunReport;
        }
        const stats = yield* graph.index({
          target: { installationId: job.installationId, owner: job.owner, repo: job.repo },
          repoId: job.repoId,
          sha: job.sha,
          maxFileBytes: config.codeGraph.maxFileBytes,
          ...(job.changedPaths === undefined ? {} : { changedPaths: job.changedPaths }),
          ...(job.removedPaths === undefined ? {} : { removedPaths: job.removedPaths }),
        });
        yield* tenancy.markIndexed(job.repoId, job.sha, stats.unsupportedLanguages);
        return {
          summary: `${stats.parsed} files, ${stats.symbols} symbols, ${stats.edges} edges`,
          details: { ...stats, sha: job.sha },
        } satisfies RunReport;
      }),
    );

  return { SyncInstallation, IndexRepository };
});
