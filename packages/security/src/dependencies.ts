/** Pure parsers for dependency manifests and lockfiles, and the diff between two versions. */

/** OSV ecosystem names. */
export type Ecosystem = "npm" | "PyPI" | "Go" | "crates.io" | "RubyGems" | "Packagist";

export interface Dependency {
  readonly ecosystem: Ecosystem;
  readonly name: string;
  /** Exact version when known; a declared range's lowest version otherwise. */
  readonly version: string;
  /** True for dependencies the project declares itself (manifests), false for lockfile entries. */
  readonly direct: boolean;
}

interface Parser {
  readonly ecosystem: Ecosystem;
  readonly direct: boolean;
  readonly matches: (name: string) => boolean;
  readonly parse: (content: string) => ReadonlyArray<readonly [string, string]>;
}

const fileName = (path: string) => path.split("/").at(-1) ?? path;

const tryJson = (content: string): unknown => {
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return undefined;
  }
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stringEntries = (value: unknown): ReadonlyArray<readonly [string, string]> =>
  isRecord(value)
    ? Object.entries(value).flatMap(([key, entry]) =>
        typeof entry === "string" ? [[key, entry] as const] : [],
      )
    : [];

/** Pure: lowest concrete version in a declared range (`^1.2.3` → `1.2.3`), or undefined. */
export const versionFromRange = (range: string): string | undefined => {
  if (/^(?:file|link|workspace|git|github|http|https|npm):|\//.test(range.trim())) {
    return undefined;
  }
  return /\d+(?:\.\d+){0,3}(?:-[0-9A-Za-z.-]+)?/.exec(range)?.[0];
};

/** Policy needs the original declarations, including ranges and workspace references. */
export const packageDependenciesChanged = (before: string, after: string): boolean => {
  const base = tryJson(before);
  const head = tryJson(after);
  if (!isRecord(base) || !isRecord(head)) return true;
  return [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
    "bundledDependencies",
    "bundleDependencies",
    "peerDependenciesMeta",
    "overrides",
    "resolutions",
    "pnpm",
    "workspaces",
    "catalog",
    "catalogs",
  ].some((key) => !Bun.deepEquals(base[key], head[key]));
};

const packageJson: Parser = {
  ecosystem: "npm",
  direct: true,
  matches: (name) => name === "package.json",
  parse: (content) => {
    const json = tryJson(content);
    if (!isRecord(json)) {
      return [];
    }
    return ["dependencies", "devDependencies", "optionalDependencies"].flatMap((section) =>
      stringEntries(json[section]).flatMap(([name, range]) => {
        const version = versionFromRange(range);
        return version === undefined ? [] : [[name, version] as const];
      }),
    );
  },
};

const packageLock: Parser = {
  ecosystem: "npm",
  direct: false,
  matches: (name) => name === "package-lock.json" || name === "npm-shrinkwrap.json",
  parse: (content) => {
    const json = tryJson(content);
    if (!isRecord(json)) {
      return [];
    }
    if (isRecord(json["packages"])) {
      return Object.entries(json["packages"]).flatMap(([key, entry]) => {
        const index = key.lastIndexOf("node_modules/");
        if (index === -1 || !isRecord(entry) || typeof entry["version"] !== "string") {
          return [];
        }
        return [[key.slice(index + "node_modules/".length), entry["version"]] as const];
      });
    }
    const walk = (deps: unknown): ReadonlyArray<readonly [string, string]> =>
      isRecord(deps)
        ? Object.entries(deps).flatMap(([name, entry]) =>
            isRecord(entry) && typeof entry["version"] === "string"
              ? [[name, entry["version"]] as const, ...walk(entry["dependencies"])]
              : [],
          )
        : [];
    return walk(json["dependencies"]);
  },
};

const BUN_ENTRY = /^\s*"[^"]+":\s*\[\s*"((?:@[^@"/]+\/)?[^@"]+)@([^"]+)"/gm;

const bunLock: Parser = {
  ecosystem: "npm",
  direct: false,
  matches: (name) => name === "bun.lock",
  parse: (content) =>
    [...content.matchAll(BUN_ENTRY)].flatMap((match) => {
      const version = match[2] ?? "";
      return /^\d/.test(version) ? [[match[1] ?? "", version] as const] : [];
    }),
};

/** `"@scope/pkg@^1", pkg@npm:^2:` → `@scope/pkg` */
const yarnName = (spec: string): string => {
  const first = (spec.split(",")[0] ?? "").trim().replace(/^"|"$/g, "");
  const at = first.indexOf("@", first.startsWith("@") ? 1 : 0);
  return at === -1 ? first : first.slice(0, at);
};

const yarnLock: Parser = {
  ecosystem: "npm",
  direct: false,
  matches: (name) => name === "yarn.lock",
  parse: (content) => {
    const entries: Array<readonly [string, string]> = [];
    let current: string | undefined;
    for (const line of content.split(/\r?\n/)) {
      if (line !== "" && !line.startsWith(" ") && !line.startsWith("#") && line.endsWith(":")) {
        current = yarnName(line.slice(0, -1));
        continue;
      }
      const version = /^\s+version:?\s+"?([^"\s]+)"?/.exec(line);
      if (version !== null && current !== undefined && current !== "__metadata") {
        entries.push([current, version[1] ?? ""]);
        current = undefined;
      }
    }
    return entries;
  },
};

const PNPM_ENTRY = /^\s{2}['"]?\/?((?:@[^@/\s'"]+\/)?[^@\s'"(/]+)@(\d[^(:'"\s]*)/gm;

const pnpmLock: Parser = {
  ecosystem: "npm",
  direct: false,
  matches: (name) => name === "pnpm-lock.yaml",
  parse: (content) =>
    [...content.matchAll(PNPM_ENTRY)].map((match) => [match[1] ?? "", match[2] ?? ""] as const),
};

const requirements: Parser = {
  ecosystem: "PyPI",
  direct: true,
  matches: (name) => /^requirements[\w.-]*\.txt$/.test(name),
  parse: (content) =>
    content.split(/\r?\n/).flatMap((line) => {
      const match =
        /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*(?:===?|~=|>=)\s*([0-9][^\s;,#]*)/.exec(
          line,
        );
      return match === null ? [] : [[(match[1] ?? "").toLowerCase(), match[2] ?? ""] as const];
    }),
};

/** `[[package]] name = "x" version = "1"` blocks (poetry.lock, uv.lock, Cargo.lock). */
const tomlPackages = (content: string): ReadonlyArray<readonly [string, string]> =>
  content.split(/^\[\[package\]\]\s*$/m).flatMap((block) => {
    const name = /^name\s*=\s*"([^"]+)"/m.exec(block)?.[1];
    const version = /^version\s*=\s*"([^"]+)"/m.exec(block)?.[1];
    return name === undefined || version === undefined ? [] : [[name, version] as const];
  });

const pythonLock: Parser = {
  ecosystem: "PyPI",
  direct: false,
  matches: (name) => name === "poetry.lock" || name === "uv.lock",
  parse: (content) => tomlPackages(content).map(([name, version]) => [name.toLowerCase(), version]),
};

const pipfileLock: Parser = {
  ecosystem: "PyPI",
  direct: false,
  matches: (name) => name === "Pipfile.lock",
  parse: (content) => {
    const json = tryJson(content);
    if (!isRecord(json)) {
      return [];
    }
    return ["default", "develop"].flatMap((section) => {
      const deps = json[section];
      return isRecord(deps)
        ? Object.entries(deps).flatMap(([name, entry]) =>
            isRecord(entry) && typeof entry["version"] === "string"
              ? [[name.toLowerCase(), entry["version"].replace(/^==/, "")] as const]
              : [],
          )
        : [];
    });
  },
};

const cargoLock: Parser = {
  ecosystem: "crates.io",
  direct: false,
  matches: (name) => name === "Cargo.lock",
  parse: tomlPackages,
};

const goMod: Parser = {
  ecosystem: "Go",
  direct: true,
  matches: (name) => name === "go.mod",
  parse: (content) => {
    const entries: Array<readonly [string, string]> = [];
    let inBlock = false;
    for (const raw of content.split(/\r?\n/)) {
      const line = raw.replace(/\/\/.*$/, "").trim();
      if (/^require\s*\($/.test(line)) {
        inBlock = true;
        continue;
      }
      if (inBlock && line === ")") {
        inBlock = false;
        continue;
      }
      const match = (inBlock ? /^(\S+)\s+(v\S+)$/ : /^require\s+(\S+)\s+(v\S+)$/).exec(line);
      if (match !== null) {
        entries.push([match[1] ?? "", match[2] ?? ""]);
      }
    }
    return entries;
  },
};

const gemfileLock: Parser = {
  ecosystem: "RubyGems",
  direct: false,
  matches: (name) => name === "Gemfile.lock",
  parse: (content) =>
    [...content.matchAll(/^ {4}([A-Za-z0-9_.-]+) \(([0-9][^)\s]*)\)$/gm)].map(
      (match) => [match[1] ?? "", match[2] ?? ""] as const,
    ),
};

const composerLock: Parser = {
  ecosystem: "Packagist",
  direct: false,
  matches: (name) => name === "composer.lock",
  parse: (content) => {
    const json = tryJson(content);
    if (!isRecord(json)) {
      return [];
    }
    return ["packages", "packages-dev"].flatMap((section) => {
      const list = json[section];
      return Array.isArray(list)
        ? list.flatMap((entry: unknown) =>
            isRecord(entry) &&
            typeof entry["name"] === "string" &&
            typeof entry["version"] === "string"
              ? [[entry["name"], entry["version"].replace(/^v/, "")] as const]
              : [],
          )
        : [];
    });
  },
};

const PARSERS: ReadonlyArray<Parser> = [
  packageJson,
  packageLock,
  bunLock,
  yarnLock,
  pnpmLock,
  requirements,
  pythonLock,
  pipfileLock,
  cargoLock,
  goMod,
  gemfileLock,
  composerLock,
];

const parserFor = (path: string): Parser | undefined => {
  if (path.split("/").includes("node_modules")) {
    return undefined;
  }
  const name = fileName(path);
  return PARSERS.find((parser) => parser.matches(name));
};

/** Pure: true for a manifest or lockfile cucabot can read. */
export const isDependencyFile = (path: string): boolean => parserFor(path) !== undefined;

/** Pure: true for a lockfile (resolved versions, not a hand-edited manifest). */
export const isLockfile = (path: string): boolean => {
  const parser = parserFor(path);
  return parser !== undefined && !parser.direct;
};

/** Pure: the dependencies a manifest or lockfile declares (deduplicated). */
export const parseDependencyFile = (path: string, content: string): ReadonlyArray<Dependency> => {
  const parser = parserFor(path);
  if (parser === undefined) {
    return [];
  }
  const seen = new Set<string>();
  return parser.parse(content).flatMap(([name, version]) => {
    const key = `${name}@${version}`;
    if (name === "" || version === "" || seen.has(key)) {
      return [];
    }
    seen.add(key);
    return [{ ecosystem: parser.ecosystem, name, version, direct: parser.direct }];
  });
};

/** Pure: dependencies in `head` that `base` did not have at that version (added or upgraded). */
export const addedDependencies = (
  path: string,
  base: string | undefined,
  head: string,
): ReadonlyArray<Dependency> => {
  const before = new Set(
    base === undefined
      ? []
      : parseDependencyFile(path, base).map((dep) => `${dep.name}@${dep.version}`),
  );
  return parseDependencyFile(path, head).filter((dep) => !before.has(`${dep.name}@${dep.version}`));
};

/** Pure: names newly added to a manifest (not just upgraded), for supply-chain checks. */
export const newDirectDependencies = (
  path: string,
  base: string | undefined,
  head: string,
): ReadonlyArray<Dependency> => {
  const beforeNames = new Set(
    base === undefined ? [] : parseDependencyFile(path, base).map((dep) => dep.name),
  );
  return parseDependencyFile(path, head).filter((dep) => dep.direct && !beforeNames.has(dep.name));
};
