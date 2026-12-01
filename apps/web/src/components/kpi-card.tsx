import { Card, CardContent } from "@cucabot/ui/components/card";
import type { LucideIcon } from "lucide-react";

export function KpiCard({
  label,
  value,
  hint,
  icon: Icon,
}: {
  readonly label: string;
  readonly value: string;
  readonly hint?: string;
  readonly icon: LucideIcon;
}) {
  return (
    <Card className="gap-0 py-0">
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
