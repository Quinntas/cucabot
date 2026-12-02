import { BRAND } from "@cucabot/contract";
import { type GitHubClient, hasMarker, type RepoCoordinates, withMarker } from "@cucabot/github";
import { Effect } from "effect";

export const STATUS_MARKER = "status";

export type WorkingStatusKind =
  | "pr_open"
  | "pr_sync"
  | "review"
  | "summary"
  | "release_notes"
  | "compliance"
  | "answer"
  | "review_fix";

export interface WorkingStatusInput {
  readonly kind: WorkingStatusKind;
  readonly headSha?: string;
  readonly author?: string;
}

const shortSha = (sha: string | undefined): string =>
  sha === undefined || sha === "" ? "" : ` \`${sha.slice(0, 7)}\``;

const forAuthor = (author: string | undefined): string =>
  author === undefined || author === "" ? "" : ` for @${author}`;

/** Pure: immediate PR comment body letting the user know the bot is working. */
export const renderWorkingStatus = (input: WorkingStatusInput): string => {
  const name = `**${BRAND.displayName}**`;
  let line: string;
  switch (input.kind) {
    case "pr_open":
      line = `⏳ ${name} is reviewing${shortSha(input.headSha)} and generating a summary...`;
      break;
    case "pr_sync":
      line = `⏳ ${name} is reviewing the latest changes${shortSha(input.headSha)}...`;
      break;
    case "review":
      line = `⏳ ${name} is reviewing this pull request${shortSha(input.headSha)}${forAuthor(input.author)}...`;
      break;
    case "summary":
      line = `⏳ ${name} is generating a summary${shortSha(input.headSha)}${forAuthor(input.author)}...`;
      break;
    case "release_notes":
      line = `⏳ ${name} is drafting release notes${forAuthor(input.author)}...`;
      break;
    case "compliance":
      line = `⏳ ${name} is running a compliance scan${forAuthor(input.author)}...`;
      break;
    case "answer":
      line = `⏳ ${name} is looking into your question${forAuthor(input.author)}...`;
      break;
    case "review_fix":
      line = `⏳ ${name} is preparing a fix${forAuthor(input.author)}...`;
      break;
  }
  return withMarker(STATUS_MARKER, line);
};

/** Pure: replaces the working status with a concise notice (e.g. skip or configuration error). */
export const renderStatusNotice = (message: string): string => withMarker(STATUS_MARKER, message);

export type StatusClient = Pick<
  GitHubClient,
  "listIssueComments" | "createIssueComment" | "updateIssueComment" | "deleteIssueComment"
>;

const findStatusComments = (client: StatusClient, coordinates: RepoCoordinates, number: number) =>
  client
    .listIssueComments(coordinates, number)
    .pipe(
      Effect.map((comments) =>
        comments.filter((comment) => hasMarker(STATUS_MARKER, comment.body)),
      ),
    );

/**
 * Posts (or updates) a single sticky status comment on a PR so the user sees
 * immediate feedback without accumulating duplicate "working" comments.
 */
export const upsertStatusComment = (
  client: StatusClient,
  coordinates: RepoCoordinates,
  number: number,
  body: string,
) =>
  Effect.gen(function* () {
    const existing = yield* findStatusComments(client, coordinates, number).pipe(
      Effect.orElseSucceed(() => []),
    );
    const latest = existing.at(-1);
    if (latest !== undefined) {
      return yield* client.updateIssueComment(coordinates, latest.id, body);
    }
    return yield* client.createIssueComment(coordinates, number, body);
  });

/** Best-effort removal of any active status comment once the real response is posted. */
export const clearStatusComment = (
  client: StatusClient,
  coordinates: RepoCoordinates,
  number: number,
): Effect.Effect<void> =>
  findStatusComments(client, coordinates, number).pipe(
    Effect.flatMap((comments) =>
      Effect.forEach(
        comments,
        (comment) => client.deleteIssueComment(coordinates, comment.id).pipe(Effect.ignore),
        { discard: true },
      ),
    ),
    Effect.ignore,
  );
