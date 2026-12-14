import type { ActivityRunStatus, MemoryState } from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import { cn } from "@cucabot/ui/lib/utils";
import { Loader2 } from "lucide-react";

const SEVERITY_DOT: Readonly<Record<string, string>> = {
  critical: "bg-severity-critical",
  high: "bg-severity-high",
  medium: "bg-severity-medium",
  low: "bg-severity-low",
  info: "bg-severity-info",
};

/** Severity is always a dot plus a label — never color alone. */
export function SeverityLabel({ severity }: { readonly severity: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-sm capitalize">
      <span
        className={cn("size-2 rounded-full", SEVERITY_DOT[severity] ?? "bg-severity-info")}
        aria-hidden
      />
      {severity}
    </span>
  );
}

const STATUS_STYLE: Readonly<Record<ActivityRunStatus, string>> = {
  running: "bg-info/15 text-info",
  succeeded: "bg-success/15 text-success",
  failed: "bg-destructive/15 text-destructive",
  skipped: "border-border text-muted-foreground",
};

export function StatusBadge({ status }: { readonly status: ActivityRunStatus }) {
  return (
    <Badge
      variant="outline"
      className={cn("gap-1.5 border-transparent capitalize", STATUS_STYLE[status])}
    >
      {status === "running" ? (
        <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden />
      ) : null}
      {status}
    </Badge>
  );
}

const MEMORY_STYLE: Readonly<Record<MemoryState, string>> = {
  active: "bg-success/15 text-success",
  aging: "bg-warning/15 text-warning",
  low_confidence: "bg-muted text-muted-foreground",
  archived: "bg-muted text-muted-foreground",
  protected: "bg-brand-soft text-brand-soft-foreground",
  pending: "bg-warning/15 text-warning",
};

export function MemoryStateBadge({ state }: { readonly state: MemoryState }) {
  return (
    <Badge variant="outline" className={cn("border-transparent", MEMORY_STYLE[state])}>
      {state.replace("_", " ")}
    </Badge>
  );
}
