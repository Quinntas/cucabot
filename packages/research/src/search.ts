/** Web search providers for review context (Brave, Tavily). */
import { Schema } from "effect";

export interface SearchResult {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
}

export const BraveResponse = Schema.Struct({
  web: Schema.optionalKey(
    Schema.Struct({
      results: Schema.Array(
        Schema.Struct({
          title: Schema.String,
          url: Schema.String,
          description: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
});

export const TavilyResponse = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      title: Schema.String,
      url: Schema.String,
      content: Schema.optionalKey(Schema.String),
    }),
  ),
});

const stripTags = (text: string) => text.replaceAll(/<[^>]+>/g, "");

/** Pure: Brave results in a common shape. */
export const fromBrave = (response: typeof BraveResponse.Type): ReadonlyArray<SearchResult> =>
  (response.web?.results ?? []).map((result) => ({
    title: stripTags(result.title),
    url: result.url,
    snippet: stripTags(result.description ?? ""),
  }));

/** Pure: Tavily results in a common shape. */
export const fromTavily = (response: typeof TavilyResponse.Type): ReadonlyArray<SearchResult> =>
  response.results.map((result) => ({
    title: result.title,
    url: result.url,
    snippet: result.content ?? "",
  }));

/** Pure: search results as prompt text. */
export const renderSearchResults = (results: ReadonlyArray<SearchResult>, limit = 5): string =>
  results
    .slice(0, limit)
    .map((result) => `- ${result.title} (${result.url})\n  ${result.snippet.slice(0, 400)}`)
    .join("\n");
