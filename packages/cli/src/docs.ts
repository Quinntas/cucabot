import {
  BRAND,
  buildAgentDocsJson,
  buildDocTopics,
  DOC_TOPIC_IDS,
  getDocTopic,
  renderCliDocsOverview,
  renderLlmsFullTxt,
} from "@cucabot/contract";

export interface CliDocsOptions {
  readonly topic?: string;
  readonly list?: boolean;
  readonly full?: boolean;
  readonly json?: boolean;
  readonly serverUrl?: string;
}

/** Pure: renders CLI `docs` output as agent-friendly Markdown or structured JSON. */
export const renderCliDocs = (options: CliDocsOptions): string => {
  const renderOpts = options.serverUrl === undefined ? {} : { serverUrl: options.serverUrl };
  const rawTopic = options.topic?.trim().toLowerCase();
  const wantsList = options.list === true || rawTopic === "list";
  const wantsFull = options.full === true || rawTopic === "all" || rawTopic === "full";

  if (wantsList) {
    const topics = buildDocTopics(renderOpts).map((topic) => ({
      id: topic.id,
      title: topic.title,
      summary: topic.summary,
    }));
    if (options.json === true) {
      return JSON.stringify({ topics }, null, 2);
    }
    return [
      `Available ${BRAND.displayName} documentation topics (run \`${BRAND.cliCommand} docs <topic>\`):`,
      "",
      ...topics.map((topic) => `  ${topic.id.padEnd(12)} ${topic.summary}`),
      "",
      `Run \`${BRAND.cliCommand} docs --full\` for complete single-file Markdown or \`${BRAND.cliCommand} docs --json\` for structured JSON.`,
    ].join("\n");
  }

  if (wantsFull) {
    if (options.json === true) {
      return JSON.stringify(buildAgentDocsJson(renderOpts), null, 2);
    }
    return renderLlmsFullTxt(renderOpts).trimEnd();
  }

  if (rawTopic !== undefined && rawTopic !== "" && rawTopic !== "overview") {
    const topic = getDocTopic(rawTopic, renderOpts);
    if (topic === undefined) {
      throw new Error(
        `Unknown docs topic "${options.topic}". Available topics: ${DOC_TOPIC_IDS.join(", ")}, all.`,
      );
    }
    if (options.json === true) {
      return JSON.stringify(topic, null, 2);
    }
    return topic.markdown;
  }

  if (options.json === true) {
    return JSON.stringify(buildAgentDocsJson(renderOpts), null, 2);
  }
  return renderCliDocsOverview(renderOpts);
};
