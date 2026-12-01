import { Option } from "effect";

const NOTION_URL =
  /https?:\/\/(?:www\.)?notion\.(?:so|site)\/(?:[^\s)\]]*?-)?([a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(?:[?#][^\s)\]]*)?/gi;

/** Normalizes a 32-char or dashed Notion UUID into standard dashed UUID format. */
export const normalizeNotionId = (raw: string): string => {
  const clean = raw.replaceAll("-", "").toLowerCase();
  if (clean.length !== 32) {
    return raw.trim();
  }
  return `${clean.slice(0, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}-${clean.slice(16, 20)}-${clean.slice(20)}`;
};

/** Pure: extracts unique linked Notion page IDs referenced in a PR description. */
export const extractNotionPageIds = (text: string): ReadonlyArray<string> => {
  const ids = new Set<string>();
  for (const match of text.matchAll(NOTION_URL)) {
    if (match[1] !== undefined) {
      ids.add(normalizeNotionId(match[1]));
    }
  }
  return [...ids];
};

export interface NotionSummaryPageInput {
  readonly databaseId: string;
  readonly repoFullName: string;
  readonly prNumber: number;
  readonly prTitle: string;
  readonly prUrl: string;
  readonly overview: string;
  readonly verdict?: string;
}

/** Pure: builds a Notion API `/v1/pages` payload for logging a PR summary to a database. */
export const buildNotionPagePayload = (input: NotionSummaryPageInput) => ({
  parent: { database_id: normalizeNotionId(input.databaseId) },
  properties: {
    Name: {
      title: [
        {
          text: {
            content: `[${input.repoFullName}#${input.prNumber}] ${input.prTitle}`.slice(0, 200),
          },
        },
      ],
    },
  },
  children: [
    {
      object: "block",
      type: "paragraph",
      paragraph: {
        rich_text: [
          {
            type: "text",
            text: {
              content: `${input.repoFullName} #${input.prNumber}`,
              link: { url: input.prUrl },
            },
          },
          ...(input.verdict === undefined
            ? []
            : [{ type: "text", text: { content: ` · ${input.verdict}` } }]),
        ],
      },
    },
    {
      object: "block",
      type: "paragraph",
      paragraph: {
        rich_text: [{ type: "text", text: { content: input.overview.slice(0, 1900) } }],
      },
    },
  ],
});

export interface NotionPageRef {
  readonly title: string;
  readonly url: string;
}

/** Pure: formats linked Notion pages for the PR review body. */
export const notionSection = (pages: ReadonlyArray<NotionPageRef>): Option.Option<string> =>
  pages.length === 0
    ? Option.none()
    : Option.some(`📝 Notion: ${pages.map((page) => `[${page.title}](${page.url})`).join(" · ")}`);
