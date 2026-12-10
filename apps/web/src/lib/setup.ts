import type { RepositoryView } from "@cucabot/contract";

export type StepPath = "/$installationId/models" | "/$installationId/repositories";

export interface SetupStep {
  readonly title: string;
  readonly hint: string;
  readonly done: boolean;
  readonly to?: StepPath;
  readonly action?: string;
}

/** Pure: the first-run steps, in order. */
export const setupSteps = (input: {
  readonly credentials: number;
  readonly repositories: ReadonlyArray<Pick<RepositoryView, "enabled">>;
  readonly reviewed: boolean;
}): ReadonlyArray<SetupStep> => [
  {
    title: "Install the GitHub App",
    hint: "cucabot can see this account's repositories.",
    done: true,
  },
  {
    title: "Connect a model",
    hint: "Add an API key or sign in with a provider account. A server-wide CUCABOT_MODEL also works.",
    done: input.credentials > 0,
    to: "/$installationId/models",
    action: "Connect",
  },
  {
    title: "Enable a repository",
    hint: "Reviews only run on enabled repositories.",
    done: input.repositories.some((repository) => repository.enabled),
    to: "/$installationId/repositories",
    action: "Choose",
  },
  {
    title: "Get the first review",
    hint: "Open a pull request, or dry-run a past one from Repositories without posting to GitHub.",
    done: input.reviewed,
    to: "/$installationId/repositories",
    action: "Dry run",
  },
];
