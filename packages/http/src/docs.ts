import { AppConfig } from "@cucabot/config";
import {
  buildAgentDocsJson,
  DOC_TOPIC_IDS,
  getDocTopic,
  renderLlmsFullTxt,
  renderLlmsTxt,
  renderSkillMarkdown,
} from "@cucabot/contract";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

const TopicParams = Schema.Struct({ topic: Schema.String });

const CACHE_HEADERS: Readonly<Record<string, string>> = {
  "cache-control": "public, max-age=300",
};

const NEGOTIATED_HEADERS: Readonly<Record<string, string>> = {
  ...CACHE_HEADERS,
  vary: "Accept",
};

const textResponse = (
  body: string,
  contentType: string,
  status = 200,
  headers: Readonly<Record<string, string>> = CACHE_HEADERS,
) =>
  HttpServerResponse.text(body, {
    status,
    headers: { ...headers, "content-type": contentType },
  });

const wantsJson = (request: HttpServerRequest.HttpServerRequest, formatParam: string | null) => {
  if (formatParam === "json") {
    return true;
  }
  if (formatParam === "markdown" || formatParam === "md" || formatParam === "text") {
    return false;
  }
  const accept = request.headers["accept"] ?? "";
  return accept.includes("application/json") && !accept.includes("text/markdown");
};

/** Public, unauthenticated agent-friendly documentation routes under `/api/docs`. */
export const DocsRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const appConfig = yield* AppConfig;
    const serverUrl = appConfig.publicUrl.replace(/\/+$/, "");

    yield* router.add(
      "GET",
      "/api/docs",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = new URL(request.url, serverUrl);
        const topicParam = url.searchParams.get("topic")?.trim();
        const asJson = wantsJson(request, url.searchParams.get("format")?.trim() ?? null);

        if (topicParam !== undefined && topicParam !== "" && topicParam.toLowerCase() !== "all") {
          const topic = getDocTopic(topicParam, { serverUrl });
          if (topic === undefined) {
            return HttpServerResponse.jsonUnsafe(
              { error: `Unknown docs topic "${topicParam}"`, topics: DOC_TOPIC_IDS },
              { status: 404, headers: NEGOTIATED_HEADERS },
            );
          }
          return asJson
            ? HttpServerResponse.jsonUnsafe(topic, { status: 200, headers: NEGOTIATED_HEADERS })
            : textResponse(
                `${topic.markdown}\n`,
                "text/markdown; charset=utf-8",
                200,
                NEGOTIATED_HEADERS,
              );
        }

        return asJson
          ? HttpServerResponse.jsonUnsafe(buildAgentDocsJson({ serverUrl }), {
              status: 200,
              headers: NEGOTIATED_HEADERS,
            })
          : textResponse(
              renderLlmsFullTxt({ serverUrl }),
              "text/markdown; charset=utf-8",
              200,
              NEGOTIATED_HEADERS,
            );
      }),
    );

    yield* router.add(
      "GET",
      "/api/docs/llms.txt",
      Effect.succeed(textResponse(renderLlmsTxt({ serverUrl }), "text/plain; charset=utf-8")),
    );

    yield* router.add(
      "GET",
      "/api/docs/llms-full.txt",
      Effect.succeed(
        textResponse(renderLlmsFullTxt({ serverUrl }), "text/markdown; charset=utf-8"),
      ),
    );

    yield* router.add(
      "GET",
      "/api/docs/skill.md",
      Effect.succeed(
        textResponse(renderSkillMarkdown({ serverUrl }), "text/markdown; charset=utf-8"),
      ),
    );

    yield* router.add(
      "GET",
      "/api/docs/:topic",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const params = yield* HttpRouter.schemaPathParams(TopicParams);
        const raw = params.topic.trim();
        const isJsonExt = raw.toLowerCase().endsWith(".json");
        const isMdExt = raw.toLowerCase().endsWith(".md");
        const topicId = isJsonExt ? raw.slice(0, -5) : isMdExt ? raw.slice(0, -3) : raw;
        const headers = isJsonExt || isMdExt ? CACHE_HEADERS : NEGOTIATED_HEADERS;
        const topic = getDocTopic(topicId, { serverUrl });
        if (topic === undefined) {
          return HttpServerResponse.jsonUnsafe(
            { error: `Unknown docs topic "${topicId}"`, topics: DOC_TOPIC_IDS },
            { status: 404, headers },
          );
        }
        const url = new URL(request.url, serverUrl);
        const asJson =
          isJsonExt || (!isMdExt && wantsJson(request, url.searchParams.get("format")));
        return asJson
          ? HttpServerResponse.jsonUnsafe(topic, { status: 200, headers })
          : textResponse(`${topic.markdown}\n`, "text/markdown; charset=utf-8", 200, headers);
      }).pipe(
        Effect.catch(() =>
          Effect.succeed(
            HttpServerResponse.jsonUnsafe({ error: "Invalid docs topic" }, { status: 400 }),
          ),
        ),
      ),
    );
  }),
);
