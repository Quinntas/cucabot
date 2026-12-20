/** Deterministic checks and side effects around a review: dependencies, IaC, labels. */
import type { RepoConfig } from "@cucabot/config";
import { dirname, isWithinDirectory } from "@cucabot/core";
import type { ChangedFile, GitHubClient, GitHubError, RepoCoordinates } from "@cucabot/github";
import {
  type Dependency,
  type DependencyReport,
  emptyDependencyReport,
  type IacFinding,
  isDependencyFile,
  isLockfile,
  type LocatedDependency,
  mayBeIac,
  packageDependenciesChanged,
  parseDependencyFile,
  scanIacChanges,
  SupplyChain,
} from "@cucabot/security";
import { Clock, Effect, Option } from "effect";
import type { ReviewFinding } from "../finding.ts";
import { isManifestPath, type MergeRisk, reviewSize } from "../policy.ts";
import {
  CODEOWNERS_PATHS,
  labelChanges,
  ownersOf,
  parseCodeOwners,
  type RankedReviewer,
  rankReviewers,
  recencyWeight,
  type ReviewerSignal,
  riskLabel,
  sizeLabel,
} from "../routing.ts";

/** Per-side limit for current dependency files and removed lockfile baselines. */
const MAX_DEPENDENCY_FILES = 12;
/** Most files read for IaC checks per review. */
const MAX_IAC_FILES = 40;

/** Pure: a deterministic IaC finding in the shape review passes return. */
export const iacToFinding = (finding: IacFinding): ReviewFinding => ({
  path: finding.path,
  line: finding.line,
  endLine: null,
  severity: finding.severity,
  category: "security",
  blocker: finding.severity === "critical",
  confidence: 0.9,
  title: finding.title,
  explanation: `${finding.explanation} (rule \`${finding.ruleId}\`)`,
  impact: finding.impact,
  suggestion: null,
  evidence: "traced",
});

/** IaC findings on the lines this change added. Never fails. */
export const iacFindings = (
  files: ReadonlyArray<ChangedFile>,
  config: RepoConfig,
  readFile: (path: string) => Effect.Effect<Option.Option<string>, GitHubError>,
): Effect.Effect<ReadonlyArray<ReviewFinding>> => {
  if (!config.security.iac) {
    return Effect.succeed([]);
  }
  const candidates = files
    .filter((file) => file.status !== "removed" && mayBeIac(file.path))
    .slice(0, MAX_IAC_FILES);
  return Effect.forEach(
    candidates,
    (file) =>
      readFile(file.path).pipe(
        Effect.map((content) => Option.map(content, (text) => [file.path, text] as const)),
        Effect.orElseSucceed(() => Option.none<readonly [string, string]>()),
      ),
    { concurrency: 4 },
  ).pipe(
    Effect.map((loaded) =>
      scanIacChanges(candidates, new Map(loaded.flatMap(Option.toArray))).map(iacToFinding),
    ),
  );
};

const lockfilesFirst = (files: ReadonlyArray<ChangedFile>): ReadonlyArray<ChangedFile> =>
  files.toSorted((left, right) => Number(isLockfile(right.path)) - Number(isLockfile(left.path)));

const versionKey = (dep: Dependency) => `${dep.ecosystem}:${dep.name}@${dep.version}`;

const dedupeLocated = (
  deps: ReadonlyArray<LocatedDependency>,
): ReadonlyArray<LocatedDependency> => {
  const byKey = new Map<string, LocatedDependency>();
  for (const dep of deps) {
    const key = versionKey(dep);
    const existing = byKey.get(key);
    if (existing === undefined || (!existing.direct && dep.direct)) {
      byKey.set(key, dep);
    }
  }
  return [...byKey.values()];
};

/**
 * Added or upgraded dependencies across changed manifests and lockfiles, checked against
 * OSV and the license and supply-chain policy. Never fails; skipped without the service.
 */
export const dependencyReport = (input: {
  readonly files: ReadonlyArray<ChangedFile>;
  readonly config: RepoConfig;
  readonly readHead: (path: string) => Effect.Effect<Option.Option<string>, GitHubError>;
  readonly readBase: (path: string) => Effect.Effect<Option.Option<string>, GitHubError>;
}): Effect.Effect<DependencyReport> =>
  Effect.gen(function* () {
    const { security } = input.config;
    const supplyChain = yield* Effect.serviceOption(SupplyChain);
    const scan =
      Option.isSome(supplyChain) &&
      (security.dependencies ||
        security.supplyChain ||
        security.licenseDeny.length > 0 ||
        security.licenseAllow.length > 0);
    const manifests = input.files.filter((file) => isManifestPath(file.path));
    if (manifests.length === 0) return emptyDependencyReport;

    // Keep package.json risk accurate even when registry lookups are disabled.
    const candidates = lockfilesFirst(
      manifests.filter((file) =>
        scan ? isDependencyFile(file.path) : /(^|\/)package\.json$/.test(file.path),
      ),
    );
    const active = candidates.filter((file) => file.status !== "removed");
    const removed = candidates.filter((file) => file.status === "removed" && isLockfile(file.path));
    const read = (reader: typeof input.readHead, path: string) =>
      reader(path).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      );
    const entries = yield* Effect.forEach(
      [...active.slice(0, MAX_DEPENDENCY_FILES), ...removed.slice(0, MAX_DEPENDENCY_FILES)],
      (file) =>
        Effect.gen(function* () {
          const basePath = file.previousPath ?? file.path;
          const base = file.status === "added" ? undefined : yield* read(input.readBase, basePath);
          const head =
            file.status === "removed" ? undefined : yield* read(input.readHead, file.path);
          const unreadable =
            (file.status !== "added" && base === undefined) ||
            (file.status !== "removed" && head === undefined);
          const before = base === undefined ? [] : parseDependencyFile(basePath, base);
          const after = head === undefined ? [] : parseDependencyFile(file.path, head);
          const versions = new Set(before.map(versionKey));
          const names = new Set(before.map((dep) => dep.name));
          const changed =
            !unreadable &&
            !isLockfile(file.path) &&
            (/(^|\/)package\.json$/.test(file.path)
              ? packageDependenciesChanged(base ?? "{}", head ?? "{}")
              : before.length !== after.length ||
                after.some((dep) => !versions.has(versionKey(dep))));
          return { file, versions, names, after, changed, unreadable };
        }),
      { concurrency: 4 },
    );

    // Compare a replacement lockfile to the old format in the same directory.
    // Don't let an unrelated workspace's existing version hide an upgrade.
    const locks = new Map<string, { before: Set<string>; after: Set<string> }>();
    for (const { file, versions, after } of entries) {
      if (!isLockfile(file.path)) continue;
      const dir = dirname(file.path);
      const lock = locks.get(dir) ?? { before: new Set<string>(), after: new Set<string>() };
      for (const key of versions) lock.before.add(key);
      for (const dep of after) lock.after.add(versionKey(dep));
      locks.set(dir, lock);
    }
    const directories = [...locks.keys()].toSorted((a, b) => b.length - a.length);
    const added: Array<LocatedDependency> = [];
    const direct: Array<LocatedDependency> = [];
    for (const { file, versions, names, after } of entries) {
      const directory = directories.find((dir) => isWithinDirectory(dir, file.path));
      const baseline = directory === undefined ? undefined : locks.get(directory)?.before;
      for (const dep of after) {
        const key = versionKey(dep);
        const upgrade = dep.direct && names.has(dep.name);
        if (!versions.has(key) && (upgrade || !baseline?.has(key))) {
          added.push({ ...dep, path: file.path });
        }
        // A newly declared direct dependency still needs license and install-script checks.
        if (dep.direct && !names.has(dep.name)) direct.push({ ...dep, path: file.path });
      }
    }
    const report =
      scan && (added.length > 0 || direct.length > 0)
        ? yield* supplyChain.value.check({
            dependencies: dedupeLocated(added),
            newDirect: dedupeLocated(direct),
            settings: security,
          })
        : emptyDependencyReport;
    const notes = [...report.notes];
    if (scan && entries.some((entry) => entry.unreadable)) {
      notes.push("Some dependency files could not be read. The comparison may be incomplete.");
    }
    if (scan && entries.length < active.length + removed.length) {
      notes.push(
        `Dependency checks covered ${entries.length} of ${active.length + removed.length} files, prioritizing lockfiles.`,
      );
    }
    const changed =
      entries.some((entry) => entry.changed) ||
      [...locks.values()].some(
        ({ before, after }) =>
          before.size !== after.size || [...after].some((key) => !before.has(key)),
      ) ||
      manifests.some((file) => file.status === "removed" && !isLockfile(file.path));
    const complete =
      entries.length === manifests.length && !entries.some((entry) => entry.unreadable);
    return { ...report, notes, ...(changed || complete ? { dependenciesChanged: changed } : {}) };
  });

/**
 * Keeps the PR's `size/*` and `risk/*` labels current. Best effort: label errors are
 * logged and never fail the review.
 */
export const syncRoutingLabels = (input: {
  readonly client: GitHubClient;
  readonly coordinates: RepoCoordinates;
  readonly number: number;
  readonly currentLabels: ReadonlyArray<string>;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly risk: MergeRisk;
}): Effect.Effect<void> => {
  const changed = reviewSize(input.files).lines;
  const { add, remove } = labelChanges(input.currentLabels, [
    sizeLabel(changed),
    riskLabel(input.risk.level),
  ]);
  return Effect.gen(function* () {
    yield* Effect.forEach(
      remove,
      (name) => input.client.removeLabel(input.coordinates, input.number, name),
      { discard: true },
    );
    if (add.length > 0) {
      yield* Effect.forEach(add, (label) => input.client.ensureLabel(input.coordinates, label), {
        discard: true,
      });
      yield* input.client.addLabels(
        input.coordinates,
        input.number,
        add.map((label) => label.name),
      );
    }
  }).pipe(
    Effect.catch((error) => Effect.logWarning(`Could not update routing labels: ${error.message}`)),
  );
};

/** Changed files whose history is read to find people who know the code. */
const HISTORY_FILES = 6;
/** Import dependents whose maintainers also count. */
const DEPENDENT_FILES = 3;

export interface ReviewerRouting {
  readonly reviewers: ReadonlyArray<RankedReviewer>;
  /** Reviewers GitHub accepted as review requests (assign mode). */
  readonly assigned: ReadonlyArray<string>;
}

/**
 * Ranks people who know the changed code (CODEOWNERS, recent commits on the changed
 * files and on files that import them) and, in assign mode, requests their review.
 * Best effort: lookups that fail are skipped and the review goes on.
 */
export const suggestReviewers = (input: {
  readonly client: GitHubClient;
  readonly coordinates: RepoCoordinates;
  readonly number: number;
  readonly baseRef: string;
  readonly author: string;
  readonly requested: ReadonlyArray<string>;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly dependents: ReadonlyArray<{ readonly path: string }>;
  readonly settings: RepoConfig["routing"];
}): Effect.Effect<ReviewerRouting> =>
  Effect.gen(function* () {
    const slots = input.settings.maxReviewers - input.requested.length;
    if (input.settings.reviewers === "off" || slots <= 0) {
      return { reviewers: [], assigned: [] };
    }
    const signals: Array<ReviewerSignal> = [];
    const codeOwners = yield* Effect.forEach(CODEOWNERS_PATHS, (path) =>
      input.client
        .getFileContent(input.coordinates, path, input.baseRef)
        .pipe(Effect.orElseSucceed(() => Option.none<string>())),
    ).pipe(Effect.map(Option.firstSomeOf));
    if (Option.isSome(codeOwners)) {
      const rules = parseCodeOwners(codeOwners.value);
      for (const file of input.files) {
        for (const owner of ownersOf(rules, file.path)) {
          signals.push({ login: owner, weight: 3, reason: `code owner of \`${file.path}\`` });
        }
      }
    }
    const busiest = input.files
      .filter((file) => file.status !== "added")
      .toSorted(
        (left, right) => right.additions + right.deletions - (left.additions + left.deletions),
      )
      .slice(0, HISTORY_FILES)
      .map((file) => ({ path: file.path, weight: 1, reason: `recently changed \`${file.path}\`` }));
    const dependents = input.dependents.slice(0, DEPENDENT_FILES).map((dependent) => ({
      path: dependent.path,
      weight: 0.5,
      reason: `maintains \`${dependent.path}\`, which imports this code`,
    }));
    const now = yield* Clock.currentTimeMillis;
    const histories = yield* Effect.forEach(
      [...busiest, ...dependents],
      (entry) =>
        input.client.listCommitsForPath(input.coordinates, entry.path, 20).pipe(
          Effect.map((commits) => ({ entry, commits })),
          Effect.orElseSucceed(() => ({ entry, commits: [] })),
        ),
      { concurrency: 3 },
    );
    for (const { entry, commits } of histories) {
      for (const commit of commits) {
        const login = commit.author?.login;
        const date = commit.commit.author?.date;
        if (login === undefined || date === undefined || commit.author?.type === "Bot") {
          continue;
        }
        signals.push({
          login,
          weight: entry.weight * recencyWeight(date, now),
          reason: entry.reason,
        });
      }
    }
    const reviewers = rankReviewers(signals, input.author, slots, input.requested);
    if (input.settings.reviewers !== "assign" || reviewers.length === 0) {
      return { reviewers, assigned: [] };
    }
    const assigned = yield* input.client
      .requestReviewers(
        input.coordinates,
        input.number,
        reviewers.map((reviewer) => reviewer.login),
      )
      .pipe(
        Effect.as(reviewers.map((reviewer) => reviewer.login)),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not request reviewers", cause).pipe(
            Effect.as<ReadonlyArray<string>>([]),
          ),
        ),
      );
    return { reviewers, assigned };
  });
