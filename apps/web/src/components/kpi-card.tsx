import { Card, CardContent } from "@cucabot/ui/components/card";
import { cn } from "@cucabot/ui/lib/utils";
import { ArrowDownRight, ArrowUpRight, type LucideIcon } from "lucide-react";

/** Pure: "+25%", "−8%", "0%" for a growth ratio. */
export const formatDelta = (ratio: number): string => {
  const percent = Math.round(ratio * 100);
  return percent > 0 ? `+${percent}%` : percent < 0 ? `−${Math.abs(percent)}%` : "0%";
};

/**
 * A change against the previous period, with an arrow and a sign so it never relies on color.
 * `upIsGood: false` for costs and failures, where a rise is the bad direction.
 */
function Delta({
  ratio,
  label,
  upIsGood,
}: {
  readonly ratio: number;
  readonly label: string;
  readonly upIsGood: boolean;
}) {
  const rounded = Math.round(ratio * 100);
  const Icon = rounded < 0 ? ArrowDownRight : ArrowUpRight;
  const good = rounded === 0 ? null : rounded > 0 === upIsGood;
  return (
    <span className="flex items-center gap-1 text-xs text-muted-foreground">
      <span
        className={cn(
          "inline-flex items-center gap-0.5 font-medium tabular-nums",
          good === true && "text-success",
          good === false && "text-destructive",
        )}
      >
        {rounded === 0 ? null : <Icon className="size-3" aria-hidden />}
        {formatDelta(ratio)}
      </span>
      {label}
    </span>
  );
}

export function KpiCard({
  label,
  value,
  hint,
  icon: Icon,
  delta,
  deltaLabel = "vs previous period",
  upIsGood = true,
  className,
}: {
  readonly label: string;
  readonly value: string;
  readonly hint?: string;
  readonly icon: LucideIcon;
  /** Change against the previous period as a ratio; null or omitted hides it. */
  readonly delta?: number | null;
  readonly deltaLabel?: string;
  readonly upIsGood?: boolean;
  readonly className?: string;
}) {
  return (
    <Card className={cn("gap-0 py-0", className)}>
      <CardContent className="flex flex-col gap-3 p-5">
        <div className="flex items-center justify-between">
          <span className="eyebrow">{label}</span>
          <Icon className="size-4 text-muted-foreground" aria-hidden />
        </div>
        <span className="text-3xl font-semibold tracking-tight tabular-nums">{value}</span>
        {delta === undefined || delta === null ? null : (
          <Delta ratio={delta} label={deltaLabel} upIsGood={upIsGood} />
        )}
        {hint === undefined ? null : <span className="text-xs text-muted-foreground">{hint}</span>}
      </CardContent>
    </Card>
  );
}
