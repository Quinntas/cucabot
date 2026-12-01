import { stripAnsi, tail } from "@cucabot/core";

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s?/;
const ERROR_MARKERS =
  /(##\[error\]|error[:\s]|failed|failure|exception|traceback|panic:|✗|×|FAIL\b|AssertionError)/i;
const CONTEXT_LINES = 6;
const MAX_LOG_CHARS = 14_000;

/** Pure: removes timestamps and ANSI codes from GitHub Actions logs. */
export const cleanLog = (log: string): ReadonlyArray<string> =>
  stripAnsi(log)
    .split("\n")
    .map((line) => line.replace(TIMESTAMP, "").trimEnd());

/**
 * Pure: keeps the lines around error markers plus the end of the log, which is
 * where test runners and compilers print their summaries.
 */
export const extractFailure = (log: string): string => {
  const lines = cleanLog(log);
  const keep = new Set(
    lines.flatMap((line, index) =>
      ERROR_MARKERS.test(line)
        ? Array.from(
            { length: CONTEXT_LINES * 2 + 1 },
            (_, offset) => index - CONTEXT_LINES + offset,
          )
        : [],
    ),
  );
  const excerpt = lines.filter((_, index) => keep.has(index)).join("\n");
  const ending = lines.slice(-80).join("\n");
  return tail(`${excerpt}\n...\n${ending}`, MAX_LOG_CHARS);
};

const PATH_LIKE = /(?:^|[\s("'`])((?:\.{0,2}\/)?[\w@.-]+(?:\/[\w@.-]+)+\.[a-zA-Z]{1,5})(?::\d+)?/g;

/** Pure: repository paths mentioned in a log (stack traces, compiler errors). */
export const implicatedPaths = (
  log: string,
  knownPaths: ReadonlySet<string>,
): ReadonlyArray<string> => {
  const mentioned = [...log.matchAll(PATH_LIKE)].map((match) =>
    (match[1] ?? "").replace(/^\.?\//, ""),
  );
  const resolved = mentioned.flatMap((candidate) =>
    [...knownPaths].filter(
      (path) =>
        path === candidate || path.endsWith(`/${candidate}`) || candidate.endsWith(`/${path}`),
    ),
  );
  return [...new Set(resolved)];
};
