import type { VaultError } from "@cucabot/auth";
import type { DbError } from "@cucabot/db";
import { Tenancy } from "@cucabot/tenancy";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { clickUpSection, type ClickUpValidation, extractClickUpTask } from "./clickup.ts";
import { extractJiraKey, jiraSection, type JiraValidation } from "./jira.ts";
import {
  buildNotionPagePayload,
  extractNotionPageIds,
  type NotionPageRef,
  notionSection,
} from "./notion.ts";

const JiraIssue = Schema.Struct({
  key: Schema.String,
  fields: Schema.Struct({
    summary: Schema.String,
    status: Schema.Struct({ name: Schema.String }),
  }),
});

const ClickUpTask = Schema.Struct({
  id: Schema.String,
  custom_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  name: Schema.String,
  url: Schema.String,
  status: Schema.optionalKey(Schema.Struct({ status: Schema.String })),
});

const NotionPage = Schema.Struct({
  url: Schema.String,
  properties: Schema.Record(
    Schema.String,
    Schema.Struct({
      type: Schema.optionalKey(Schema.String),
      title: Schema.optionalKey(Schema.Array(Schema.Struct({ plain_text: Schema.String }))),
    }),
  ),
});

const extractNotionTitle = (page: typeof NotionPage.Type): string => {
  for (const prop of Object.values(page.properties)) {
    if (prop.type === "title" && prop.title !== undefined && prop.title.length > 0) {
      return prop.title.map((chunk) => chunk.plain_text).join("");
    }
  }
  return "Notion page";
};

export class Integrations extends Context.Service<
  Integrations,
  {
    /** Returns the Jira key (if any) and the review-body section for it. */
    jiraCheck(
      installationId: number,
      title: string,
      branch: string,
      repoId?: number,
    ): Effect.Effect<
      { readonly key: Option.Option<string>; readonly section: Option.Option<string> },
      DbError | VaultError
    >;
    /** Validates any ClickUp task ID referenced in the PR title, description, or branch. */
    clickupCheck(
      installationId: number,
      title: string,
      branch: string,
      body: string,
      repoId?: number,
    ): Effect.Effect<Option.Option<string>, DbError | VaultError>;
    /** Resolves linked Notion pages in the PR body for review display. */
    notionCheck(
      installationId: number,
      body: string,
      repoId?: number,
    ): Effect.Effect<Option.Option<string>, DbError | VaultError>;
    /** Logs a PR summary into the configured Notion database; false when not configured. */
    syncNotionSummary(
      installationId: number,
      input: {
        readonly repoFullName: string;
        readonly prNumber: number;
        readonly prTitle: string;
        readonly prUrl: string;
        readonly overview: string;
        readonly verdict?: string;
      },
      repoId?: number,
    ): Effect.Effect<boolean, DbError | VaultError>;
    /** Posts a message to the installation/repo Slack incoming webhook; false when not configured. */
    postSlack(
      installationId: number,
      text: string,
      repoId?: number,
    ): Effect.Effect<boolean, DbError | VaultError>;
  }
>()("@cucabot/integrations/Integrations") {
  static readonly layerNoDeps = Layer.effect(
    Integrations,
    Effect.gen(function* () {
      const tenancy = yield* Tenancy;
      const http = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);

      const validateJira = (
        baseUrl: string,
        email: string,
        token: Redacted.Redacted,
        key: string,
      ) =>
        HttpClientRequest.get(
          `${baseUrl.replace(/\/$/, "")}/rest/api/3/issue/${encodeURIComponent(key)}`,
        ).pipe(
          HttpClientRequest.basicAuth(email, Redacted.value(token)),
          HttpClientRequest.setUrlParams({ fields: "summary,status" }),
          HttpClientRequest.acceptJson,
          http.execute,
          Effect.flatMap((response) => response.json),
          Effect.flatMap(Schema.decodeUnknownEffect(JiraIssue)),
          Effect.map((issue): JiraValidation => ({
            _tag: "Found",
            key: issue.key,
            summary: issue.fields.summary,
            status: issue.fields.status.name,
            url: `${baseUrl.replace(/\/$/, "")}/browse/${issue.key}`,
          })),
          Effect.catch((error) =>
            Effect.succeed<JiraValidation>({
              _tag: "Missing",
              key,
              reason: error.message.slice(0, 200),
            }),
          ),
        );

      const jiraCheck = Effect.fn("Integrations.jiraCheck")(function* (
        installationId: number,
        title: string,
        branch: string,
        repoId?: number,
      ) {
        const found = extractJiraKey(title, branch);
        if (Option.isNone(found)) {
          return { key: Option.none<string>(), section: Option.none<string>() };
        }
        const settings = yield* tenancy.effectiveSettings(installationId, repoId);
        const token = yield* tenancy.secret(installationId, "jira_token", repoId);
        if (settings.jira === undefined || Option.isNone(token)) {
          return { key: Option.some(found.value.key), section: Option.none<string>() };
        }
        const validation = yield* validateJira(
          settings.jira.baseUrl,
          settings.jira.email,
          token.value,
          found.value.key,
        );
        return { key: Option.some(found.value.key), section: jiraSection(found.value, validation) };
      });

      const clickupCheck = Effect.fn("Integrations.clickupCheck")(function* (
        installationId: number,
        title: string,
        branch: string,
        body: string,
        repoId?: number,
      ) {
        const settings = yield* tenancy.effectiveSettings(installationId, repoId);
        const token = yield* tenancy.secret(installationId, "clickup_token", repoId);
        if (Option.isNone(token)) {
          return Option.none<string>();
        }
        const found = extractClickUpTask(
          title,
          branch,
          body,
          settings.clickup?.customTaskIds === true,
        );
        if (Option.isNone(found)) {
          return Option.none<string>();
        }
        const params: Record<string, string> = {};
        if (found.value.isCustomId && settings.clickup?.workspaceId !== undefined) {
          params["custom_task_ids"] = "true";
          params["team_id"] = settings.clickup.workspaceId;
        }
        const validation = yield* HttpClientRequest.get(
          `https://api.clickup.com/api/v2/task/${encodeURIComponent(found.value.taskId)}`,
        ).pipe(
          HttpClientRequest.setHeader("Authorization", Redacted.value(token.value)),
          HttpClientRequest.setUrlParams(params),
          HttpClientRequest.acceptJson,
          http.execute,
          Effect.flatMap((response) => response.json),
          Effect.flatMap(Schema.decodeUnknownEffect(ClickUpTask)),
          Effect.map((task): ClickUpValidation => ({
            _tag: "Found",
            id: task.custom_id ?? task.id,
            name: task.name,
            status: task.status?.status ?? "open",
            url: task.url,
          })),
          Effect.catch((error) =>
            Effect.succeed<ClickUpValidation>({
              _tag: "Missing",
              id: found.value.taskId,
              reason: error.message.slice(0, 200),
            }),
          ),
        );
        return clickUpSection(found.value, validation);
      });

      const notionCheck = Effect.fn("Integrations.notionCheck")(function* (
        installationId: number,
        body: string,
        repoId?: number,
      ) {
        const ids = extractNotionPageIds(body).slice(0, 3);
        if (ids.length === 0) {
          return Option.none<string>();
        }
        const token = yield* tenancy.secret(installationId, "notion_token", repoId);
        if (Option.isNone(token)) {
          return Option.none<string>();
        }
        const pages = yield* Effect.forEach(
          ids,
          (id) =>
            HttpClientRequest.get(`https://api.notion.com/v1/pages/${encodeURIComponent(id)}`).pipe(
              HttpClientRequest.bearerToken(Redacted.value(token.value)),
              HttpClientRequest.setHeader("Notion-Version", "2022-06-28"),
              HttpClientRequest.acceptJson,
              http.execute,
              Effect.flatMap((response) => response.json),
              Effect.flatMap(Schema.decodeUnknownEffect(NotionPage)),
              Effect.map((page): Option.Option<NotionPageRef> =>
                Option.some({ title: extractNotionTitle(page), url: page.url }),
              ),
              Effect.catch(() => Effect.succeed(Option.none<NotionPageRef>())),
            ),
          { concurrency: 3 },
        );
        return notionSection(pages.flatMap((entry) => Option.toArray(entry)));
      });

      const syncNotionSummary = Effect.fn("Integrations.syncNotionSummary")(function* (
        installationId: number,
        input: {
          readonly repoFullName: string;
          readonly prNumber: number;
          readonly prTitle: string;
          readonly prUrl: string;
          readonly overview: string;
          readonly verdict?: string;
        },
        repoId?: number,
      ) {
        const settings = yield* tenancy.effectiveSettings(installationId, repoId);
        const token = yield* tenancy.secret(installationId, "notion_token", repoId);
        if (settings.notion?.databaseId === undefined || Option.isNone(token)) {
          return false;
        }
        return yield* HttpClientRequest.post("https://api.notion.com/v1/pages").pipe(
          HttpClientRequest.bearerToken(Redacted.value(token.value)),
          HttpClientRequest.setHeader("Notion-Version", "2022-06-28"),
          HttpClientRequest.bodyJsonUnsafe(
            buildNotionPagePayload({ ...input, databaseId: settings.notion.databaseId }),
          ),
          http.execute,
          Effect.as(true),
          Effect.catch((error) =>
            Effect.logWarning(`Notion sync failed: ${error.message}`).pipe(Effect.as(false)),
          ),
        );
      });

      const postSlack = Effect.fn("Integrations.postSlack")(function* (
        installationId: number,
        text: string,
        repoId?: number,
      ) {
        const webhook = yield* tenancy.secret(installationId, "slack_webhook_url", repoId);
        if (Option.isNone(webhook)) {
          return false;
        }
        return yield* HttpClientRequest.post(Redacted.value(webhook.value)).pipe(
          HttpClientRequest.bodyJsonUnsafe({ text }),
          http.execute,
          Effect.as(true),
          Effect.catch((error) =>
            Effect.logWarning(`Slack delivery failed: ${error.message}`).pipe(Effect.as(false)),
          ),
        );
      });

      return Integrations.of({
        jiraCheck,
        clickupCheck,
        notionCheck,
        syncNotionSummary,
        postSlack,
      });
    }),
  );

  static readonly layer = Integrations.layerNoDeps.pipe(Layer.provide(FetchHttpClient.layer));
}
