export interface PullFacts {
  readonly number: number;
  readonly repoId: number;
  readonly author: string;
  readonly state: "open" | "closed" | "merged";
  readonly openedAt: Date;
  readonly firstReviewAt: Date | null;
  readonly mergedAt: Date | null;
}

export interface FindingFacts {
  readonly severity: string;
  readonly category: string;
  readonly status: "open" | "fixed" | "dismissed" | "resolved";
}

export interface RunFacts {
  readonly kind: string;
  readonly status: "succeeded" | "failed" | "skipped";
  readonly model: string | null;
  readonly durationMillis: number;
}

export interface Distribution {
  readonly count: number;
  readonly medianHours: number | null;
  readonly p75Hours: number | null;
}

const HOUR = 60 * 60 * 1000;

const percentile = (sorted: ReadonlyArray<number>, fraction: number): number | null => {
  if (sorted.length === 0) {
    return null;
  }
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] ?? null;
};

const round = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);

/** Pure: median and p75 (in hours) of a set of durations in milliseconds. */
export const distribution = (durations: ReadonlyArray<number>): Distribution => {
  const sorted = durations
    .map((duration) => duration / HOUR)
    .toSorted((left, right) => left - right);
  return {
    count: sorted.length,
    medianHours: round(percentile(sorted, 0.5)),
    p75Hours: round(percentile(sorted, 0.75)),
  };
};

const between = (start: Date, end: Date | null): ReadonlyArray<number> =>
  end === null ? [] : [Math.max(0, end.getTime() - start.getTime())];

export interface CycleTime {
  readonly timeToFirstReview: Distribution;
  readonly reviewToMerge: Distribution;
  readonly timeToMerge: Distribution;
}

/** Pure: PR cycle time breakdown. */
export const cycleTime = (pulls: ReadonlyArray<PullFacts>): CycleTime => ({
  timeToFirstReview: distribution(
    pulls.flatMap((pull) => between(pull.openedAt, pull.firstReviewAt)),
  ),
  reviewToMerge: distribution(
    pulls.flatMap((pull) =>
      pull.firstReviewAt === null ? [] : between(pull.firstReviewAt, pull.mergedAt),
    ),
  ),
  timeToMerge: distribution(pulls.flatMap((pull) => between(pull.openedAt, pull.mergedAt))),
});

const countBy = <A>(
  items: ReadonlyArray<A>,
  key: (item: A) => string,
): Readonly<Record<string, number>> =>
  Object.fromEntries(
    [...Map.groupBy(items, key).entries()].map(([group, members]) => [group, members.length]),
  );

export interface FindingStats {
  readonly total: number;
  readonly bySeverity: Readonly<Record<string, number>>;
  readonly byCategory: Readonly<Record<string, number>>;
  /** Share of resolved findings the team acted on (fixed vs dismissed). */
  readonly acceptanceRate: number | null;
}

export const findingStats = (findings: ReadonlyArray<FindingFacts>): FindingStats => {
  const fixed = findings.filter((finding) => finding.status === "fixed").length;
  const dismissed = findings.filter((finding) => finding.status === "dismissed").length;
  return {
    total: findings.length,
    bySeverity: countBy(findings, (finding) => finding.severity),
    byCategory: countBy(findings, (finding) => finding.category),
    acceptanceRate:
      fixed + dismissed === 0 ? null : Math.round((fixed / (fixed + dismissed)) * 100) / 100,
  };
};

export interface ContributorStats {
  readonly author: string;
  readonly opened: number;
  readonly merged: number;
  readonly medianHoursToMerge: number | null;
}

export const contributors = (pulls: ReadonlyArray<PullFacts>): ReadonlyArray<ContributorStats> =>
  [...Map.groupBy(pulls, (pull) => pull.author).entries()]
    .map(([author, owned]) => ({
      author,
      opened: owned.length,
      merged: owned.filter((pull) => pull.state === "merged").length,
      medianHoursToMerge: cycleTime(owned).timeToMerge.medianHours,
    }))
    .toSorted((left, right) => right.opened - left.opened);

export interface AgentStats {
  readonly kind: string;
  readonly runs: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly averageSeconds: number;
}

export const agentStats = (runs: ReadonlyArray<RunFacts>): ReadonlyArray<AgentStats> =>
  [...new Set(runs.map((run) => run.kind))].map((kind) => {
    const ofKind = runs.filter((run) => run.kind === kind);
    return {
      kind,
      runs: ofKind.length,
      succeeded: ofKind.filter((run) => run.status === "succeeded").length,
      failed: ofKind.filter((run) => run.status === "failed").length,
      averageSeconds:
        Math.round(ofKind.reduce((sum, run) => sum + run.durationMillis, 0) / ofKind.length / 100) /
        10,
    };
  });

export interface Overview {
  readonly sinceDays: number;
  readonly pulls: { readonly opened: number; readonly merged: number; readonly open: number };
  readonly cycleTime: CycleTime;
  readonly findings: FindingStats;
  readonly contributors: ReadonlyArray<ContributorStats>;
  readonly agents: ReadonlyArray<AgentStats>;
  readonly models: Readonly<Record<string, number>>;
}

export const overview = (
  sinceDays: number,
  pulls: ReadonlyArray<PullFacts>,
  findings: ReadonlyArray<FindingFacts>,
  runs: ReadonlyArray<RunFacts>,
): Overview => ({
  sinceDays,
  pulls: {
    opened: pulls.length,
    merged: pulls.filter((pull) => pull.state === "merged").length,
    open: pulls.filter((pull) => pull.state === "open").length,
  },
  cycleTime: cycleTime(pulls),
  findings: findingStats(findings),
  contributors: contributors(pulls),
  agents: agentStats(runs),
  models: countBy(
    runs.filter((run) => run.model !== null),
    (run) => run.model ?? "",
  ),
});

const hours = (value: number | null) => (value === null ? "n/a" : `${value}h`);

/** Pure: weekly Slack digest text. */
export const digestText = (account: string, data: Overview): string =>
  [
    `*cucabot weekly digest — ${account}* (last ${data.sinceDays} days)`,
    `• PRs: ${data.pulls.opened} opened, ${data.pulls.merged} merged, ${data.pulls.open} still open`,
    `• Cycle time: first review ${hours(data.cycleTime.timeToFirstReview.medianHours)} · merge ${hours(data.cycleTime.timeToMerge.medianHours)} (median)`,
    `• Findings: ${data.findings.total}${data.findings.acceptanceRate === null ? "" : ` · ${Math.round(data.findings.acceptanceRate * 100)}% acted on`}`,
    ...data.agents.map((agent) => `• ${agent.kind}: ${agent.succeeded}/${agent.runs} succeeded`),
  ].join("\n");
