import { describe, expect, it } from "bun:test";
import { Option } from "effect";
import { clickUpSection, extractClickUpTask } from "../src/clickup.ts";
import { buildNotionPagePayload, extractNotionPageIds, normalizeNotionId } from "../src/notion.ts";

describe("clickup integration", () => {
  it("extracts ClickUp task IDs from URLs, CU- tags, and branches", () => {
    const fromUrl = extractClickUpTask(
      "Fix login",
      "main",
      "Spec: https://app.clickup.com/t/86a1b2c3d",
    );
    expect(Option.getOrUndefined(fromUrl)?.taskId).toBe("86a1b2c3d");

    const fromTag = extractClickUpTask("CU-86xyz123 fix auth", "main", "");
    expect(Option.getOrUndefined(fromTag)?.taskId).toBe("86xyz123");

    const fromBranch = extractClickUpTask("Fix auth", "feat/cu-86xyz123-auth", "");
    expect(Option.getOrUndefined(fromBranch)?.taskId).toBe("86xyz123");
    expect(Option.getOrUndefined(fromBranch)?.explicit).toBe(false);
  });

  it("supports custom task IDs only when enabled", () => {
    expect(Option.isNone(extractClickUpTask("[ENG-42] Fix", "main", "", false))).toBe(true);
    const custom = extractClickUpTask("[ENG-42] Fix", "main", "", true);
    expect(Option.getOrUndefined(custom)).toMatchObject({ taskId: "ENG-42", isCustomId: true });
  });

  it("renders found and missing explicit ClickUp sections", () => {
    const ref = {
      taskId: "86a1b2c3d",
      isCustomId: false,
      explicit: true,
      source: "title" as const,
    };
    const found = clickUpSection(ref, {
      _tag: "Found",
      id: "86a1b2c3d",
      name: "Fix login",
      status: "in progress",
      url: "https://app.clickup.com/t/86a1b2c3d",
    });
    expect(Option.getOrUndefined(found)).toContain("Fix login");
  });
});

describe("notion integration", () => {
  it("extracts and normalizes Notion page IDs from URLs", () => {
    const raw = "0123456789abcdef0123456789abcdef";
    expect(normalizeNotionId(raw)).toBe("01234567-89ab-cdef-0123-456789abcdef");
    const ids = extractNotionPageIds(
      `See https://www.notion.so/acme/Design-Doc-${raw}?pvs=4 for context`,
    );
    expect(ids).toEqual(["01234567-89ab-cdef-0123-456789abcdef"]);
  });

  it("builds a Notion database page payload", () => {
    const payload = buildNotionPagePayload({
      databaseId: "0123456789abcdef0123456789abcdef",
      repoFullName: "acme/app",
      prNumber: 12,
      prTitle: "Add ClickUp integration",
      prUrl: "https://github.com/acme/app/pull/12",
      overview: "Adds ClickUp task validation.",
    });
    expect(payload.parent.database_id).toBe("01234567-89ab-cdef-0123-456789abcdef");
    expect(payload.properties.Name.title[0]?.text.content).toContain("[acme/app#12]");
  });
});
