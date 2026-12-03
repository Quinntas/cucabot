import { Effect, flow, Option, Redacted, Schedule, Schema } from "effect";
import {
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";
import { GitHubError } from "./errors.ts";

export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export interface RequestOptions {
  readonly method?: HttpMethod;
  readonly path: string;
  readonly query?: Readonly<Record<string, string | number | boolean | undefined>>;
  readonly body?: unknown;
  readonly accept?: string;
  readonly retry?: boolean;
}

export interface Rest {
  readonly request: (
    options: RequestOptions,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, GitHubError>;
  readonly json: <S extends Schema.Decoder<unknown>>(
    schema: S,
    options: RequestOptions,
  ) => Effect.Effect<S["Type"], GitHubError>;
  readonly text: (options: RequestOptions) => Effect.Effect<string, GitHubError>;
  readonly noContent: (options: RequestOptions) => Effect.Effect<void, GitHubError>;
  /** Fetches every page of an array endpoint (`per_page=100`), up to `maxItems`. */
  readonly paginate: <S extends Schema.Decoder<unknown>>(
    item: S,
    options: RequestOptions,
    maxItems?: number,
  ) => Effect.Effect<ReadonlyArray<S["Type"]>, GitHubError>;
}

const PAGE_SIZE = 100;

const toQuery = (query: RequestOptions["query"]): Record<string, string> =>
  Object.fromEntries(
    Object.entries(query ?? {}).flatMap(([key, value]) =>
      value === undefined ? [] : [[key, String(value)]],
    ),
  );

const errorMessage = (body: unknown, fallback: string): string => {
  const decoded = Schema.decodeUnknownOption(Schema.Struct({ message: Schema.String }))(body);
  return Option.match(decoded, { onNone: () => fallback, onSome: (value) => value.message });
};

const isTransient = (error: GitHubError): boolean =>
  error.status === undefined || error.status === 429 || error.status >= 500;

/**
 * Builds a REST client over Effect's HttpClient. `token` is evaluated per
 * request so installation tokens can be refreshed transparently.
 */
export const makeRest = (
  http: HttpClient.HttpClient,
  baseUrl: string,
  token: Effect.Effect<Redacted.Redacted, GitHubError>,
): Rest => {
  const client = http.pipe(
    HttpClient.mapRequest(
      flow(
        HttpClientRequest.prependUrl(baseUrl),
        HttpClientRequest.setHeaders({
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "cucabot",
        }),
      ),
    ),
  );

  const request = (options: RequestOptions) => {
    const method = options.method ?? "GET";
    const fail = (message: string, status?: number) =>
      new GitHubError({
        method,
        path: options.path,
        message,
        ...(status === undefined ? {} : { status }),
      });

    const attempt = Effect.gen(function* () {
      const bearer = yield* token;
      const base = HttpClientRequest.make(method)(options.path).pipe(
        HttpClientRequest.bearerToken(Redacted.value(bearer)),
        HttpClientRequest.setHeader("Accept", options.accept ?? "application/vnd.github+json"),
        HttpClientRequest.setUrlParams(toQuery(options.query)),
      );
      const withBody =
        options.body === undefined ? base : HttpClientRequest.bodyJsonUnsafe(base, options.body);
      const response = yield* client
        .execute(withBody)
        .pipe(Effect.mapError((error: HttpClientError.HttpClientError) => fail(error.message)));
      if (response.status >= 400) {
        const body = yield* response.json.pipe(Effect.orElseSucceed(() => null));
        return yield* fail(errorMessage(body, `HTTP ${response.status}`), response.status);
      }
      return response;
    });
    return options.retry === false
      ? attempt
      : attempt.pipe(
          Effect.retry({
            while: isTransient,
            schedule: Schedule.exponential("500 millis"),
            times: 3,
          }),
        );
  };

  const json = <S extends Schema.Decoder<unknown>>(schema: S, options: RequestOptions) =>
    request(options).pipe(
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.mapError((error) =>
        error instanceof GitHubError
          ? error
          : new GitHubError({
              method: options.method ?? "GET",
              path: options.path,
              message: `Unexpected response: ${error.message}`,
            }),
      ),
    );

  const text = (options: RequestOptions) =>
    request(options).pipe(
      Effect.flatMap((response) => response.text),
      Effect.mapError((error) =>
        error instanceof GitHubError
          ? error
          : new GitHubError({
              method: options.method ?? "GET",
              path: options.path,
              message: error.message,
            }),
      ),
    );

  const noContent = (options: RequestOptions) => request(options).pipe(Effect.asVoid);

  const paginate = <S extends Schema.Decoder<unknown>>(
    item: S,
    options: RequestOptions,
    maxItems = 3000,
  ): Effect.Effect<ReadonlyArray<S["Type"]>, GitHubError> => {
    const page = (number: number, acc: ReadonlyArray<S["Type"]>) =>
      json(Schema.Array(item), {
        ...options,
        query: { ...options.query, per_page: PAGE_SIZE, page: number },
      }).pipe(
        Effect.flatMap((items): Effect.Effect<ReadonlyArray<S["Type"]>, GitHubError> => {
          const all = [...acc, ...items];
          return items.length < PAGE_SIZE || all.length >= maxItems
            ? Effect.succeed(all.slice(0, maxItems))
            : page(number + 1, all);
        }),
      );
    return page(1, []);
  };

  return { request, json, text, noContent, paginate };
};
