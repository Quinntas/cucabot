import { Glob } from "bun";

/**
 * Matches a path against a glob. Patterns without a slash match a file name at
 * any depth (`*.proto`), patterns with a slash are anchored at the repo root.
 */
export const matchesGlob = (pattern: string, path: string): boolean => {
  const normalized = pattern.startsWith("/") ? pattern.slice(1) : pattern;
  const anchored = normalized.includes("/") ? normalized : `**/${normalized}`;
  return new Glob(anchored).match(path);
};

export const matchesAnyGlob = (patterns: ReadonlyArray<string>, path: string): boolean =>
  patterns.some((pattern) => matchesGlob(pattern, path));

export const dirname = (path: string): string => {
  const index = path.lastIndexOf("/");
  return index === -1 ? "" : path.slice(0, index);
};

export const isWithinDirectory = (directory: string, path: string): boolean =>
  directory === "" || path === directory || path.startsWith(`${directory}/`);
