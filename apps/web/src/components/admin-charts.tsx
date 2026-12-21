import type { AdminMetricsView, AdminWeeklyPoint } from "@cucabot/contract";
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@cucabot/ui/components/chart";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { TIER_DISPLAY } from "#components/billing-banner";

const axisProps = {
  tickLine: false,
  axisLine: false,
  tick: { fontSize: 12, fontFamily: "var(--font-mono)" },
} as const;

/** Keeps bars from ballooning when a chart only has a few buckets. */
const MAX_BAR_SIZE = 40;

const weekFormat = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/** "Dec 14" from a `YYYY-MM-DD` week key. */
const weekLabel = (week: string): string => weekFormat.format(new Date(`${week}T00:00:00Z`));

const countTick = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const usdTick = new Intl.NumberFormat("en", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});
const TICK_FORMATS = {
  count: (value: number) => countTick.format(value),
  usd: (value: number) => usdTick.format(value),
} as const;

type WeeklyKey = Exclude<keyof AdminWeeklyPoint, "week">;

/**
 * One weekly measure, one series: an area for running totals, bars for per-week counts.
 * Measures of different scale get their own chart rather than a second axis.
 */
export function WeeklyChart({
  weekly,
  dataKey,
  label,
  kind,
  color = "var(--chart-1)",
  unit = "count",
}: {
  readonly weekly: AdminMetricsView["weekly"];
  readonly dataKey: WeeklyKey;
  readonly label: string;
  readonly kind: "area" | "bar";
  readonly color?: string;
  readonly unit?: keyof typeof TICK_FORMATS;
}) {
  const config = { [dataKey]: { label, color } } satisfies ChartConfig;
  const data = weekly.map((point) => ({ week: weekLabel(point.week), [dataKey]: point[dataKey] }));
  const tickFormatter = TICK_FORMATS[unit];
  return (
    <ChartContainer config={config} className="h-48 w-full">
      {kind === "area" ? (
        <AreaChart data={data} margin={{ top: 8, left: 4, right: 24 }}>
          <defs>
            <linearGradient id={`fill-${dataKey}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={`var(--color-${dataKey})`} stopOpacity={0.3} />
              <stop offset="95%" stopColor={`var(--color-${dataKey})`} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} strokeDasharray="3 3" />
          <XAxis dataKey="week" {...axisProps} minTickGap={16} />
          <YAxis {...axisProps} width={44} allowDecimals={false} tickFormatter={tickFormatter} />
          <ChartTooltip content={<ChartTooltipContent indicator="line" />} />
          <Area
            dataKey={dataKey}
            type="monotone"
            stroke={`var(--color-${dataKey})`}
            strokeWidth={2}
            fill={`url(#fill-${dataKey})`}
            activeDot={{ r: 4 }}
          />
        </AreaChart>
      ) : (
        <BarChart data={data} margin={{ top: 8, left: 4, right: 8 }}>
          <CartesianGrid vertical={false} strokeDasharray="3 3" />
          <XAxis dataKey="week" {...axisProps} minTickGap={16} />
          <YAxis {...axisProps} width={44} tickFormatter={tickFormatter} />
          <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
          <Bar
            dataKey={dataKey}
            fill={`var(--color-${dataKey})`}
            radius={[4, 4, 0, 0]}
            maxBarSize={MAX_BAR_SIZE}
          />
        </BarChart>
      )}
    </ChartContainer>
  );
}

const planMixConfig = {
  paying: { label: "Paying", color: "var(--chart-1)" },
  notPaying: { label: "Not paying", color: "var(--chart-2)" },
} satisfies ChartConfig;

/** Recharts sorts legend items alphabetically; keep them in the config's (bar) order. */
const planMixOrder = (item: { readonly dataKey?: unknown }): number =>
  Object.keys(planMixConfig).indexOf(String(item.dataKey));

/**
 * Stacked horizontal bars: installations on each effective plan, split into those paying
 * Polar for it and the rest (trials, overrides, Free).
 */
export function PlanMixChart({
  byTier,
}: {
  readonly byTier: AdminMetricsView["revenue"]["byTier"];
}) {
  const data = byTier.map((entry) => ({
    tier: TIER_DISPLAY[entry.tier],
    paying: Math.min(entry.paying, entry.installations),
    notPaying: Math.max(0, entry.installations - entry.paying),
  }));
  return (
    <ChartContainer config={planMixConfig} className="h-52 w-full">
      <BarChart data={data} layout="vertical" margin={{ left: 8, right: 16 }}>
        <XAxis type="number" hide allowDecimals={false} />
        <YAxis type="category" dataKey="tier" width={72} {...axisProps} />
        <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
        <ChartLegend content={<ChartLegendContent />} itemSorter={planMixOrder} />
        <Bar
          dataKey="paying"
          stackId="plan"
          fill="var(--color-paying)"
          stroke="var(--card)"
          strokeWidth={2}
          radius={[4, 0, 0, 4]}
          maxBarSize={28}
        />
        <Bar
          dataKey="notPaying"
          stackId="plan"
          fill="var(--color-notPaying)"
          stroke="var(--card)"
          strokeWidth={2}
          radius={[0, 4, 4, 0]}
          maxBarSize={28}
        />
      </BarChart>
    </ChartContainer>
  );
}
