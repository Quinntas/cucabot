import { Option } from "effect";

export interface ClickUpTaskRef {
  readonly taskId: string;
  readonly isCustomId: boolean;
  readonly explicit: boolean;
  readonly source: "title" | "branch" | "body";
}

const CLICKUP_URL = /https?:\/\/app\.clickup\.com\/t\/(?:[^/\s]+\/)?([a-z0-9]+(?:-\d+)?)/i;
const CU_TAG = /\bCU-([a-z0-9]{6,12})\b/i;
const HASH_ID = /#([a-z0-9]{8,10})\b/;
const CUSTOM_BRACKETED = /[[(]([A-Z][A-Z0-9]+-\d+)[\])]/;
const BRANCH_CU = /(?:^|[/_-])cu-([a-z0-9]{6,12})(?=$|[/_-])/i;

/**
 * Pure: extracts a ClickUp task ID from PR title, description, or branch.
 * Supports ClickUp URLs (`app.clickup.com/t/...`), `CU-<id>`, `#<id>`, and
 * optional custom task IDs (`[ENG-123]`) when enabled.
 */
export const extractClickUpTask = (
  title: string,
  branch: string,
  body: string,
  allowCustomIds = false,
): Option.Option<ClickUpTaskRef> => {
  const fromUrl = CLICKUP_URL.exec(`${title}\n${body}`);
  if (fromUrl?.[1] !== undefined) {
    const id = fromUrl[1];
    return Option.some({
      taskId: id,
      isCustomId: /^[A-Za-z]+-\d+$/.test(id),
      explicit: true,
      source: title.includes(id) ? "title" : "body",
    });
  }
  const fromCuTag = CU_TAG.exec(`${title}\n${body}`);
  if (fromCuTag?.[1] !== undefined) {
    return Option.some({
      taskId: fromCuTag[1],
      isCustomId: false,
      explicit: true,
      source: title.toLowerCase().includes(`cu-${fromCuTag[1].toLowerCase()}`) ? "title" : "body",
    });
  }
  const fromHash = HASH_ID.exec(title);
  if (fromHash?.[1] !== undefined && /[a-z]/i.test(fromHash[1])) {
    return Option.some({
      taskId: fromHash[1],
      isCustomId: false,
      explicit: true,
      source: "title",
    });
  }
  if (allowCustomIds) {
    const fromCustom = CUSTOM_BRACKETED.exec(title);
    if (fromCustom?.[1] !== undefined) {
      return Option.some({
        taskId: fromCustom[1].toUpperCase(),
        isCustomId: true,
        explicit: true,
        source: "title",
      });
    }
  }
  const fromBranch = BRANCH_CU.exec(branch);
  if (fromBranch?.[1] !== undefined) {
    return Option.some({
      taskId: fromBranch[1],
      isCustomId: false,
      explicit: false,
      source: "branch",
    });
  }
  return Option.none();
};

export type ClickUpValidation =
  | {
      readonly _tag: "Found";
      readonly id: string;
      readonly name: string;
      readonly status: string;
      readonly url: string;
    }
  | { readonly _tag: "Missing"; readonly id: string; readonly reason: string };

/** Pure: formats ClickUp validation for the PR review body. */
export const clickUpSection = (
  ref: ClickUpTaskRef,
  validation: ClickUpValidation,
): Option.Option<string> => {
  if (validation._tag === "Found") {
    return Option.some(
      `📋 ClickUp [${validation.id}](${validation.url}) — ${validation.name} (*${validation.status}*)`,
    );
  }
  return ref.explicit
    ? Option.some(
        `⚠️ ClickUp task **${validation.id}** could not be validated: ${validation.reason}`,
      )
    : Option.none();
};
