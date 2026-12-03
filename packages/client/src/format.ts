/** Pure formatting helpers shared by dashboard views (see style guide → Content). */

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86_400;

/** `42s`, `3m`, `2.4h`, `1.5d`. */
export const formatDuration = (seconds: number): string => {
  if (seconds < MINUTE) {
    return `${Math.round(seconds)}s`;
  }
  if (seconds < HOUR) {
    return `${Math.round(seconds / MINUTE)}m`;
  }
  if (seconds < DAY) {
    return `${(seconds / HOUR).toFixed(1)}h`;
  }
  return `${(seconds / DAY).toFixed(1)}d`;
};

export const formatHours = (hours: number | null): string =>
  hours === null ? "—" : formatDuration(hours * HOUR);

export const formatPercent = (ratio: number | null): string =>
  ratio === null ? "—" : `${Math.round(ratio * 100)}%`;

export const formatNumber = (value: number): string => new Intl.NumberFormat("en").format(value);

/** Relative within 7 days ("3h ago"), absolute after ("Dec 1, 2026"). */
export const formatTimestamp = (iso: string, now: number = Date.now()): string => {
  const then = new Date(iso).getTime();
  const seconds = Math.max(0, (now - then) / 1000);
  if (seconds < 45) {
    return "just now";
  }
  if (seconds < 7 * DAY) {
    return `${formatDuration(seconds).replace(/\.\d/, "")} ago`;
  }
  return new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" }).format(
    new Date(then),
  );
};

export const shortSha = (sha: string | null): string => (sha === null ? "—" : sha.slice(0, 7));

export const AGENT_RUN_LABELS: Readonly<Record<string, string>> = {
  review: "Review",
  summary: "Summary",
  ci_fix: "CI fix",
  review_fix: "Review fix",
  dependency_bundle: "Dependency bundle",
  release_notes: "Release notes",
  compliance: "Compliance scan",
  answer: "Answer",
  index: "Code graph index",
  memory: "Memory",
  digest: "Digest",
  sync_installation: "Sync installation",
  cleanup_review: "Cleanup review",
  sync_shared_rules: "Sync shared rules",
};

export const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
export type Severity = (typeof SEVERITIES)[number];
