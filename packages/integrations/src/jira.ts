import { Option } from "effect";

export interface JiraKey {
  readonly key: string;
  readonly bracketed: boolean;
  readonly source: "title" | "branch";
}

const BRACKETED = /[[(]([A-Za-z][A-Za-z0-9]+-\d+)[\])]/;
const LEADING = /^([A-Z][A-Z0-9]+-\d+)(?::|\s|$)/;
const BRANCH = /(?:^|[/_-])([A-Za-z][A-Za-z0-9]+-\d+)(?=$|[/_-])/;

/**
 * Pure: finds the Jira issue key, reading the PR title first and then the
 * branch name. Accepts `[ABC-123]`, `(ABC-123)`, `ABC-123 …` and `ABC-123: …`;
 * unbracketed keys must be uppercase. The first key wins.
 */
export const extractJiraKey = (title: string, branch: string): Option.Option<JiraKey> => {
  const trimmed = title.trim();
  const bracketed = BRACKETED.exec(trimmed);
  const leading = LEADING.exec(trimmed);
  const firstInTitle = [
    ...(bracketed === null
      ? []
      : [{ key: bracketed[1] ?? "", bracketed: true, index: bracketed.index }]),
    ...(leading === null ? [] : [{ key: leading[1] ?? "", bracketed: false, index: 0 }]),
  ].toSorted((left, right) => left.index - right.index)[0];
  if (firstInTitle !== undefined) {
    return Option.some({
      key: firstInTitle.key.toUpperCase(),
      bracketed: firstInTitle.bracketed,
      source: "title",
    });
  }
  const fromBranch = BRANCH.exec(branch);
  return fromBranch?.[1] === undefined
    ? Option.none()
    : Option.some({ key: fromBranch[1].toUpperCase(), bracketed: false, source: "branch" });
};

export type JiraValidation =
  | {
      readonly _tag: "Found";
      readonly key: string;
      readonly summary: string;
      readonly status: string;
      readonly url: string;
    }
  | { readonly _tag: "Missing"; readonly key: string; readonly reason: string };

/** Pure: only explicitly bracketed keys that are missing are flagged. */
export const jiraSection = (key: JiraKey, validation: JiraValidation): Option.Option<string> => {
  if (validation._tag === "Found") {
    return Option.some(
      `🎫 Jira [${validation.key}](${validation.url}) — ${validation.summary} (*${validation.status}*)`,
    );
  }
  return key.bracketed
    ? Option.some(
        `⚠️ Jira issue **${validation.key}** could not be validated: ${validation.reason}`,
      )
    : Option.none();
};
