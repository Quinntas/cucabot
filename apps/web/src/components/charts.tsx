import { AGENT_RUN_LABELS, SEVERITIES } from "@cucabot/client";
import type { ImpactView, OverviewView } from "@cucabot/contract";
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@cucabot/ui/components/chart";
import { cn } from "@cucabot/ui/lib/utils";
import { Bar, BarChart, CartesianGrid, Cell, XAxis, YAxis } from "recharts";

const axisProps = {
  tickLine: false,
  axisLine: false,
  tick: { fontSize: 12, fontFamily: "var(--font-mono)" },
} as const;

/** Keeps bars from ballooning when a chart only has one or two buckets. */
const MAX_BAR_SIZE = 48;

/** Recharts sorts legend items alphabetically; keep them in the config's (bar) order. */
const configOrder =
  (config: ChartConfig) =>
  (item: { readonly dataKey?: unknown }): number =>
    Object.keys(config).indexOf(String(item.dataKey));

/** Fixed height by default; pass `fill` classes to grow with a stretched card. */
const chartClassName = (className: string | undefined) => cn("h-56 w-full", className);

const SEVERITY_LABELS: Readonly<Record<string, string>> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  info: "Info",
};

const severityConfig = {
  count: { label: "Findings" },
  critical: { label: "Critical", color: "var(--severity-critical)" },
  high: { label: "High", color: "var(--severity-high)" },
  medium: { label: "Medium", color: "var(--severity-medium)" },
  low: { label: "Low", color: "var(--severity-low)" },
  info: { label: "Info", color: "var(--severity-info)" },
} satisfies ChartConfig;

/** Horizontal bars, one per severity, in severity order. */
export function FindingsBySeverityChart({
  bySeverity,
}: {
  readonly bySeverity: OverviewView["findings"]["bySeverity"];
}) {
  const data = SEVERITIES.map((severity) => ({ severity, count: bySeverity[severity] ?? 0 }));
  return (
    <ChartContainer config={severityConfig} className="h-56 w-full">
      <BarChart data={data} layout="vertical" margin={{ left: 8, right: 16 }}>
        <XAxis type="number" hide allowDecimals={false} />
        <YAxis
          type="category"
          dataKey="severity"
          width={72}
          {...axisProps}
          tickFormatter={(value: string) => SEVERITY_LABELS[value] ?? value}
        />
        <ChartTooltip cursor={false} content={<ChartTooltipContent hideLabel />} />
        <Bar dataKey="count" radius={4} maxBarSize={MAX_BAR_SIZE}>
          {data.map((entry) => (
            <Cell key={entry.severity} fill={`var(--color-${entry.severity})`} />
          ))}
        </Bar>
      </BarChart>
    </ChartContainer>
  );
}

const categoryConfig = {
  count: { label: "Findings", color: "var(--chart-2)" },
} satisfies ChartConfig;

export function FindingsByCategoryChart({
  byCategory,
}: {
  readonly byCategory: OverviewView["findings"]["byCategory"];
}) {
  const data = Object.entries(byCategory)
    .map(([category, count]) => ({ category, count }))
    .toSorted((left, right) => right.count - left.count)
    .slice(0, 8);
  return (
    <ChartContainer config={categoryConfig} className="h-56 w-full">
      {/* Horizontal so long names ("error-handling") are never clipped. */}
      <BarChart data={data} layout="vertical" margin={{ left: 8, right: 16 }}>
        <XAxis type="number" hide allowDecimals={false} />
        <YAxis type="category" dataKey="category" width={112} interval={0} {...axisProps} />
        <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
        <Bar dataKey="count" fill="var(--color-count)" radius={4} maxBarSize={MAX_BAR_SIZE} />
      </BarChart>
    </ChartContainer>
  );
}

const runsConfig = {
  succeeded: { label: "Succeeded", color: "var(--chart-1)" },
  failed: { label: "Failed", color: "var(--destructive)" },
} satisfies ChartConfig;

/** Stacked bars of agent runs per kind. */
export function AgentRunsChart({
  agents,
  className,
}: {
  readonly agents: OverviewView["agents"];
  readonly className?: string;
}) {
  const data = agents.map((agent) => ({
    kind: AGENT_RUN_LABELS[agent.kind] ?? agent.kind,
    succeeded: agent.succeeded,
    failed: agent.failed,
  }));
  return (
    <ChartContainer config={runsConfig} className={chartClassName(className)}>
      <BarChart data={data} margin={{ top: 8 }}>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis dataKey="kind" {...axisProps} interval={0} />
        <YAxis {...axisProps} allowDecimals={false} width={32} />
        <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
        <ChartLegend content={<ChartLegendContent />} itemSorter={configOrder(runsConfig)} />
        <Bar
          dataKey="succeeded"
          stackId="runs"
          fill="var(--color-succeeded)"
          radius={[0, 0, 4, 4]}
          maxBarSize={MAX_BAR_SIZE}
        />
        <Bar
          dataKey="failed"
          stackId="runs"
          fill="var(--color-failed)"
          radius={[4, 4, 0, 0]}
          maxBarSize={MAX_BAR_SIZE}
        />
      </BarChart>
    </ChartContainer>
  );
}

const trendsConfig = {
  findings: { label: "Total findings", color: "var(--chart-2)" },
  actedOn: { label: "Acted on", color: "var(--chart-1)" },
  dismissed: { label: "Dismissed", color: "var(--muted-foreground)" },
} satisfies ChartConfig;

const TREND_KEYS: ReadonlyArray<string> = Object.keys(trendsConfig);

/** Time-series bars of findings vs acted-on vs dismissed per day/week. */
export function FindingsTrendChart({
  trends,
  className,
}: {
  readonly trends: NonNullable<OverviewView["trends"]>;
  readonly className?: string;
}) {
  const data = trends.map((point) => ({
    bucket: point.bucket.slice(5),
    findings: point.findings,
    actedOn: point.actedOn,
    dismissed: point.dismissed,
  }));
  return (
    <ChartContainer config={trendsConfig} className={chartClassName(className)}>
      <BarChart data={data} margin={{ top: 8 }}>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis dataKey="bucket" {...axisProps} />
        <YAxis {...axisProps} allowDecimals={false} width={32} />
        <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
        <ChartLegend content={<ChartLegendContent />} itemSorter={configOrder(trendsConfig)} />
        {TREND_KEYS.map((key) => (
          <Bar
            key={key}
            dataKey={key}
            fill={`var(--color-${key})`}
            radius={[4, 4, 0, 0]}
            maxBarSize={MAX_BAR_SIZE}
          />
        ))}
      </BarChart>
    </ChartContainer>
  );
}

const impactConfig = {
  found: { label: "Raised", color: "var(--chart-2)" },
  fixed: { label: "Fixed", color: "var(--chart-1)" },
} satisfies ChartConfig;

const IMPACT_KEYS: ReadonlyArray<string> = Object.keys(impactConfig);

/** Weekly bars: findings raised vs findings fixed. */
export function ImpactTrendChart({
  weekly,
  className,
}: {
  readonly weekly: ImpactView["weekly"];
  readonly className?: string;
}) {
  const data = weekly.map((point) => ({ ...point, week: point.week.slice(5) }));
  return (
    <ChartContainer config={impactConfig} className={chartClassName(className)}>
      <BarChart data={data} margin={{ top: 8 }}>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis dataKey="week" {...axisProps} />
        <YAxis {...axisProps} allowDecimals={false} width={32} />
        <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
        <ChartLegend content={<ChartLegendContent />} itemSorter={configOrder(impactConfig)} />
        {IMPACT_KEYS.map((key) => (
          <Bar
            key={key}
            dataKey={key}
            fill={`var(--color-${key})`}
            radius={[4, 4, 0, 0]}
            maxBarSize={MAX_BAR_SIZE}
          />
        ))}
      </BarChart>
    </ChartContainer>
  );
}
