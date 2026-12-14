/**
 * Dependency checks for pull requests and scheduled scans: known vulnerabilities and
 * malware (OSV), license policy, install scripts, and typosquats. Every lookup fails
 * open: a registry outage adds a note instead of failing the review.
 */
import type { SecuritySettings, VulnerabilitySeverity } from "@cucabot/config";
import { Context, Duration, Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import type { Dependency, Ecosystem } from "./dependencies.ts";
import { typosquatTarget } from "./typosquat.ts";

export type DependencyFindingKind =
  | "malicious"
  | "vulnerability"
  | "license"
  | "install-script"
  | "typosquat";

export interface LocatedDependency extends Dependency {
  /** Manifest or lockfile the dependency came from. */
  readonly path: string;
}

export interface DependencyFinding {
  readonly kind: DependencyFindingKind;
  readonly severity: VulnerabilitySeverity;
  /** True when the finding should block the merge under the repository's policy. */
  readonly blocking: boolean;
  readonly ecosystem: Ecosystem;
  readonly package: string;
  readonly version: string;
  readonly path: string;
  readonly title: string;
  readonly detail: string;
  readonly advisoryId?: string;
  readonly fixedIn?: string;
  readonly url?: string;
}

export interface DependencyReport {
  readonly findings: ReadonlyArray<DependencyFinding>;
  /** How many dependency versions were looked up. */
  readonly checked: number;
  /** Lookups that failed (the review still continues). */
  readonly notes: ReadonlyArray<string>;
}

export interface DependencyCheckInput {
  /** Added or upgraded dependencies (OSV lookups). */
  readonly dependencies: ReadonlyArray<LocatedDependency>;
  /** Newly declared direct dependencies (license, install script, typosquat checks). */
  readonly newDirect: ReadonlyArray<LocatedDependency>;
  readonly settings: SecuritySettings;
}

export const emptyDependencyReport: DependencyReport = { findings: [], checked: 0, notes: [] };

/** Most dependency versions sent to OSV per check. */
export const MAX_OSV_QUERIES = 1_000;
const MAX_ADVISORY_DETAILS = 40;
const MAX_REGISTRY_LOOKUPS = 25;
const TIMEOUT = Duration.seconds(15);

const SEVERITY_RANK: Readonly<Record<VulnerabilitySeverity, number>> = {
  critical: 3,
  high: 2,
  medium: 1,
  low: 0,
};

const matchesLicense = (prefixes: ReadonlyArray<string>, id: string) =>
  prefixes.some((prefix) => id.startsWith(prefix.toLowerCase()));

/** Pure: `licenseDeny` / `licenseAllow` entries match SPDX ids by case-insensitive prefix. */
export const licenseVerdict = (
  license: string | undefined,
  settings: Pick<SecuritySettings, "licenseDeny" | "licenseAllow">,
): "ok" | "denied" | "not-allowed" | "unknown" => {
  if (license === undefined || license.trim() === "" || /^(unknown|see license)/i.test(license)) {
    return "unknown";
  }
  const ids = license
    .replaceAll(/[()]/g, " ")
    .split(/\s+(?:OR|AND)\s+|\s+/i)
    .map((id) => id.trim().toLowerCase())
    .filter((id) => id !== "" && id !== "or" && id !== "and" && id !== "with");
  // `MIT OR AGPL-3.0` can be used under MIT, so only deny when every option is denied.
  if (ids.length > 0 && ids.every((id) => matchesLicense(settings.licenseDeny, id))) {
    return "denied";
  }
  if (
    settings.licenseAllow.length > 0 &&
    !ids.some((id) => matchesLicense(settings.licenseAllow, id))
  ) {
    return "not-allowed";
  }
  return "ok";
};

const OsvBatch = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      vulns: Schema.optionalKey(Schema.Array(Schema.Struct({ id: Schema.String }))),
    }),
  ),
});

const OsvVuln = Schema.Struct({
  id: Schema.String,
  summary: Schema.optionalKey(Schema.String),
  details: Schema.optionalKey(Schema.String),
  aliases: Schema.optionalKey(Schema.Array(Schema.String)),
  database_specific: Schema.optionalKey(
    Schema.Struct({ severity: Schema.optionalKey(Schema.String) }),
  ),
  affected: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        package: Schema.optionalKey(Schema.Struct({ name: Schema.String })),
        ranges: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              events: Schema.Array(Schema.Struct({ fixed: Schema.optionalKey(Schema.String) })),
            }),
          ),
        ),
      }),
    ),
  ),
});
type OsvVuln = typeof OsvVuln.Type;

/** Pure: OSV advisory severity mapped to cucabot's scale (`MODERATE` → medium). */
export const advisorySeverity = (vuln: OsvVuln): VulnerabilitySeverity => {
  if (vuln.id.startsWith("MAL-")) {
    return "critical";
  }
  switch (vuln.database_specific?.severity?.toUpperCase() ?? "") {
    case "CRITICAL":
      return "critical";
    case "HIGH":
      return "high";
    case "LOW":
      return "low";
    default:
      return "medium";
  }
};

const fixedVersion = (vuln: OsvVuln, name: string): string | undefined =>
  vuln.affected
    ?.filter((affected) => affected.package?.name === name)
    .flatMap((affected) => affected.ranges ?? [])
    .flatMap((range) => range.events)
    .map((event) => event.fixed)
    .find((fixed) => fixed !== undefined);

const NpmVersion = Schema.Struct({
  license: Schema.optionalKey(
    Schema.Union([Schema.String, Schema.Struct({ type: Schema.String })]),
  ),
  scripts: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

const PypiRelease = Schema.Struct({
  info: Schema.Struct({
    license: Schema.optionalKey(Schema.NullOr(Schema.String)),
    license_expression: Schema.optionalKey(Schema.NullOr(Schema.String)),
    classifiers: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
});

const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall"];

interface RegistryFacts {
  readonly license: string | undefined;
  readonly installScripts: ReadonlyArray<string>;
}

export class SupplyChain extends Context.Service<
  SupplyChain,
  {
    /** Never fails: lookup errors become report notes. */
    check(input: DependencyCheckInput): Effect.Effect<DependencyReport>;
  }
>()("@cucabot/security/SupplyChain") {
  static readonly layerNoDeps = Layer.effect(
    SupplyChain,
    Effect.gen(function* () {
      const http = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);

      const getJson = <S extends Schema.Top>(url: string, schema: S) =>
        HttpClientRequest.get(url).pipe(
          HttpClientRequest.acceptJson,
          http.execute,
          Effect.flatMap((response) => response.json),
          Effect.flatMap(Schema.decodeUnknownEffect(schema)),
          Effect.timeout(TIMEOUT),
        );

      const osvFindings = (
        dependencies: ReadonlyArray<LocatedDependency>,
        settings: SecuritySettings,
      ) =>
        Effect.gen(function* () {
          const queried = dependencies.slice(0, MAX_OSV_QUERIES);
          if (queried.length === 0) {
            return [];
          }
          const batch = yield* HttpClientRequest.post("https://api.osv.dev/v1/querybatch").pipe(
            HttpClientRequest.bodyJsonUnsafe({
              queries: queried.map((dep) => ({
                package: { name: dep.name, ecosystem: dep.ecosystem },
                version: dep.version,
              })),
            }),
            http.execute,
            Effect.flatMap((response) => response.json),
            Effect.flatMap(Schema.decodeUnknownEffect(OsvBatch)),
            Effect.timeout(TIMEOUT),
          );
          const hits = batch.results.flatMap((result, index) => {
            const dep = queried[index];
            return dep === undefined
              ? []
              : (result.vulns ?? []).map((vuln) => ({ dep, id: vuln.id }));
          });
          const ids = [...new Set(hits.map((hit) => hit.id))].slice(0, MAX_ADVISORY_DETAILS);
          const details = yield* Effect.forEach(
            ids,
            (id) =>
              getJson(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`, OsvVuln).pipe(
                Effect.map((vuln) => [id, vuln] as const),
                Effect.orElseSucceed(() => [id, { id }] as const),
              ),
            { concurrency: 6 },
          );
          const byId = new Map<string, OsvVuln>(details);
          return hits.map(({ dep, id }): DependencyFinding => {
            const vuln = byId.get(id) ?? { id };
            const malicious = id.startsWith("MAL-");
            const severity = advisorySeverity(vuln);
            const fixedIn = fixedVersion(vuln, dep.name);
            const alias = vuln.aliases?.find((item) => item.startsWith("CVE-"));
            return {
              kind: malicious ? "malicious" : "vulnerability",
              severity,
              blocking: malicious || SEVERITY_RANK[severity] >= SEVERITY_RANK[settings.blockOn],
              ecosystem: dep.ecosystem,
              package: dep.name,
              version: dep.version,
              path: dep.path,
              title: malicious
                ? `Known malicious package ${dep.name}@${dep.version}`
                : `${id}${alias === undefined ? "" : ` (${alias})`} in ${dep.name}@${dep.version}`,
              detail: (vuln.summary ?? vuln.details ?? "See the advisory for details.").slice(
                0,
                300,
              ),
              advisoryId: id,
              ...(fixedIn === undefined ? {} : { fixedIn }),
              url: `https://osv.dev/vulnerability/${encodeURIComponent(id)}`,
            };
          });
        });

      const registryFacts = (dep: LocatedDependency): Effect.Effect<RegistryFacts | undefined> => {
        switch (dep.ecosystem) {
          case "npm": {
            const name = dep.name.startsWith("@")
              ? `@${encodeURIComponent(dep.name.slice(1))}`
              : encodeURIComponent(dep.name);
            return getJson(
              `https://registry.npmjs.org/${name}/${encodeURIComponent(dep.version)}`,
              NpmVersion,
            ).pipe(
              Effect.map((doc) => ({
                license: typeof doc.license === "string" ? doc.license : doc.license?.type,
                installScripts: INSTALL_SCRIPTS.filter(
                  (script) => doc.scripts?.[script] !== undefined,
                ),
              })),
              Effect.orElseSucceed(() => undefined),
            );
          }
          case "PyPI":
            return getJson(
              `https://pypi.org/pypi/${encodeURIComponent(dep.name)}/${encodeURIComponent(dep.version)}/json`,
              PypiRelease,
            ).pipe(
              Effect.map((doc) => ({
                license:
                  doc.info.license_expression ??
                  doc.info.classifiers
                    ?.find((classifier) => classifier.startsWith("License :: "))
                    ?.split(" :: ")
                    .at(-1) ??
                  (doc.info.license === null || (doc.info.license?.length ?? 0) > 40
                    ? undefined
                    : doc.info.license),
                installScripts: [],
              })),
              Effect.orElseSucceed(() => undefined),
            );
          case "Go":
          case "Packagist":
          case "RubyGems":
          case "crates.io":
            return Effect.succeed(undefined);
        }
      };

      const directFindings = (
        dependencies: ReadonlyArray<LocatedDependency>,
        settings: SecuritySettings,
      ) =>
        Effect.forEach(
          dependencies.slice(0, MAX_REGISTRY_LOOKUPS),
          (dep) =>
            Effect.gen(function* () {
              const findings: Array<DependencyFinding> = [];
              const base = {
                ecosystem: dep.ecosystem,
                package: dep.name,
                version: dep.version,
                path: dep.path,
              };
              const target = settings.supplyChain
                ? typosquatTarget(dep.ecosystem, dep.name)
                : undefined;
              if (target !== undefined) {
                findings.push({
                  ...base,
                  kind: "typosquat",
                  severity: "high",
                  blocking: false,
                  title: `${dep.name} looks like a misspelling of ${target}`,
                  detail: `Typosquatted packages imitate popular ones to run malicious code. Check that you meant \`${dep.name}\` and not \`${target}\`.`,
                });
              }
              const facts = yield* registryFacts(dep);
              if (facts === undefined) {
                return findings;
              }
              if (settings.supplyChain && facts.installScripts.length > 0) {
                findings.push({
                  ...base,
                  kind: "install-script",
                  severity: "medium",
                  blocking: false,
                  title: `${dep.name}@${dep.version} runs ${facts.installScripts.join(", ")} on install`,
                  detail:
                    "Install scripts run arbitrary code on every machine and CI job that installs the package. Make sure the package is trusted.",
                });
              }
              const verdict = licenseVerdict(facts.license, settings);
              if (verdict === "denied" || verdict === "not-allowed") {
                findings.push({
                  ...base,
                  kind: "license",
                  severity: "high",
                  blocking: true,
                  title: `${dep.name} is licensed ${facts.license ?? "unknown"}`,
                  detail:
                    verdict === "denied"
                      ? "This license is on the repository's deny list."
                      : "This license is not on the repository's allow list.",
                });
              }
              return findings;
            }),
          { concurrency: 5 },
        ).pipe(Effect.map((groups) => groups.flat()));

      const check = Effect.fn("SupplyChain.check")(function* (input: DependencyCheckInput) {
        const notes: Array<string> = [];
        const vulnerabilities = input.settings.dependencies
          ? yield* osvFindings(input.dependencies, input.settings).pipe(
              Effect.catch((error) =>
                Effect.sync(() => {
                  notes.push(`OSV lookup failed: ${String(error).slice(0, 160)}`);
                  return [] as ReadonlyArray<DependencyFinding>;
                }),
              ),
            )
          : [];
        const direct =
          input.settings.supplyChain ||
          input.settings.licenseDeny.length > 0 ||
          input.settings.licenseAllow.length > 0
            ? yield* directFindings(input.newDirect, input.settings)
            : [];
        if (input.dependencies.length > MAX_OSV_QUERIES) {
          notes.push(
            `Checked the first ${MAX_OSV_QUERIES} of ${input.dependencies.length} changed dependencies.`,
          );
        }
        return {
          findings: [...vulnerabilities, ...direct].toSorted(
            (left, right) =>
              Number(right.blocking) - Number(left.blocking) ||
              SEVERITY_RANK[right.severity] - SEVERITY_RANK[left.severity],
          ),
          checked: Math.min(input.dependencies.length, MAX_OSV_QUERIES),
          notes,
        } satisfies DependencyReport;
      });

      return SupplyChain.of({ check });
    }),
  );

  static readonly layer = SupplyChain.layerNoDeps.pipe(Layer.provide(FetchHttpClient.layer));
}

/** Pure: a stable id for a dependency finding, used to track it across scans. */
export const dependencyFindingKey = (finding: DependencyFinding): string =>
  [
    finding.kind,
    finding.ecosystem,
    finding.package,
    finding.version,
    finding.advisoryId ?? "",
  ].join(":");
