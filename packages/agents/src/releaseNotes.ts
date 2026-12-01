import { truncate } from "@cucabot/core";
import type { GitHubClient, RepoCoordinates } from "@cucabot/github";
import { withMarker } from "@cucabot/github";
import type { Llm } from "@cucabot/llm";
import { Effect, Schema } from "effect";

export const ReleaseNotes = Schema.Struct({
  features: Schema.Array(Schema.String),
  improvements: Schema.Array(Schema.String),
  fixes: Schema.Array(Schema.String),
  breaking: Schema.Array(Schema.String),
});
export type ReleaseNotes = typeof ReleaseNotes.Type;

const section = (title: string, items: ReadonlyArray<string>) =>
  items.length === 0 ? "" : `### ${title}\n${items.map((item) => `- ${item}`).join("\n")}`;

/** Pure: markdown for release notes. */
export const renderReleaseNotes = (notes: ReleaseNotes): string =>
  withMarker(
    "release-notes",
    [
      "## Release notes",
      section("⚠️ Breaking changes", notes.breaking),
      section("✨ Features", notes.features),
      section("🛠 Improvements", notes.improvements),
      section("🐛 Bug Fixes", notes.fixes),
    ]
      .filter((part) => part !== "")
      .join("\n\n"),
  );

export interface ReleaseNotesInput {
  readonly client: GitHubClient;
  readonly coordinates: RepoCoordinates;
  readonly number: number;
  readonly llm: Llm;
}

/** Drafts user-facing release notes from a PR's commits and description. */
export const generateReleaseNotes = Effect.fn("generateReleaseNotes")(function* (
  input: ReleaseNotesInput,
) {
  const pull = yield* input.client.getPull(input.coordinates, input.number);
  const commits = yield* input.client.listPullCommits(input.coordinates, input.number);
  const notes = yield* input.llm.generateObject({
    name: "release_notes",
    schema: ReleaseNotes,
    system:
      "Write concise, user-facing release notes. Group into features, improvements, bug fixes and breaking changes. Skip chores, merges and internal refactors.",
    prompt: truncate(
      `# ${pull.title}\n${pull.body ?? ""}\n\n## Commits\n${commits
        .map((commit) => `- ${commit.commit.message.split("\n")[0] ?? ""}`)
        .join("\n")}`,
      60_000,
    ),
  });
  const body = renderReleaseNotes(notes);
  yield* input.client.createIssueComment(input.coordinates, input.number, body);
  return notes;
});
