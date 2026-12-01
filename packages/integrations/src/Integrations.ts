import type { VaultError } from "@cucabot/auth";
import type { DbError } from "@cucabot/db";
import { Tenancy } from "@cucabot/tenancy";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { extractJiraKey, jiraSection, type JiraValidation } from "./jira.ts";

const JiraIssue = Schema.Struct({
  key: Schema.String,
  fields: Schema.Struct({
    summary: Schema.String,
    status: Schema.Struct({ name: Schema.String }),
  }),
});

export class Integrations extends Context.Service<
  Integrations,
  {
    /** Returns the Jira key (if any) and the review-body section for it. */
    jiraCheck(
      installationId: number,
      title: string,
      branch: string,
    ): Effect.Effect<
      { readonly key: Option.Option<string>; readonly section: Option.Option<string> },
      DbError | VaultError
    >;
    /** Posts a message to the installation's Slack incoming webhook; false when not configured. */
    postSlack(installationId: number, text: string): Effect.Effect<boolean, DbError | VaultError>;
  }
>()("@cucabot/integrations/Integrations") {
  static readonly layerNoDeps = Layer.effect(
    Integrations,
    Effect.gen(function* () {
      const tenancy = yield* Tenancy;
      const http = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);

      const validate = (baseUrl: string, email: string, token: Redacted.Redacted, key: string) =>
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
      ) {
        const found = extractJiraKey(title, branch);
        if (Option.isNone(found)) {
          return { key: Option.none<string>(), section: Option.none<string>() };
        }
        const settings = yield* tenancy.settings(installationId);
        const token = yield* tenancy.secret(installationId, "jira_token");
        if (settings.jira === undefined || Option.isNone(token)) {
          return { key: Option.some(found.value.key), section: Option.none<string>() };
        }
        const validation = yield* validate(
          settings.jira.baseUrl,
          settings.jira.email,
          token.value,
          found.value.key,
        );
        return { key: Option.some(found.value.key), section: jiraSection(found.value, validation) };
      });

      const postSlack = Effect.fn("Integrations.postSlack")(function* (
        installationId: number,
        text: string,
      ) {
        const webhook = yield* tenancy.secret(installationId, "slack_webhook_url");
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

      return Integrations.of({ jiraCheck, postSlack });
    }),
  );

  static readonly layer = Integrations.layerNoDeps.pipe(Layer.provide(FetchHttpClient.layer));
}
