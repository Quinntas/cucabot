import { Card, CardContent } from "@cucabot/ui/components/card";
import { cn } from "@cucabot/ui/lib/utils";
import type { LucideIcon } from "lucide-react";

export function KpiCard({
  label,
  value,
  hint,
  icon: Icon,
  className,
}: {
  readonly label: string;
  readonly value: string;
  readonly hint?: string;
  readonly icon: LucideIcon;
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
        {hint === undefined ? null : <span className="text-xs text-muted-foreground">{hint}</span>}
      </CardContent>
    </Card>
  );
}
