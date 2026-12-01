import { createHash } from "node:crypto";

const CHARS_PER_TOKEN = 4;

export const estimateTokens = (text: string): number => Math.ceil(text.length / CHARS_PER_TOKEN);

export const truncate = (text: string, maxChars: number, marker = "\n…[truncated]"): string =>
  text.length <= maxChars
    ? text
    : `${text.slice(0, Math.max(0, maxChars - marker.length))}${marker}`;

export const tail = (text: string, maxChars: number): string =>
  text.length <= maxChars ? text : text.slice(text.length - maxChars);

/** Keeps items in order while their summed token cost fits in the budget. */
export const takeWithinBudget = <A>(
  items: ReadonlyArray<A>,
  budgetTokens: number,
  cost: (item: A) => number,
): ReadonlyArray<A> =>
  items.reduce<{ readonly used: number; readonly kept: ReadonlyArray<A> }>(
    (acc, item) => {
      const next = acc.used + cost(item);
      return next <= budgetTokens ? { used: next, kept: [...acc.kept, item] } : acc;
    },
    { used: 0, kept: [] },
  ).kept;

const WORD = /[a-z0-9_]+/g;

export const tokenize = (text: string): ReadonlySet<string> =>
  new Set((text.toLowerCase().match(WORD) ?? []).filter((word) => word.length > 2));

export const jaccard = (left: ReadonlySet<string>, right: ReadonlySet<string>): number => {
  if (left.size === 0 && right.size === 0) {
    return 1;
  }
  const intersection = [...left].filter((word) => right.has(word)).length;
  return intersection / (left.size + right.size - intersection);
};

export const similarity = (left: string, right: string): number =>
  jaccard(tokenize(left), tokenize(right));

export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

export const fingerprint = (...parts: ReadonlyArray<string>): string =>
  sha256(parts.map((part) => part.trim().toLowerCase()).join("\u0000")).slice(0, 24);

export const stripAnsi = (text: string): string =>
  // oxlint-disable-next-line no-control-regex
  text.replaceAll(/\u001B\[[0-9;]*[A-Za-z]/g, "");
