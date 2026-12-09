import { queryKeys } from "@cucabot/client";
import type { RerunReviewMode } from "@cucabot/contract";
import { Button } from "@cucabot/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@cucabot/ui/components/dropdown-menu";
import { Spinner } from "@cucabot/ui/components/spinner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { ChevronDown, RefreshCw } from "lucide-react";
import { toast } from "sonner";

/** Queues a fresh review of the pull request behind an earlier review run. */
export function RerunReviewButton({
  installationId,
  reviewId,
  prNumber,
  size = "sm",
}: {
  readonly installationId: number;
  readonly reviewId: string;
  readonly prNumber: number;
  readonly size?: "xs" | "sm";
}) {
  const { api } = useRouteContext({ from: "__root__" });
  const queryClient = useQueryClient();

  const rerun = useMutation({
    mutationFn: (mode: RerunReviewMode) => api.rerunReview(installationId, reviewId, mode),
    onSuccess: async (result) => {
      if (result.queued) {
        toast.success(
          `${result.mode === "full" ? "Full" : "Incremental"} review of PR #${result.prNumber} queued`,
          { description: "It shows up in Activity once a worker picks it up." },
        );
      } else {
        toast.info(`A rerun of PR #${result.prNumber} is already queued`);
      }
      await queryClient.invalidateQueries({ queryKey: queryKeys.runsAll(installationId) });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size={size} variant="outline" disabled={rerun.isPending}>
          {rerun.isPending ? (
            <Spinner className={size === "xs" ? "size-3" : "size-3.5"} />
          ) : (
            <RefreshCw />
          )}
          Rerun review
          <ChevronDown className="opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>Rerun review of PR #{prNumber}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => rerun.mutate("incremental")}>
          <div className="flex flex-col gap-0.5">
            <span>Incremental</span>
            <span className="text-xs text-muted-foreground">
              Only changes since the last review
            </span>
          </div>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => rerun.mutate("full")}>
          <div className="flex flex-col gap-0.5">
            <span>Full review</span>
            <span className="text-xs text-muted-foreground">Review the entire pull request</span>
          </div>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
