import { formatDuration, formatNumber, formatTimestamp, queryKeys } from "@cucabot/client";
import {
  BRAND,
  isPartlyReviewed,
  onlyMissingDiffs,
  type ReviewDetailView,
  type ReviewFindingDetail,
  type ReviewOmittedFile,
  reviewStatusLabel,
} from "@cucabot/contract";
import { Alert, AlertDescription, AlertTitle } from "@cucabot/ui/components/alert";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@cucabot/ui/components/dialog";
import { FieldGroup } from "@cucabot/ui/components/field";
import { Input } from "@cucabot/ui/components/input";
import { Progress } from "@cucabot/ui/components/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@cucabot/ui/components/select";
import { Separator } from "@cucabot/ui/components/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@cucabot/ui/components/tabs";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Schema } from "effect";
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  BookText,
  Brain,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  FileCode2,
  FlaskConical,
  FolderGit2,
  Gauge,
  GitBranch,
  GitPullRequest,
  KeyRound,
  RotateCcw,
  Search,
  ShieldAlert,
  Terminal,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { SeverityLabel } from "#components/badges";
import { useAppForm } from "#components/form";
import { KpiCard } from "#components/kpi-card";
import { Page, PageHeader } from "#components/page";
import { RerunReviewButton } from "#components/rerun-review-button";
import { EmptyState, PageSkeleton, RouteError } from "#components/states";

export const Route = createFileRoute("/_app/$installationId/reviews/$reviewId")({
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(
      context.queries.reviewDetail(params.installationId, params.reviewId),
    ),
  head: () => ({ meta: [{ title: `Review Details · ${BRAND.displayName}` }] }),
  pendingComponent: PageSkeleton,
  errorComponent: RouteError,
  component: ReviewDetailPage,
});

const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;

const FINDING_STATUS_STYLE: Readonly<Record<ReviewFindingDetail["status"], string>> = {
  open: "bg-warning/15 text-warning border-transparent",
  fixed: "bg-success/15 text-success border-transparent",
  resolved: "bg-success/15 text-success border-transparent",
  dismissed: "bg-muted text-muted-foreground border-transparent",
  unaddressed: "bg-destructive/15 text-destructive border-transparent",
};

const RISK_STYLE: Readonly<Record<NonNullable<ReviewDetailView["risk"]>["level"], string>> = {
  low: "bg-success/15 text-success border-transparent",
  medium: "bg-warning/15 text-warning border-transparent",
  high: "bg-destructive/15 text-destructive border-transparent",
};

const APPROVAL_TEXT = (approval: NonNullable<ReviewDetailView["approval"]>): string =>
  approval.approve
    ? "Approved by policy"
    : approval.eligible
      ? "Would approve (shadow mode)"
      : "Not eligible for auto-approval";

/** Risk, approval policy, dependency checks, and the hand-off prompt for a coding agent. */
function MergePolicyCard({ review }: { readonly review: ReviewDetailView }) {
  const [copied, setCopied] = useState(false);
  const { risk, approval, dependencyFindings = [], fixAllPrompt } = review;
  if (risk === undefined && fixAllPrompt === undefined && dependencyFindings.length === 0) {
    return null;
  }
  const copyFixAll = async () => {
    if (fixAllPrompt === undefined) {
      return;
    }
    try {
      await navigator.clipboard.writeText(fixAllPrompt);
      setCopied(true);
      toast.success("Copied fix-all prompt");
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("Could not copy to clipboard");
    }
  };
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1.5">
            <CardTitle className="text-base">Merge policy</CardTitle>
            <CardDescription>
              Merge risk, the approval policy, and dependency checks for this review.
            </CardDescription>
          </div>
          {fixAllPrompt === undefined ? null : (
            <Button size="sm" variant="outline" onClick={() => void copyFixAll()}>
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied ? "Copied prompt" : "Copy fix-all prompt"}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {risk === undefined ? null : (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="eyebrow">Merge risk</span>
              <Badge variant="outline" className={RISK_STYLE[risk.level]}>
                {risk.level} · {risk.score}
              </Badge>
              {approval === undefined || approval.mode === "off" ? null : (
                <Badge variant="secondary">{APPROVAL_TEXT(approval)}</Badge>
              )}
            </div>
            {risk.factors.length === 0 ? null : (
              <ul className="list-disc pl-5 text-sm text-muted-foreground">
                {risk.factors.map((factor) => (
                  <li key={factor}>{factor}</li>
                ))}
              </ul>
            )}
            {approval === undefined ||
            approval.mode === "off" ||
            approval.reasons.length === 0 ? null : (
              <p className="text-sm text-muted-foreground">
                Not auto-approved: {approval.reasons.join("; ")}
              </p>
            )}
          </div>
        )}
        {dependencyFindings.length === 0 ? null : (
          <div className="flex flex-col gap-2">
            <span className="eyebrow">Dependency check</span>
            <ul className="flex flex-col divide-y">
              {dependencyFindings.map((finding) => (
                <li
                  key={`${finding.kind}:${finding.package}@${finding.version}:${finding.advisoryId ?? ""}`}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <div className="flex min-w-0 flex-col">
                    <span className="text-[13px]">{finding.title}</span>
                    <span className="font-mono text-xs text-muted-foreground">
                      {finding.ecosystem} · {finding.package}@{finding.version} · {finding.path}
                      {finding.fixedIn === undefined ? "" : ` · fixed in ${finding.fixedIn}`}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {finding.blocking ? <Badge variant="destructive">blocks merge</Badge> : null}
                    <SeverityLabel severity={finding.severity} />
                    {finding.url === undefined ? null : (
                      <Button size="xs" variant="ghost" asChild>
                        <a href={finding.url} target="_blank" rel="noreferrer">
                          Advisory
                          <ExternalLink className="size-3" />
                        </a>
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
        {fixAllPrompt === undefined || review.prNumber === null ? null : (
          <p className="text-xs text-muted-foreground">
            Or from a terminal:{" "}
            <code className="font-mono">claude "$(cucabot pr prompt {review.prNumber})"</code>
          </p>
        )}
      </CardContent>
    </Card>
  );
}

const OMIT_LABEL: Readonly<Record<ReviewOmittedFile["reason"], string>> = {
  "max-files": "file limit",
  "max-file-lines": "too large",
  "max-total-lines": "line budget",
  "no-diff": "no diff from GitHub",
};

const TeachMemorySchema = Schema.toStandardSchemaV1(
  Schema.Struct({
    pattern: Schema.NonEmptyString,
    rationale: Schema.String,
    pathGlob: Schema.String,
  }),
);

function TeachMemoryDialog({
  finding,
  repoId,
  onClose,
}: {
  readonly finding: ReviewFindingDetail;
  readonly repoId: number | null;
  readonly onClose: () => void;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const dir = finding.path.includes("/")
    ? `${finding.path.slice(0, finding.path.lastIndexOf("/"))}/**`
    : "";

  const form = useAppForm({
    defaultValues: {
      pattern: `Do not flag: ${finding.title}`,
      rationale: `Taught from review finding on ${finding.path}`,
      pathGlob: dir,
    },
    validators: { onChange: TeachMemorySchema },
    onSubmit: async ({ value }) => {
      try {
        await api.createMemory(installationId, {
          repoId,
          category: "convention",
          pattern: value.pattern,
          rationale: value.rationale,
          pathGlob: value.pathGlob.trim() === "" ? null : value.pathGlob.trim(),
          pinned: true,
          source: `review finding (${finding.path})`,
        });
        await queryClient.invalidateQueries({ queryKey: queryKeys.memoriesAll(installationId) });
        toast.success("Saved to team memory");
        onClose();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Failed to save memory");
      }
    },
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Teach cucabot from this finding</DialogTitle>
          <DialogDescription>
            Turn this finding into a pinned, protected memory so future reviews follow your
            team&apos;s preference.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <FieldGroup>
            <form.AppField name="pattern">
              {(field) => <field.TextareaField label="Rule / instruction" rows={3} />}
            </form.AppField>
            <form.AppField name="rationale">
              {(field) => <field.TextareaField label="Why it matters" rows={2} />}
            </form.AppField>
            <form.AppField name="pathGlob">
              {(field) => (
                <field.TextField
                  label="Path scope (optional glob)"
                  placeholder="packages/http/**"
                />
              )}
            </form.AppField>
          </FieldGroup>
          <DialogFooter className="mt-6">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <form.AppForm>
              <form.SubmitButton label="Save memory" />
            </form.AppForm>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function FindingCard({
  finding,
  prUrl,
  canUpdateStatus,
  isAdmin,
  onUpdateStatus,
  onTeachMemory,
}: {
  readonly finding: ReviewFindingDetail;
  readonly prUrl: string | null;
  readonly canUpdateStatus: boolean;
  readonly isAdmin: boolean;
  readonly onUpdateStatus: (fingerprint: string, status: "open" | "fixed" | "dismissed") => void;
  readonly onTeachMemory: (finding: ReviewFindingDetail) => void;
}) {
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const location =
    finding.line === null
      ? finding.path
      : finding.endLine !== null && finding.endLine > finding.line
        ? `${finding.path}:${finding.line}-${finding.endLine}`
        : `${finding.path}:${finding.line}`;
  const commentUrl =
    prUrl !== null && finding.commentId !== null
      ? `${prUrl}#discussion_r${finding.commentId}`
      : null;

  const copyPrompt = async () => {
    if (!finding.agentPrompt) {
      return;
    }
    try {
      await navigator.clipboard.writeText(finding.agentPrompt);
      setCopiedPrompt(true);
      toast.success("Copied AI agent prompt");
      setTimeout(() => setCopiedPrompt(false), 1800);
    } catch {
      toast.error("Could not copy to clipboard");
    }
  };

  return (
    <Card className="gap-0 py-0">
      <CardHeader className="gap-2 p-4 pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <SeverityLabel severity={finding.severity} />
            <Badge variant="outline" className="font-mono text-xs capitalize">
              {finding.category}
            </Badge>
            {finding.blocker || finding.severity === "critical" ? (
              <Badge variant="destructive" className="text-xs">
                Blocker
              </Badge>
            ) : null}
            <Badge variant="outline" className={FINDING_STATUS_STYLE[finding.status]}>
              {finding.status}
            </Badge>
            {finding.evidence === undefined ? null : (
              <Badge
                variant="outline"
                className="text-xs"
                title="How the reviewer backed this finding. Likely, traced and reproduced findings can block by default."
              >
                {finding.evidence}
              </Badge>
            )}
            {finding.placement !== "inline" ? (
              <Badge variant="secondary" className="text-xs">
                {finding.placement}
              </Badge>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="font-mono text-xs tabular-nums">
              {Math.round(finding.confidence * 100)}% confidence
            </Badge>
            {commentUrl !== null ? (
              <Button size="xs" variant="ghost" asChild>
                <a href={commentUrl} target="_blank" rel="noreferrer">
                  GitHub thread
                  <ExternalLink className="size-3" />
                </a>
              </Button>
            ) : null}
          </div>
        </div>
        <CardTitle className="text-base">{finding.title}</CardTitle>
        <CardDescription className="font-mono text-xs">{location}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 px-4 pb-4">
        <p className="text-sm leading-relaxed whitespace-pre-wrap text-muted-foreground">
          {finding.explanation}
        </p>
        {finding.impact !== undefined && finding.impact.trim() !== "" ? (
          <p className="rounded-md bg-muted/50 px-3 py-2 text-xs leading-relaxed">
            <span className="font-medium text-foreground">Why it matters: </span>
            <span className="text-muted-foreground">{finding.impact}</span>
          </p>
        ) : null}
        {finding.diffSnippet !== undefined &&
        finding.diffSnippet !== null &&
        finding.diffSnippet.trim() !== "" ? (
          <div className="flex flex-col gap-1.5">
            <span className="eyebrow">Code excerpt</span>
            <pre className="overflow-x-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs leading-relaxed">
              <code>{finding.diffSnippet}</code>
            </pre>
          </div>
        ) : null}
        {finding.suggestion !== null && finding.suggestion.trim() !== "" ? (
          <div className="flex flex-col gap-1.5">
            <span className="eyebrow">Suggested fix</span>
            <pre className="rounded-lg border bg-muted/60 p-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">
              <code>{finding.suggestion}</code>
            </pre>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {finding.agentPrompt ? (
            <Button size="xs" variant="outline" onClick={() => void copyPrompt()}>
              {copiedPrompt ? <Check className="size-3" /> : <Copy className="size-3" />}
              {copiedPrompt ? "Copied prompt" : "Copy AI prompt"}
            </Button>
          ) : null}
          {canUpdateStatus && finding.status === "open" ? (
            <>
              <Button
                size="xs"
                variant="outline"
                onClick={() => onUpdateStatus(finding.fingerprint, "fixed")}
              >
                <CheckCircle2 className="size-3" />
                Mark fixed
              </Button>
              <Button
                size="xs"
                variant="ghost"
                onClick={() => onUpdateStatus(finding.fingerprint, "dismissed")}
              >
                <Ban className="size-3" />
                Dismiss
              </Button>
            </>
          ) : null}
          {canUpdateStatus && finding.status !== "open" ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => onUpdateStatus(finding.fingerprint, "open")}
            >
              <RotateCcw className="size-3" />
              Reopen
            </Button>
          ) : null}
          {isAdmin ? (
            <Button size="xs" variant="ghost" onClick={() => onTeachMemory(finding)}>
              <Brain className="size-3" />
              Teach memory
            </Button>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

function ReviewDetailPage() {
  const { installationId, reviewId } = Route.useParams();
  const { queries, api, isAdmin } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const { data: review } = useSuspenseQuery(queries.reviewDetail(installationId, reviewId));

  const [severityFilter, setSeverityFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [teachingFinding, setTeachingFinding] = useState<ReviewFindingDetail | null>(null);

  const updateStatus = useMutation({
    mutationFn: ({
      fingerprint,
      status,
    }: {
      readonly fingerprint: string;
      readonly status: "open" | "fixed" | "dismissed";
    }) => api.updateReviewFindingStatus(installationId, reviewId, fingerprint, status),
    onSuccess: async (_data, variables) => {
      await queryClient.invalidateQueries({
        queryKey: queryKeys.reviewDetail(installationId, reviewId),
      });
      toast.success(`Finding marked ${variables.status}`);
    },
    onError: (error) => toast.error(error.message),
  });

  const filteredFindings = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return review.findings.filter((finding) => {
      if (severityFilter !== "all" && finding.severity !== severityFilter) {
        return false;
      }
      if (statusFilter !== "all" && finding.status !== statusFilter) {
        return false;
      }
      if (needle === "") {
        return true;
      }
      return (
        finding.title.toLowerCase().includes(needle) ||
        finding.path.toLowerCase().includes(needle) ||
        finding.explanation.toLowerCase().includes(needle) ||
        finding.category.toLowerCase().includes(needle)
      );
    });
  }, [review.findings, severityFilter, statusFilter, search]);

  const { metrics } = review;
  const partlyReviewed = isPartlyReviewed(review.verdict, review.omittedFiles.length);
  const maxCategoryCount = Math.max(1, ...metrics.byCategory.map((item) => item.count));

  return (
    <Page>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="ghost" size="sm" asChild className="-ml-2">
          <Link
            to="/$installationId/activity"
            params={{ installationId }}
            search={review.repoId === null ? {} : { repo: review.repoId }}
          >
            <ArrowLeft className="size-4" />
            Back to Activity
          </Link>
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          {review.source === "pr" && review.prNumber !== null ? (
            <RerunReviewButton
              installationId={installationId}
              reviewId={review.id}
              prNumber={review.prNumber}
            />
          ) : null}
          {review.prUrl !== null ? (
            <Button variant="outline" size="sm" asChild>
              <a href={review.prUrl} target="_blank" rel="noreferrer">
                <GitPullRequest className="size-3.5" />
                Open PR #{review.prNumber} on GitHub
                <ExternalLink className="size-3.5" />
              </a>
            </Button>
          ) : null}
        </div>
      </div>

      <PageHeader
        title={review.title}
        description={[
          review.repoFullName ?? "Local diff",
          review.author === null ? "" : `by @${review.author}`,
          formatTimestamp(review.createdAt),
        ]
          .filter((part) => part !== "")
          .join(" · ")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant="outline"
              className={
                review.verdict !== "ready_to_merge"
                  ? "border-transparent bg-destructive/15 text-destructive"
                  : partlyReviewed
                    ? "border-transparent bg-warning/15 text-warning"
                    : "border-transparent bg-success/15 text-success"
              }
            >
              {review.verdict === "ready_to_merge" && !partlyReviewed ? (
                <CheckCircle2 className="mr-1 size-3.5" />
              ) : (
                <AlertTriangle className="mr-1 size-3.5" />
              )}
              {reviewStatusLabel(review.verdict, review.omittedFiles.length)}
            </Badge>
            <Badge variant="secondary" className="gap-1">
              {review.source === "pr" ? (
                <GitPullRequest className="size-3" />
              ) : review.source === "dry_run" ? (
                <FlaskConical className="size-3" />
              ) : (
                <Terminal className="size-3" />
              )}
              {review.source === "pr"
                ? `PR #${review.prNumber}`
                : review.source === "dry_run"
                  ? `Dry run of PR #${review.prNumber} (not posted)`
                  : "CLI Review"}
            </Badge>
            {review.headSha !== null ? (
              <Badge variant="outline" className="font-mono text-xs">
                {review.headSha.slice(0, 7)}
              </Badge>
            ) : null}
            {review.headRef !== null && review.baseRef !== null ? (
              <Badge variant="outline" className="gap-1 font-mono text-xs">
                <GitBranch className="size-3" />
                {review.headRef} → {review.baseRef}
              </Badge>
            ) : null}
          </div>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          label="Findings"
          value={String(metrics.totalFindings)}
          hint={`${metrics.blockerCount} blocker${metrics.blockerCount === 1 ? "" : "s"} · ${metrics.secretCount} secret${metrics.secretCount === 1 ? "" : "s"}`}
          icon={ShieldAlert}
        />
        <KpiCard
          label="Files reviewed"
          value={String(metrics.reviewedFiles)}
          hint={`+${metrics.additions} / -${metrics.deletions} lines`}
          icon={FileCode2}
        />
        <KpiCard
          label="Duration"
          value={formatDuration(review.durationMillis / 1000)}
          hint={[
            review.model ?? "Model not recorded",
            review.usage !== undefined && review.usage.inputTokens + review.usage.outputTokens > 0
              ? `${formatNumber(review.usage.inputTokens + review.usage.outputTokens)} tok · $${review.usage.estimatedCostUsd.toFixed(3)}`
              : "",
          ]
            .filter((part) => part !== "")
            .join(" · ")}
          icon={Clock}
        />
        <KpiCard
          label="Avg confidence"
          value={metrics.totalFindings === 0 ? "—" : `${Math.round(metrics.avgConfidence * 100)}%`}
          hint={[
            review.incremental ? "Incremental" : "Full review",
            review.sensitivity === null ? "" : `${review.sensitivity} sensitivity`,
          ]
            .filter((part) => part !== "")
            .join(" · ")}
          icon={Gauge}
        />
      </div>

      <MergePolicyCard review={review} />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Severity breakdown</CardTitle>
            <CardDescription>Distribution of findings raised in this review.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {SEVERITIES.map((severity) => {
              const count = metrics.bySeverity[severity];
              const pct =
                metrics.totalFindings === 0 ? 0 : Math.round((count / metrics.totalFindings) * 100);
              return (
                <div key={severity} className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-sm">
                    <SeverityLabel severity={severity} />
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">
                      {count} ({pct}%)
                    </span>
                  </div>
                  <Progress value={pct} className="h-1.5" />
                </div>
              );
            })}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Categories &amp; resolution</CardTitle>
            <CardDescription>
              Finding categories and current resolution status on GitHub.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-wrap gap-2">
              <Badge variant="outline" className="gap-1.5 font-mono text-xs">
                Open: {metrics.byStatus.open}
              </Badge>
              <Badge
                variant="outline"
                className="gap-1.5 border-transparent bg-success/15 font-mono text-xs text-success"
              >
                Fixed: {metrics.byStatus.fixed}
              </Badge>
              <Badge variant="secondary" className="gap-1.5 font-mono text-xs">
                Dismissed: {metrics.byStatus.dismissed}
              </Badge>
              {(metrics.byStatus.unaddressed ?? 0) > 0 ? (
                <Badge
                  variant="outline"
                  className="gap-1.5 border-transparent bg-destructive/10 font-mono text-xs text-destructive"
                >
                  Unaddressed: {metrics.byStatus.unaddressed}
                </Badge>
              ) : null}
              {metrics.resolvedSinceLastCount > 0 ? (
                <Badge variant="outline" className="gap-1.5 font-mono text-xs">
                  Resolved since last review: {metrics.resolvedSinceLastCount}
                </Badge>
              ) : null}
            </div>
            <Separator />
            {metrics.byCategory.length === 0 ? (
              <p className="text-sm text-muted-foreground">No findings in this review.</p>
            ) : (
              <div className="flex flex-col gap-3">
                {metrics.byCategory.map((item) => (
                  <div key={item.category} className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-sm">
                      <span className="capitalize">{item.category}</span>
                      <span className="font-mono text-xs text-muted-foreground tabular-nums">
                        {item.count}
                      </span>
                    </div>
                    <Progress
                      value={Math.round((item.count / maxCategoryCount) * 100)}
                      className="h-1.5"
                    />
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Tabs defaultValue="findings" className="flex flex-col gap-4">
        <TabsList>
          <TabsTrigger value="findings">Findings ({review.findings.length})</TabsTrigger>
          <TabsTrigger value="secrets">Secrets ({review.secrets.length})</TabsTrigger>
          <TabsTrigger value="context">
            Files &amp; Guidelines ({review.filePaths.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="findings" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search findings or file paths…"
                aria-label="Search findings"
                className="pl-8"
              />
            </div>
            <Select value={severityFilter} onValueChange={setSeverityFilter}>
              <SelectTrigger className="w-40" aria-label="Filter by severity">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All severities</SelectItem>
                {SEVERITIES.map((severity) => (
                  <SelectItem key={severity} value={severity} className="capitalize">
                    {severity}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-40" aria-label="Filter by status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="open">Open</SelectItem>
                <SelectItem value="fixed">Fixed</SelectItem>
                <SelectItem value="dismissed">Dismissed</SelectItem>
                <SelectItem value="unaddressed">Unaddressed</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {filteredFindings.length === 0 ? (
            <EmptyState
              icon={CheckCircle2}
              title={review.findings.length === 0 ? "No findings raised" : "No matching findings"}
              description={
                review.findings.length === 0
                  ? "This review completed cleanly with no issues flagged."
                  : "Try adjusting your severity, status, or search filter."
              }
            />
          ) : (
            <div className="flex flex-col gap-3">
              {filteredFindings.map((finding) => (
                <FindingCard
                  key={finding.fingerprint}
                  finding={finding}
                  prUrl={review.prUrl}
                  canUpdateStatus={review.source === "pr" && review.prNumber !== null}
                  isAdmin={isAdmin}
                  onUpdateStatus={(fingerprint, status) =>
                    updateStatus.mutate({ fingerprint, status })
                  }
                  onTeachMemory={setTeachingFinding}
                />
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="secrets" className="flex flex-col gap-3">
          {review.secrets.length === 0 ? (
            <EmptyState
              icon={KeyRound}
              title="No secrets detected"
              description="The deterministic secret scanner found no leaked keys, tokens, or credentials."
            />
          ) : (
            review.secrets.map((secret) => (
              <Alert key={`${secret.path}:${secret.line}:${secret.title}`} variant="destructive">
                <KeyRound className="size-4" />
                <AlertTitle>{secret.title}</AlertTitle>
                <AlertDescription className="font-mono text-xs">
                  {secret.path}:{secret.line} — {secret.preview}
                </AlertDescription>
              </Alert>
            ))
          )}
        </TabsContent>

        <TabsContent value="context" className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <FolderGit2 className="size-4" />
                Reviewed files ({review.filePaths.length})
              </CardTitle>
              <CardDescription>Files included in this review pass.</CardDescription>
            </CardHeader>
            <CardContent>
              {review.filePaths.length === 0 ? (
                <p className="text-sm text-muted-foreground">No file list recorded for this run.</p>
              ) : (
                <ul className="flex flex-col gap-1.5 font-mono text-xs">
                  {review.filePaths.map((filePath) => (
                    <li key={filePath} className="truncate rounded-md bg-muted/50 px-2.5 py-1.5">
                      {filePath}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <div className="flex flex-col gap-6">
            {review.omittedFiles.length > 0 ? (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <AlertTriangle className="size-4 text-warning" />
                    Not reviewed ({review.omittedFiles.length})
                  </CardTitle>
                  <CardDescription>
                    {onlyMissingDiffs(review.omittedFiles)
                      ? "GitHub didn't send a diff for these files. Check them by hand."
                      : "These files are over the review limits. Split the pull request, or raise the limits in Settings and rerun the review."}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <ul className="flex flex-col gap-1.5 font-mono text-xs">
                    {review.omittedFiles.map((file) => (
                      <li
                        key={file.path}
                        className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2.5 py-1.5"
                      >
                        <span className="truncate">{file.path}</span>
                        <span className="shrink-0 text-muted-foreground">
                          {file.changes} lines · {OMIT_LABEL[file.reason]}
                        </span>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            ) : null}

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <BookText className="size-4" />
                  Guidelines applied ({review.guidelinesApplied.length})
                </CardTitle>
                <CardDescription>
                  Rules and REVIEW.md files active during this review.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {review.guidelinesApplied.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Default review rules only (no repository or shared guidelines matched).
                  </p>
                ) : (
                  <ul className="flex flex-col gap-1.5 text-sm">
                    {review.guidelinesApplied.map((line) => (
                      <li key={line} className="rounded-md bg-muted/50 px-2.5 py-1.5">
                        {line}
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>

            {review.memoriesApplied !== undefined && review.memoriesApplied.length > 0 ? (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Brain className="size-4" />
                    Team memories injected ({review.memoriesApplied.length})
                  </CardTitle>
                  <CardDescription>
                    Learned lessons and org norms active in this review&apos;s prompt.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <ul className="flex flex-col gap-1.5 text-sm">
                    {review.memoriesApplied.map((line) => (
                      <li key={line} className="rounded-md bg-muted/50 px-2.5 py-1.5">
                        {line}
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            ) : null}

            {review.contextSummary !== undefined ? (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Code graph &amp; token telemetry</CardTitle>
                </CardHeader>
                <CardContent className="flex flex-wrap gap-2 font-mono text-xs">
                  <Badge variant="outline">
                    {review.contextSummary.changedSymbols} changed symbols
                  </Badge>
                  <Badge variant="outline">
                    {review.contextSummary.relatedItems} context slices
                  </Badge>
                  <Badge variant="outline">{review.contextSummary.dependents} dependents</Badge>
                  <Badge variant="outline">{review.contextSummary.tests} related tests</Badge>
                  {review.usage !== undefined && review.usage.cachedInputTokens > 0 ? (
                    <Badge variant="secondary">
                      {formatNumber(review.usage.cachedInputTokens)} cached input tok
                    </Badge>
                  ) : null}
                </CardContent>
              </Card>
            ) : null}

            {review.resolvedTitles.length > 0 ? (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <CheckCircle2 className="size-4 text-success" />
                    Resolved since last review ({review.resolvedTitles.length})
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <ul className="flex flex-col gap-1.5 text-sm">
                    {review.resolvedTitles.map((title) => (
                      <li key={title} className="rounded-md bg-muted/50 px-2.5 py-1.5">
                        {title}
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            ) : null}
          </div>
        </TabsContent>
      </Tabs>

      {teachingFinding === null ? null : (
        <TeachMemoryDialog
          finding={teachingFinding}
          repoId={review.repoId}
          onClose={() => setTeachingFinding(null)}
        />
      )}
    </Page>
  );
}
