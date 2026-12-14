import { BRAND } from "@cucabot/contract";
import { Data, Option } from "effect";

export type Command = Data.TaggedEnum<{
  Review: { readonly full: boolean };
  Summary: {};
  ReleaseNotes: {};
  Compliance: {};
  Fix: { readonly instruction: string };
  Help: {};
  Ask: { readonly question: string };
  Remember: { readonly rule: string };
}>;

export const Command = Data.taggedEnum<Command>();

export const REREVIEW_CHECKBOX_LABEL = "🔁 re-review this PR";
export const REREVIEW_CHECKBOX_UNCHECKED = `- [ ] ${REREVIEW_CHECKBOX_LABEL}`;

const CHECKED_REREVIEW = /-\s*\[x\]\s*🔁\s*re-review this PR/i;

/** Pure: true when someone ticked the interactive re-review checkbox on a review comment. */
export const hasCheckedRereviewBox = (body: string): boolean => CHECKED_REREVIEW.test(body);

const escape = (value: string) => value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/**
 * Text after the bot trigger (`@slug` or a leading "slug,"), if present.
 * Always accepts `BRAND.botAlias` as an alias alongside the configured GitHub App slug.
 */
export const extractInvocation = (body: string, slug: string): Option.Option<string> => {
  const alias = BRAND.botAlias;
  const names =
    slug.toLowerCase() === alias.toLowerCase() ? [escape(slug)] : [escape(slug), escape(alias)];
  const group = `(?:${names.join("|")})`;
  const trigger = new RegExp(
    String.raw`(?:^|\s)@${group}\b[\s,:]*([\s\S]*)$|^\s*${group}\b[\s,:]*([\s\S]*)$`,
    "i",
  );
  const match = trigger.exec(body.trim());
  if (match === null) {
    return Option.none();
  }
  return Option.some((match[1] ?? match[2] ?? "").trim());
};

const RULES: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly build: (rest: string) => Command;
}> = [
  { pattern: /^full[\s-]+review\b/i, build: () => Command.Review({ full: true }) },
  {
    pattern:
      /^(?:(?:can|could|would) you |please )?(?:re-?)?review(?: this)?(?: pr| pull request)?\b/i,
    build: () => Command.Review({ full: false }),
  },
  { pattern: /^summar(?:y|ize|ise)\b/i, build: () => Command.Summary() },
  { pattern: /^release[\s-]+notes\b/i, build: () => Command.ReleaseNotes() },
  { pattern: /^(?:soc ?2 )?compliance\b/i, build: () => Command.Compliance() },
  {
    pattern: /^(?:apply (?:this |the )?fix|fix (?:this|it)|fix\b)[\s:,-]*/i,
    build: (rest) => Command.Fix({ instruction: rest }),
  },
  { pattern: /^remember(?: that)?\b[\s:,-]*/i, build: (rest) => Command.Remember({ rule: rest }) },
  { pattern: /^help\b/i, build: () => Command.Help() },
];

/** Pure: interprets a PR comment as a cucabot command. */
export const parseCommand = (body: string, slug: string): Option.Option<Command> =>
  Option.map(extractInvocation(body, slug), (text) => {
    const rule = RULES.find((candidate) => candidate.pattern.test(text));
    if (rule !== undefined) {
      return rule.build(text.replace(rule.pattern, "").trim());
    }
    return text === "" ? Command.Help() : Command.Ask({ question: text });
  });

export const helpText = (slug: string): string =>
  [
    `### ${BRAND.displayName} commands`,
    `| Command | What it does |`,
    `| --- | --- |`,
    `| \`@${slug} review\` | Review the changes since the last review |`,
    `| \`@${slug} full review\` | Review the whole pull request again |`,
    `| \`@${slug} summary\` | Regenerate the PR summary |`,
    `| \`@${slug} release notes\` | Draft release notes grouped into features, improvements and fixes |`,
    `| \`@${slug} compliance\` | Run a SOC 2 compliance scan of the diff |`,
    `| \`@${slug} fix this\` (reply to a review comment) | Commit a fix for that comment |`,
    `| \`@${slug} remember <rule>\` | Teach a team rule for future reviews (needs write access) |`,
    `| \`@${slug} <question>\` | Ask about this PR, the codebase or past decisions |`,
  ].join("\n");
