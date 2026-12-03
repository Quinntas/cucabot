import { AGENT_RUN_LABELS, SEVERITIES } from "@cucabot/client";
import type { OverviewView } from "@cucabot/contract";
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@cucabot/ui/components/chart";
import { Bar, BarChart, CartesianGrid, Cell, XAxis, YAxis } from "recharts";

const axisProps = {
  tickLine: false,
  axisLine: false,
  tick: { fontSize: 12, fontFamily: "var(--font-mono)" },
} as const;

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
        <Bar dataKey="count" radius={4}>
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
      <BarChart data={data} margin={{ top: 8 }}>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis dataKey="category" {...axisProps} interval={0} />
        <YAxis {...axisProps} allowDecimals={false} width={32} />
        <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
        <Bar dataKey="count" fill="var(--color-count)" radius={4} />
      </BarChart>
    </ChartContainer>
  );
}

const runsConfig = {
  succeeded: { label: "Succeeded", color: "var(--chart-1)" },
  failed: { label: "Failed", color: "var(--destructive)" },
} satisfies ChartConfig;

/** Stacked bars of agent runs per kind. */
export function AgentRunsChart({ agents }: { readonly agents: OverviewView["agents"] }) {
  const data = agents.map((agent) => ({
    kind: AGENT_RUN_LABELS[agent.kind] ?? agent.kind,
    succeeded: agent.succeeded,
    failed: agent.failed,
  }));
  return (
    <ChartContainer config={runsConfig} className="h-56 w-full">
      <BarChart data={data} margin={{ top: 8 }}>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis dataKey="kind" {...axisProps} interval={0} />
        <YAxis {...axisProps} allowDecimals={false} width={32} />
        <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
        <ChartLegend content={<ChartLegendContent />} />
        <Bar
          dataKey="succeeded"
          stackId="runs"
          fill="var(--color-succeeded)"
          radius={[0, 0, 4, 4]}
        />
        <Bar dataKey="failed" stackId="runs" fill="var(--color-failed)" radius={[4, 4, 0, 0]} />
      </BarChart>
    </ChartContainer>
  );
}

const trendsConfig = {
  actedOn: { label: "Acted on", color: "var(--chart-1)" },
  dismissed: { label: "Dismissed", color: "var(--muted-foreground)" },
  findings: { label: "Total findings", color: "var(--chart-2)" },
} satisfies ChartConfig;

/** Time-series bars of findings vs acted-on vs dismissed per day/week. */
export function FindingsTrendChart({
  trends,
}: {
  readonly trends: NonNullable<OverviewView["trends"]>;
}) {
  const data = trends.map((point) => ({
    bucket: point.bucket.slice(5),
    findings: point.findings,
    actedOn: point.actedOn,
    dismissed: point.dismissed,
  }));
  return (
    <ChartContainer config={trendsConfig} className="h-56 w-full">
      <BarChart data={data} margin={{ top: 8 }}>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis dataKey="bucket" {...axisProps} />
        <YAxis {...axisProps} allowDecimals={false} width={32} />
        <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
        <ChartLegend content={<ChartLegendContent />} />
        <Bar dataKey="findings" fill="var(--color-findings)" radius={[4, 4, 0, 0]} />
        <Bar dataKey="actedOn" fill="var(--color-actedOn)" radius={[4, 4, 0, 0]} />
        <Bar dataKey="dismissed" fill="var(--color-dismissed)" radius={[4, 4, 0, 0]} />
      </BarChart>
    </ChartContainer>
  );
}
