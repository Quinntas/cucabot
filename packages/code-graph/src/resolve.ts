import { dirname } from "@cucabot/core";
import { Predicate } from "effect";
import type { LanguageId } from "./languages.ts";

const JS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

export interface PathAlias {
  /** Directory containing the tsconfig/package.json that defined this alias ("" for repo root). */
  readonly scopeDir: string;
  /** Literal prefix before `*` (or full pattern when `hasWildcard` is false). */
  readonly prefix: string;
  /** Literal suffix after `*` (empty when no wildcard). */
  readonly suffix: string;
  readonly hasWildcard: boolean;
  /** Resolved base directory for targets (repo-relative). */
  readonly baseDir: string;
  readonly targets: ReadonlyArray<string>;
}

export interface WorkspacePackageEntry {
  readonly name: string;
  readonly dir: string;
  readonly entry: string | undefined;
}

export interface ResolveContext {
  readonly aliases: ReadonlyArray<PathAlias>;
  readonly packages: ReadonlyMap<string, WorkspacePackageEntry>;
}

export const EMPTY_RESOLVE_CONTEXT: ResolveContext = {
  aliases: [],
  packages: new Map(),
};

const normalize = (path: string): string =>
  path
    .split("/")
    .reduce<ReadonlyArray<string>>((parts, part) => {
      if (part === "" || part === ".") {
        return parts;
      }
      return part === ".." ? parts.slice(0, -1) : parts.concat(part);
    }, [])
    .join("/");

const join = (...parts: ReadonlyArray<string>): string =>
  normalize(parts.filter((part) => part !== "").join("/"));

const firstExisting = (files: ReadonlySet<string>, candidates: ReadonlyArray<string>) =>
  candidates.find((candidate) => files.has(candidate));

const resolveTargetPath = (base: string, files: ReadonlySet<string>): string | undefined => {
  const withoutJsExtension = base.replace(/\.[cm]?jsx?$/, "");
  return firstExisting(files, [
    base,
    ...JS_EXTENSIONS.map((extension) => `${withoutJsExtension}${extension}`),
    ...JS_EXTENSIONS.map((extension) => `${base}/index${extension}`),
  ]);
};

const stripJsonComments = (text: string): string =>
  text
    .replace(/"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match) =>
      match.startsWith('"') ? match : "",
    )
    .replace(/"(?:\\.|[^"\\])*"|,\s*([}\]])/g, (match, closing: string | undefined) =>
      match.startsWith('"') ? match : (closing ?? ""),
    );

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  Predicate.isObject(value) && !Array.isArray(value);

const parseJsonLoose = (text: string): Readonly<Record<string, unknown>> | undefined => {
  try {
    const parsed: unknown = JSON.parse(stripJsonComments(text));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

const toAlias = (
  scopeDir: string,
  baseDir: string,
  pattern: string,
  targets: ReadonlyArray<string>,
): PathAlias => {
  const star = pattern.indexOf("*");
  return star === -1
    ? { scopeDir, prefix: pattern, suffix: "", hasWildcard: false, baseDir, targets }
    : {
        scopeDir,
        prefix: pattern.slice(0, star),
        suffix: pattern.slice(star + 1),
        hasWildcard: true,
        baseDir,
        targets,
      };
};

/** Pure: extracts `compilerOptions.paths` aliases from a tsconfig file. */
export const parseTsConfigPaths = (
  tsconfigPath: string,
  content: string,
): ReadonlyArray<PathAlias> => {
  const parsed = parseJsonLoose(content);
  const opts = parsed?.["compilerOptions"];
  if (!isRecord(opts)) {
    return [];
  }
  const paths = opts["paths"];
  if (!isRecord(paths)) {
    return [];
  }
  const scopeDir = dirname(tsconfigPath);
  const baseUrl = typeof opts["baseUrl"] === "string" ? opts["baseUrl"] : ".";
  const baseDir = join(scopeDir, baseUrl);
  const aliases: Array<PathAlias> = [];
  for (const [pattern, rawTargets] of Object.entries(paths)) {
    if (!Array.isArray(rawTargets)) {
      continue;
    }
    const targets = rawTargets.filter((item): item is string => typeof item === "string");
    if (targets.length > 0) {
      aliases.push(toAlias(scopeDir, baseDir, pattern, targets));
    }
  }
  return aliases;
};

const extractExportTarget = (value: unknown): string | undefined => {
  if (typeof value === "string") {
    return value;
  }
  if (isRecord(value)) {
    for (const key of ["types", "import", "bun", "default", "require"]) {
      const candidate = extractExportTarget(value[key]);
      if (candidate !== undefined) {
        return candidate;
      }
    }
  }
  return undefined;
};

/** Pure: extracts workspace package entrypoint and `#imports` aliases from a `package.json`. */
export const parsePackageManifest = (
  packageJsonPath: string,
  content: string,
  files: ReadonlySet<string>,
): {
  readonly pkg: WorkspacePackageEntry | undefined;
  readonly aliases: ReadonlyArray<PathAlias>;
} => {
  const parsed = parseJsonLoose(content);
  if (parsed === undefined) {
    return { pkg: undefined, aliases: [] };
  }
  const dir = dirname(packageJsonPath);
  const aliases: Array<PathAlias> = [];

  const rawImports = parsed["imports"];
  if (isRecord(rawImports)) {
    for (const [pattern, targetValue] of Object.entries(rawImports)) {
      const target = extractExportTarget(targetValue);
      if (target !== undefined) {
        aliases.push(toAlias(dir, dir, pattern, [target]));
      }
    }
  }

  const name = typeof parsed["name"] === "string" ? parsed["name"] : undefined;
  if (name === undefined || dir === "") {
    return { pkg: undefined, aliases };
  }
  const rawExports = parsed["exports"];
  const rootExport =
    typeof rawExports === "string"
      ? rawExports
      : isRecord(rawExports)
        ? extractExportTarget(rawExports["."])
        : undefined;
  const rawMain =
    rootExport ??
    (typeof parsed["module"] === "string"
      ? parsed["module"]
      : typeof parsed["main"] === "string"
        ? parsed["main"]
        : undefined);
  const entryCandidates = [
    ...(rawMain === undefined ? [] : [join(dir, rawMain)]),
    join(dir, "src/index.ts"),
    join(dir, "src/index.tsx"),
    join(dir, "src/index.js"),
    join(dir, "index.ts"),
    join(dir, "index.js"),
  ];
  const entry = entryCandidates
    .map((candidate) => resolveTargetPath(candidate, files))
    .find((resolved) => resolved !== undefined);

  return { pkg: { name, dir, entry }, aliases };
};

/** Pure: builds a `ResolveContext` from repo config files (`tsconfig*.json`, `package.json`). */
export const buildResolveContext = (
  configs: ReadonlyMap<string, string>,
  files: ReadonlySet<string>,
): ResolveContext => {
  const aliases: Array<PathAlias> = [];
  const packages = new Map<string, WorkspacePackageEntry>();
  for (const [path, content] of configs.entries()) {
    const fileName = path.split("/").at(-1) ?? "";
    if (/^tsconfig(?:\.[^/]+)?\.json$/i.test(fileName)) {
      aliases.push(...parseTsConfigPaths(path, content));
    } else if (fileName === "package.json") {
      const { pkg, aliases: pkgAliases } = parsePackageManifest(path, content, files);
      aliases.push(...pkgAliases);
      if (pkg !== undefined) {
        packages.set(pkg.name, pkg);
      }
    }
  }
  // Prefer deeper scope directories first so package-local tsconfig/imports override root.
  aliases.sort((left, right) => right.scopeDir.length - left.scopeDir.length);
  return { aliases, packages };
};

const inScope = (from: string, scopeDir: string): boolean =>
  scopeDir === "" || from === scopeDir || from.startsWith(`${scopeDir}/`);

const resolveAlias = (
  from: string,
  specifier: string,
  files: ReadonlySet<string>,
  context: ResolveContext,
): string | undefined => {
  for (const alias of context.aliases) {
    if (!inScope(from, alias.scopeDir)) {
      continue;
    }
    if (!alias.hasWildcard) {
      if (specifier !== alias.prefix) {
        continue;
      }
      for (const target of alias.targets) {
        const resolved = resolveTargetPath(join(alias.baseDir, target), files);
        if (resolved !== undefined) {
          return resolved;
        }
      }
      continue;
    }
    if (
      !specifier.startsWith(alias.prefix) ||
      (alias.suffix !== "" && !specifier.endsWith(alias.suffix))
    ) {
      continue;
    }
    const matched = specifier.slice(
      alias.prefix.length,
      alias.suffix === "" ? undefined : specifier.length - alias.suffix.length,
    );
    for (const target of alias.targets) {
      const expanded = target.replace("*", matched);
      const resolved = resolveTargetPath(join(alias.baseDir, expanded), files);
      if (resolved !== undefined) {
        return resolved;
      }
    }
  }
  return undefined;
};

const resolveWorkspacePackage = (
  specifier: string,
  files: ReadonlySet<string>,
  context: ResolveContext,
): string | undefined => {
  const exact = context.packages.get(specifier);
  if (exact?.entry !== undefined) {
    return exact.entry;
  }
  for (const [name, pkg] of context.packages.entries()) {
    if (!specifier.startsWith(`${name}/`)) {
      continue;
    }
    const subpath = specifier.slice(name.length + 1);
    const resolved =
      resolveTargetPath(join(pkg.dir, "src", subpath), files) ??
      resolveTargetPath(join(pkg.dir, subpath), files);
    if (resolved !== undefined) {
      return resolved;
    }
  }
  return undefined;
};

const resolveJs = (
  from: string,
  specifier: string,
  files: ReadonlySet<string>,
  context?: ResolveContext,
) => {
  if (specifier.startsWith(".")) {
    return resolveTargetPath(join(dirname(from), specifier), files);
  }
  if (context === undefined) {
    return undefined;
  }
  return (
    resolveAlias(from, specifier, files, context) ??
    resolveWorkspacePackage(specifier, files, context)
  );
};

const resolvePython = (from: string, specifier: string, files: ReadonlySet<string>) => {
  const leadingDots = /^\.*/.exec(specifier)?.[0].length ?? 0;
  const modulePath = specifier.slice(leadingDots).replaceAll(".", "/");
  const roots =
    leadingDots > 0
      ? [join(dirname(from), ...Array.from({ length: leadingDots - 1 }, () => ".."))]
      : ["", "src"];
  return firstExisting(
    files,
    roots.flatMap((root) => [
      join(root, `${modulePath}.py`),
      join(root, modulePath, "__init__.py"),
    ]),
  );
};

const resolveGo = (specifier: string, files: ReadonlySet<string>) => {
  const segments = specifier.split("/");
  const directories = new Set([...files].filter((file) => file.endsWith(".go")).map(dirname));
  const match = Array.from({ length: segments.length }, (_, index) =>
    segments.slice(index).join("/"),
  )
    .flatMap((suffix) =>
      [...directories].filter(
        (directory) => directory === suffix || directory.endsWith(`/${suffix}`),
      ),
    )
    .at(0);
  return match === undefined
    ? undefined
    : [...files].find(
        (file) => dirname(file) === match && file.endsWith(".go") && !file.endsWith("_test.go"),
      );
};

const resolveJava = (specifier: string, files: ReadonlySet<string>) => {
  const suffix = `${specifier.replaceAll(".", "/")}.java`;
  return [...files].find((file) => file === suffix || file.endsWith(`/${suffix}`));
};

const resolveRust = (from: string, specifier: string, files: ReadonlySet<string>) => {
  const path = specifier.replace(/::\{.*$/, "").split("::");
  const [head, ...rest] = path;
  const root =
    head === "crate"
      ? "src"
      : head === "super"
        ? join(dirname(from), "..")
        : head === "self"
          ? dirname(from)
          : undefined;
  if (root === undefined) {
    return undefined;
  }
  return Array.from({ length: rest.length }, (_, index) => rest.slice(0, rest.length - index))
    .flatMap((segments) => [
      join(root, `${segments.join("/")}.rs`),
      join(root, ...segments, "mod.rs"),
    ])
    .find((candidate) => files.has(candidate));
};

const endsWithPath = (file: string, suffix: string) =>
  file === suffix || file.endsWith(`/${suffix}`);

/**
 * A path relative to the importing file, then each root, then (for nested paths only,
 * so a bare `require "json"` can't match an unrelated `json.rb`) any file ending in it.
 */
const resolveRelativeOrSuffix = (
  from: string,
  path: string,
  files: ReadonlySet<string>,
  roots: ReadonlyArray<string> = [""],
) =>
  firstExisting(files, [join(dirname(from), path), ...roots.map((root) => join(root, path))]) ??
  (normalize(path).includes("/")
    ? [...files].find((file) => endsWithPath(file, normalize(path)))
    : undefined);

/** `using App.Models;` → a `.cs` file in `App/Models` (or `Models` under the root namespace). */
const resolveCSharp = (specifier: string, files: ReadonlySet<string>) => {
  const segments = specifier.replace(/^(static|global)\s+/, "").split(".");
  const suffixes = [segments.join("/")];
  if (segments.length > 2) {
    suffixes.push(segments.slice(1).join("/"));
  }
  return suffixes
    .flatMap((suffix) =>
      [...files].filter((file) => file.endsWith(".cs") && endsWithPath(dirname(file), suffix)),
    )
    .at(0);
};

/** `use App\Models\User;` → `.../Models/User.php` (PSR-4 drops the vendor prefix). */
const resolvePhp = (from: string, specifier: string, files: ReadonlySet<string>) => {
  if (specifier.endsWith(".php")) {
    return resolveRelativeOrSuffix(from, specifier, files);
  }
  const segments = specifier.replace(/^\\/, "").split("\\");
  // A bare class name (`Exception`, or the `User` in `App\Models\User`) would match
  // any file with that name, so keep at least two segments.
  if (segments.length < 2) {
    return undefined;
  }
  return Array.from({ length: segments.length - 1 }, (_, index) => segments.slice(index).join("/"))
    .map((suffix) => [...files].find((file) => endsWithPath(file, `${suffix}.php`)))
    .find(Predicate.isNotUndefined);
};

/** Resolves an import specifier to a repository path, when it points inside the repo. */
export const resolveImport = (
  language: LanguageId,
  from: string,
  specifier: string,
  files: ReadonlySet<string>,
  context?: ResolveContext,
): string | undefined => {
  switch (language) {
    case "typescript":
    case "tsx":
    case "javascript":
      return resolveJs(from, specifier, files, context);
    case "python":
      return resolvePython(from, specifier, files);
    case "go":
      return resolveGo(specifier, files);
    case "java":
      return resolveJava(specifier, files);
    case "rust":
      return resolveRust(from, specifier, files);
    case "csharp":
      return resolveCSharp(specifier, files);
    case "cpp":
      return resolveRelativeOrSuffix(from, specifier, files, ["", "include", "src"]);
    case "php":
      return resolvePhp(from, specifier, files);
    case "ruby":
      return resolveRelativeOrSuffix(
        from,
        specifier.endsWith(".rb") ? specifier : `${specifier}.rb`,
        files,
        ["", "lib", "app"],
      );
  }
};
