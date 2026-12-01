import { truncate } from "@cucabot/core";
import type {
  Checkout,
  CheckoutTarget,
  GitHubClient,
  PullRequest,
  RepoCoordinates,
} from "@cucabot/github";
import type { Llm } from "@cucabot/llm";
import { Effect, Option, Schema } from "effect";

export const BUNDLE_BRANCH = "cucabot/dependency-bundle";
const DEPENDENCY_BOTS = new Set(["dependabot[bot]", "renovate[bot]"]);

export interface DependencyBump {
  readonly number: number;
  readonly name: string;
  readonly from: string;
  readonly to: string;
  readonly major: boolean;
}

const BUMP = /bump\s+(\S+)\s+from\s+v?(\S+)\s+to\s+v?(\S+)/i;

const majorOf = (version: string) => Number.parseInt(version.split(".")[0] ?? "", 10);

/** Pure: parses a Dependabot/Renovate PR title into a version bump. */
export const parseBump = (number: number, title: string): Option.Option<DependencyBump> => {
  const match = BUMP.exec(title);
  if (match === null) {
    return Option.none();
  }
  const [, name = "", from = "", to = ""] = match;
  const major =
    Number.isFinite(majorOf(from)) && Number.isFinite(majorOf(to)) && majorOf(to) > majorOf(from);
  return Option.some({ number, name, from, to, major });
};

export const isDependencyPull = (pull: PullRequest): boolean =>
  DEPENDENCY_BOTS.has(pull.user.login) && pull.head.ref !== BUNDLE_BRANCH;

const BundleNotes = Schema.Struct({
  summary: Schema.String,
  breakingChanges: Schema.Array(Schema.String),
});

export interface BundleInput {
  readonly checkout: Checkout["Service"];
  readonly target: CheckoutTarget;
  readonly client: GitHubClient;
  readonly coordinates: RepoCoordinates;
  readonly defaultBranch: string;
  readonly llm: Llm;
}

export type BundleOutcome =
  | { readonly _tag: "Skipped"; readonly reason: string }
  | {
      readonly _tag: "Bundled";
      readonly pullNumber: number | null;
      readonly merged: ReadonlyArray<number>;
      readonly conflicts: ReadonlyArray<number>;
    };

/** Pure: PR body for the weekly bundle. */
export const renderBundleBody = (
  bumps: ReadonlyArray<DependencyBump>,
  merged: ReadonlyArray<number>,
  conflicts: ReadonlyArray<number>,
  notes: typeof BundleNotes.Type,
): string =>
  [
    "## Weekly dependency bundle",
    notes.summary,
    "| Package | From | To | PR | |",
    "| --- | --- | --- | --- | --- |",
    ...bumps
      .filter((bump) => merged.includes(bump.number))
      .map(
        (bump) =>
          `| \`${bump.name}\` | ${bump.from} | ${bump.to} | #${bump.number} | ${bump.major ? "⚠️ major" : ""} |`,
      ),
    notes.breakingChanges.length === 0
      ? ""
      : `### ⚠️ Possible breaking changes\n${notes.breakingChanges.map((change) => `- ${change}`).join("\n")}`,
    conflicts.length === 0
      ? ""
      : `### Not included (merge conflicts)\n${conflicts.map((number) => `- #${number}`).join("\n")}`,
    `Merging this PR supersedes: ${merged.map((number) => `#${number}`).join(", ")}`,
  ]
    .filter((section) => section !== "")
    .join("\n\n");

/** Consolidates open Dependabot/Renovate PRs into a single weekly PR. */
export const bundleDependencies = Effect.fn("bundleDependencies")(function* (input: BundleInput) {
  const pulls = (yield* input.client.listOpenPulls(input.coordinates)).filter(isDependencyPull);
  if (pulls.length < 2) {
    return {
      _tag: "Skipped",
      reason: "fewer than two dependency PRs are open",
    } satisfies BundleOutcome;
  }
  const { checkout, target } = input;
  const git = (args: ReadonlyArray<string>, allowFailure = false) =>
    checkout.git(target, args, { authenticated: true, allowFailure });

  const { merged, conflicts } = yield* checkout.withRepository(target, () =>
    Effect.gen(function* () {
      yield* git(["fetch", "--quiet", "--unshallow", "--filter=blob:none", "origin"], true);
      yield* git(["fetch", "--quiet", "--filter=blob:none", "origin", input.defaultBranch]);
      yield* git(["checkout", "--quiet", "--force", "-B", BUNDLE_BRANCH, "FETCH_HEAD"]);
      const results = yield* Effect.forEach(pulls, (pull) =>
        Effect.gen(function* () {
          yield* git([
            "fetch",
            "--quiet",
            "--filter=blob:none",
            "origin",
            `pull/${pull.number}/head`,
          ]);
          const merge = yield* git(
            [
              "merge",
              "--no-edit",
              "--no-ff",
              "-m",
              `Bundle #${pull.number}: ${pull.title}`,
              "FETCH_HEAD",
            ],
            true,
          );
          if (merge.exitCode !== 0) {
            yield* git(["merge", "--abort"], true);
            return { number: pull.number, ok: false };
          }
          return { number: pull.number, ok: true };
        }),
      );
      const mergedNumbers = results.filter((result) => result.ok).map((result) => result.number);
      if (mergedNumbers.length > 0) {
        yield* git(["push", "--quiet", "--force", "origin", `HEAD:refs/heads/${BUNDLE_BRANCH}`]);
      }
      return {
        merged: mergedNumbers,
        conflicts: results.filter((result) => !result.ok).map((result) => result.number),
      };
    }),
  );

  if (merged.length === 0) {
    return { _tag: "Skipped", reason: "every dependency PR conflicted" } satisfies BundleOutcome;
  }
  const bumps = pulls.flatMap((pull) => Option.toArray(parseBump(pull.number, pull.title)));
  const included = pulls.filter((pull) => merged.includes(pull.number));
  const notes = yield* input.llm
    .generateObject({
      name: "dependency_bundle_notes",
      schema: BundleNotes,
      system:
        "Summarise dependency upgrades for reviewers and flag likely breaking changes from the release notes.",
      prompt: truncate(
        included.map((pull) => `## ${pull.title}\n${pull.body ?? ""}`).join("\n\n"),
        60_000,
      ),
    })
    .pipe(
      Effect.orElseSucceed(() => ({
        summary: `Bundles ${merged.length} dependency updates.`,
        breakingChanges: [],
      })),
    );
  const body = renderBundleBody(bumps, merged, conflicts, notes);
  const existing = (yield* input.client.listOpenPulls(input.coordinates)).find(
    (pull) => pull.head.ref === BUNDLE_BRANCH,
  );
  if (existing !== undefined) {
    yield* input.client.createIssueComment(
      input.coordinates,
      existing.number,
      `Bundle refreshed.\n\n${body}`,
    );
    return {
      _tag: "Bundled",
      pullNumber: existing.number,
      merged,
      conflicts,
    } satisfies BundleOutcome;
  }
  const created = yield* input.client.createPull(input.coordinates, {
    title: `chore(deps): weekly dependency bundle (${merged.length} updates)`,
    head: BUNDLE_BRANCH,
    base: input.defaultBranch,
    body,
  });
  return { _tag: "Bundled", pullNumber: created.number, merged, conflicts } satisfies BundleOutcome;
});
