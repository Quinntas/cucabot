import { Predicate } from "effect";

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
  readonly status: "open" | "fixed" | "dismissed" | "resolved" | "unaddressed";
  readonly createdAt?: Date;
}

export interface RunFacts {
  readonly kind: string;
  readonly status: "succeeded" | "failed" | "skipped";
  readonly model: string | null;
  readonly durationMillis: number;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly usage?: unknown;
  readonly createdAt?: Date;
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
  const actedOn = findings.filter(
    (finding) => finding.status === "fixed" || finding.status === "resolved",
  ).length;
  const dismissed = findings.filter((finding) => finding.status === "dismissed").length;
  return {
    total: findings.length,
    bySeverity: countBy(findings, (finding) => finding.severity),
    byCategory: countBy(findings, (finding) => finding.category),
    acceptanceRate:
      actedOn + dismissed === 0 ? null : Math.round((actedOn / (actedOn + dismissed)) * 100) / 100,
  };
};

export interface CategoryAcceptance {
  readonly category: string;
  readonly total: number;
  readonly actedOn: number;
  readonly dismissed: number;
  readonly acceptanceRate: number | null;
}

const acceptanceOf = (group: ReadonlyArray<FindingFacts>) => {
  const actedOn = group.filter(
    (finding) => finding.status === "fixed" || finding.status === "resolved",
  ).length;
  const dismissed = group.filter((finding) => finding.status === "dismissed").length;
  return {
    total: group.length,
    actedOn,
    dismissed,
    acceptanceRate:
      actedOn + dismissed === 0 ? null : Math.round((actedOn / (actedOn + dismissed)) * 100) / 100,
  };
};

/** Pure: per-category signal-to-noise breakdown (sorted by total findings descending). */
export const categoryAcceptance = (
  findings: ReadonlyArray<FindingFacts>,
): ReadonlyArray<CategoryAcceptance> =>
  [...Map.groupBy(findings, (finding) => finding.category).entries()]
    .map(([category, group]) => ({ category, ...acceptanceOf(group) }))
    .toSorted((left, right) => right.total - left.total);

export interface SeverityAcceptance {
  readonly severity: string;
  readonly total: number;
  readonly actedOn: number;
  readonly dismissed: number;
  readonly acceptanceRate: number | null;
}

const SEVERITY_ORDER = ["critical", "high", "medium", "low", "info"];

/** Pure: per-severity signal-to-noise breakdown, most severe first. */
export const severityAcceptance = (
  findings: ReadonlyArray<FindingFacts>,
): ReadonlyArray<SeverityAcceptance> =>
  [...Map.groupBy(findings, (finding) => finding.severity).entries()]
    .map(([severity, group]) => ({ severity, ...acceptanceOf(group) }))
    .toSorted(
      (left, right) =>
        (SEVERITY_ORDER.indexOf(left.severity) + 1 || 99) -
        (SEVERITY_ORDER.indexOf(right.severity) + 1 || 99),
    );

export type CalibrationSuggestion =
  | { readonly kind: "mute_category"; readonly category: string; readonly reason: string }
  | { readonly kind: "lower_sensitivity"; readonly reason: string }
  | { readonly kind: "raise_sensitivity"; readonly reason: string };

/** Closed findings (acted on + dismissed) needed before suggesting a sensitivity change. */
export const CALIBRATION_MIN_CLOSED = 20;
/** Dismissals in one category needed before suggesting it be muted. */
export const CALIBRATION_MIN_DISMISSED = 5;

const percent = (rate: number) => `${Math.round(rate * 100)}%`;

/**
 * Pure: tuning suggestions from what the team fixed vs dismissed. Suggests muting a
 * category the team mostly dismisses (never security), lowering sensitivity when most
 * findings are dismissed, and raising it when nearly everything gets fixed.
 */
export const calibrationSuggestions = (
  findings: ReadonlyArray<FindingFacts>,
): ReadonlyArray<CalibrationSuggestion> => {
  const overall = acceptanceOf(findings);
  const closed = overall.actedOn + overall.dismissed;
  const sensitivity: ReadonlyArray<CalibrationSuggestion> =
    overall.acceptanceRate === null || closed < CALIBRATION_MIN_CLOSED
      ? []
      : overall.acceptanceRate < 0.3
        ? [
            {
              kind: "lower_sensitivity",
              reason: `Only ${percent(overall.acceptanceRate)} of ${closed} closed findings were acted on.`,
            },
          ]
        : overall.acceptanceRate >= 0.85
          ? [
              {
                kind: "raise_sensitivity",
                reason: `${percent(overall.acceptanceRate)} of ${closed} closed findings were acted on, so there's room for more.`,
              },
            ]
          : [];
  const mutes = categoryAcceptance(findings).flatMap((item): ReadonlyArray<CalibrationSuggestion> =>
    item.category !== "security" &&
    item.dismissed >= CALIBRATION_MIN_DISMISSED &&
    item.acceptanceRate !== null &&
    item.acceptanceRate < 0.25
      ? [
          {
            kind: "mute_category",
            category: item.category,
            reason: `${item.dismissed} of ${item.actedOn + item.dismissed} closed ${item.category} findings were dismissed.`,
          },
        ]
      : [],
  );
  return [...mutes, ...sensitivity];
};

export interface UsageTotals {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly estimatedCostUsd: number;
}

const numberField = (record: Readonly<Record<string, unknown>>, key: string): number => {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
};

/** Pure: aggregates LLM token & cost usage recorded on `agentRuns.details.usage`. */
export const usageTotals = (runs: ReadonlyArray<RunFacts>): UsageTotals => {
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let estimatedCostUsd = 0;
  for (const run of runs) {
    const raw = run.usage ?? run.details?.["usage"];
    if (!Predicate.isObject(raw) || Array.isArray(raw)) {
      continue;
    }
    inputTokens += numberField(raw, "inputTokens");
    outputTokens += numberField(raw, "outputTokens");
    cachedInputTokens += numberField(raw, "cachedInputTokens");
    estimatedCostUsd += numberField(raw, "estimatedCostUsd");
  }
  return {
    inputTokens,
    outputTokens,
    cachedInputTokens,
    estimatedCostUsd: Math.round(estimatedCostUsd * 10_000) / 10_000,
  };
};

export type SpendState = "uncapped" | "ok" | "warning" | "over";

export interface SpendStatus {
  readonly state: SpendState;
  readonly spentUsd: number;
  readonly capUsd: number | null;
  readonly warnPercent: number;
  readonly overCap: "downgrade" | "pause";
  /** Spend as a share of the cap (0–∞), or null when uncapped. */
  readonly ratio: number | null;
}

export const DEFAULT_SPEND_WARN_PERCENT = 80;

export type SpendDecision =
  | { readonly _tag: "Use"; readonly tier: "review" | "fast" }
  | { readonly _tag: "Pause"; readonly message: string };

/**
 * Pure: which model tier LLM work may use under the spend cap. Over the cap,
 * `pause` stops it and `downgrade` (the default) moves review work to the fast model.
 */
export const spendDecision = (status: SpendStatus, tier: "review" | "fast"): SpendDecision => {
  if (status.state !== "over") {
    return { _tag: "Use", tier };
  }
  if (status.overCap === "pause") {
    return {
      _tag: "Pause",
      message: `The monthly LLM spend cap ($${(status.capUsd ?? 0).toFixed(2)}) is reached. An admin can raise it on the Operations page.`,
    };
  }
  return { _tag: "Use", tier: "fast" };
};

/** Pure: where this month's estimated spend stands against the configured cap. */
export const spendStatus = (
  spentUsd: number,
  settings:
    | {
        readonly monthlyCapUsd: number;
        readonly warnPercent?: number;
        readonly overCap?: "downgrade" | "pause";
      }
    | undefined,
): SpendStatus => {
  const spent = Math.round(spentUsd * 10_000) / 10_000;
  const warnPercent = settings?.warnPercent ?? DEFAULT_SPEND_WARN_PERCENT;
  const overCap = settings?.overCap ?? "downgrade";
  if (settings === undefined || !(settings.monthlyCapUsd > 0)) {
    return { state: "uncapped", spentUsd: spent, capUsd: null, warnPercent, overCap, ratio: null };
  }
  const ratio = spent / settings.monthlyCapUsd;
  return {
    state: ratio >= 1 ? "over" : ratio * 100 >= warnPercent ? "warning" : "ok",
    spentUsd: spent,
    capUsd: settings.monthlyCapUsd,
    warnPercent,
    overCap,
    ratio: Math.round(ratio * 1000) / 1000,
  };
};

/** Pure: the first instant of the UTC calendar month containing `now`. */
export const monthStart = (now: number): Date => {
  const date = new Date(now);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
};

export interface TrendBucket {
  readonly bucket: string;
  readonly reviews: number;
  readonly findings: number;
  readonly actedOn: number;
  readonly dismissed: number;
}

const bucketKey = (date: Date, weekly: boolean): string => {
  const copy = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  if (weekly) {
    const day = copy.getUTCDay();
    const diff = day === 0 ? -6 : 1 - day;
    copy.setUTCDate(copy.getUTCDate() + diff);
  }
  return copy.toISOString().slice(0, 10);
};

/** Pure: time-series buckets (daily for <= 14d, weekly for longer windows). */
export const trendBuckets = (
  sinceDays: number,
  findings: ReadonlyArray<FindingFacts>,
  runs: ReadonlyArray<RunFacts>,
): ReadonlyArray<TrendBucket> => {
  const weekly = sinceDays > 14;
  const buckets = new Map<
    string,
    { reviews: number; findings: number; actedOn: number; dismissed: number }
  >();
  const ensure = (key: string) => {
    const existing = buckets.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const created = { reviews: 0, findings: 0, actedOn: 0, dismissed: 0 };
    buckets.set(key, created);
    return created;
  };
  for (const run of runs) {
    if (run.kind === "review" && run.status === "succeeded" && run.createdAt !== undefined) {
      ensure(bucketKey(run.createdAt, weekly)).reviews += 1;
    }
  }
  for (const finding of findings) {
    if (finding.createdAt === undefined) {
      continue;
    }
    const entry = ensure(bucketKey(finding.createdAt, weekly));
    entry.findings += 1;
    if (finding.status === "fixed" || finding.status === "resolved") {
      entry.actedOn += 1;
    } else if (finding.status === "dismissed") {
      entry.dismissed += 1;
    }
  }
  return [...buckets.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([bucket, stats]) => ({ bucket, ...stats }));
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
  readonly usage: UsageTotals;
  readonly trends: ReadonlyArray<TrendBucket>;
  readonly categoryAcceptance: ReadonlyArray<CategoryAcceptance>;
  readonly severityAcceptance: ReadonlyArray<SeverityAcceptance>;
  readonly calibration: ReadonlyArray<CalibrationSuggestion>;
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
  usage: usageTotals(runs),
  trends: trendBuckets(sinceDays, findings, runs),
  categoryAcceptance: categoryAcceptance(findings),
  severityAcceptance: severityAcceptance(findings),
  calibration: calibrationSuggestions(findings),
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
