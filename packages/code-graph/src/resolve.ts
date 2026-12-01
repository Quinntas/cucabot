import { dirname } from "@cucabot/core";
import type { LanguageId } from "./languages.ts";

const JS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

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

const resolveJs = (from: string, specifier: string, files: ReadonlySet<string>) => {
  if (!specifier.startsWith(".")) {
    return undefined;
  }
  const base = join(dirname(from), specifier);
  const withoutJsExtension = base.replace(/\.[cm]?jsx?$/, "");
  return firstExisting(files, [
    base,
    ...JS_EXTENSIONS.map((extension) => `${withoutJsExtension}${extension}`),
    ...JS_EXTENSIONS.map((extension) => `${base}/index${extension}`),
  ]);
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

/** Resolves an import specifier to a repository path, when it points inside the repo. */
export const resolveImport = (
  language: LanguageId,
  from: string,
  specifier: string,
  files: ReadonlySet<string>,
): string | undefined => {
  switch (language) {
    case "typescript":
    case "tsx":
    case "javascript":
      return resolveJs(from, specifier, files);
    case "python":
      return resolvePython(from, specifier, files);
    case "go":
      return resolveGo(specifier, files);
    case "java":
      return resolveJava(specifier, files);
    case "rust":
      return resolveRust(from, specifier, files);
  }
};
