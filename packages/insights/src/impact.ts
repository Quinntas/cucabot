import type { FindingFacts } from "./metrics.ts";

/** A finding with enough detail to show on the Impact page. */
export interface ImpactFinding extends FindingFacts {
  readonly id: string;
  readonly repoId: number;
  readonly repo: string;
  readonly prNumber: number;
  readonly title: string;
  readonly blocker: boolean;
  readonly path: string;
  readonly updatedAt: Date;
}

/** Usage counters of one learned rule. */
export interface RuleFacts {
  readonly id: string;
  readonly pattern: string;
  readonly category: string;
  readonly state: string;
  readonly appliedCount: number;
  readonly reinforcedCount: number;
  readonly weakenedCount: number;
}

export interface ImpactTotals {
  readonly findings: number;
  /** Fixed in a later commit (seen by the bot) or resolved by a person. */
  readonly fixed: number;
  readonly dismissed: number;
  /** Still open when the pull request merged. */
  readonly unaddressed: number;
  readonly open: number;
  readonly blockersCaught: number;
  readonly blockersFixed: number;
}

export interface ImpactBucket {
  readonly key: string;
  readonly total: number;
  readonly fixed: number;
  readonly resolutionRate: number | null;
}

export interface ImpactWeek {
  /** ISO date (YYYY-MM-DD) of the week's Monday, UTC. */
  readonly week: string;
  readonly found: number;
  readonly fixed: number;
}

export interface ImpactRule extends RuleFacts {
  /** reinforced / (reinforced + weakened); null before any signal. */
  readonly hitRate: number | null;
}

export interface Impact {
  readonly sinceDays: number;
  readonly totals: ImpactTotals;
  /**
   * Share of settled findings that were fixed:
   * fixed / (fixed + dismissed + unaddressed). Open findings are not settled yet.
   */
  readonly resolutionRate: number | null;
  readonly bySeverity: ReadonlyArray<ImpactBucket>;
  readonly byCategory: ReadonlyArray<ImpactBucket>;
  readonly weekly: ReadonlyArray<ImpactWeek>;
  readonly recentFixes: ReadonlyArray<ImpactFinding>;
  readonly topRules: ReadonlyArray<ImpactRule>;
}

const SEVERITY_ORDER = ["critical", "high", "medium", "low", "info"];
const DAY = 24 * 60 * 60 * 1000;

const ratio = (part: number, whole: number) =>
  whole === 0 ? null : Math.round((part / whole) * 100) / 100;

export const isFixed = (finding: Pick<FindingFacts, "status">) =>
  finding.status === "fixed" || finding.status === "resolved";

const settled = (finding: Pick<FindingFacts, "status">) =>
  isFixed(finding) || finding.status === "dismissed" || finding.status === "unaddressed";

/** Pure: fixed share of settled findings, or null when none settled yet. */
export const resolutionRate = (findings: ReadonlyArray<Pick<FindingFacts, "status">>) =>
  ratio(findings.filter(isFixed).length, findings.filter(settled).length);

const buckets = (
  findings: ReadonlyArray<FindingFacts>,
  key: (finding: FindingFacts) => string,
): ReadonlyArray<ImpactBucket> =>
  [...Map.groupBy(findings, key).entries()].map(([group, members]) => ({
    key: group,
    total: members.length,
    fixed: members.filter(isFixed).length,
    resolutionRate: resolutionRate(members),
  }));

/** Pure: the Monday (UTC) that starts the week holding `date`, as YYYY-MM-DD. */
export const weekOf = (date: Date): string => {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const offset = (day.getUTCDay() + 6) % 7;
  return new Date(day.getTime() - offset * DAY).toISOString().slice(0, 10);
};

const weekly = (findings: ReadonlyArray<ImpactFinding>): ReadonlyArray<ImpactWeek> => {
  const found = Map.groupBy(
    findings.filter((finding) => finding.createdAt !== undefined),
    (finding) => weekOf(finding.createdAt ?? finding.updatedAt),
  );
  const fixed = Map.groupBy(findings.filter(isFixed), (finding) => weekOf(finding.updatedAt));
  return [...new Set([...found.keys(), ...fixed.keys()])].toSorted().map((week) => ({
    week,
    found: found.get(week)?.length ?? 0,
    fixed: fixed.get(week)?.length ?? 0,
  }));
};

/** Pure: the Impact page figures. */
export const impact = (
  sinceDays: number,
  findings: ReadonlyArray<ImpactFinding>,
  rules: ReadonlyArray<RuleFacts>,
): Impact => {
  const blockers = findings.filter((finding) => finding.blocker);
  return {
    sinceDays,
    totals: {
      findings: findings.length,
      fixed: findings.filter(isFixed).length,
      dismissed: findings.filter((finding) => finding.status === "dismissed").length,
      unaddressed: findings.filter((finding) => finding.status === "unaddressed").length,
      open: findings.filter((finding) => finding.status === "open").length,
      blockersCaught: blockers.length,
      blockersFixed: blockers.filter(isFixed).length,
    },
    resolutionRate: resolutionRate(findings),
    bySeverity: buckets(findings, (finding) => finding.severity).toSorted(
      (left, right) =>
        (SEVERITY_ORDER.indexOf(left.key) + 1 || 99) -
        (SEVERITY_ORDER.indexOf(right.key) + 1 || 99),
    ),
    byCategory: buckets(findings, (finding) => finding.category).toSorted(
      (left, right) => right.total - left.total,
    ),
    weekly: weekly(findings),
    recentFixes: findings
      .filter(isFixed)
      .toSorted((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime())
      .slice(0, 10),
    topRules: rules
      .map((rule) => ({
        ...rule,
        hitRate: ratio(rule.reinforcedCount, rule.reinforcedCount + rule.weakenedCount),
      }))
      .filter((rule) => rule.appliedCount + rule.reinforcedCount + rule.weakenedCount > 0)
      .toSorted(
        (left, right) =>
          right.reinforcedCount - left.reinforcedCount || right.appliedCount - left.appliedCount,
      )
      .slice(0, 10),
  };
};
