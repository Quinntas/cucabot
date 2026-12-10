import { queryKeys } from "@cucabot/client";
import type { RepositoryView } from "@cucabot/contract";
import { Button } from "@cucabot/ui/components/button";
import { Input } from "@cucabot/ui/components/input";
import { Label } from "@cucabot/ui/components/label";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@cucabot/ui/components/popover";
import { Spinner } from "@cucabot/ui/components/spinner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { FlaskConical } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";

/**
 * Reviews any pull request (open, merged, or closed) with the repository's current
 * settings without posting to GitHub. A safe way to try cucabot or tune settings.
 */
export function DryRunButton({
  repository,
  isAdmin,
}: {
  readonly repository: RepositoryView;
  readonly isAdmin: boolean;
}) {
  const { api } = useRouteContext({ from: "__root__" });
  const queryClient = useQueryClient();
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [number, setNumber] = useState("");
  const parsed = Number.parseInt(number, 10);
  const valid = Number.isInteger(parsed) && parsed > 0 && String(parsed) === number.trim();

  const dryRun = useMutation({
    mutationFn: (prNumber: number) =>
      api.dryRunReview(repository.installationId, repository.id, prNumber),
    onSuccess: async (result) => {
      if (result.queued) {
        toast.success(`Dry run of PR #${result.prNumber} queued`, {
          description: "Nothing is posted to GitHub. The report shows up under Reviews.",
        });
      } else {
        toast.info(`A dry run of PR #${result.prNumber} is already queued`);
      }
      setOpen(false);
      setNumber("");
      await queryClient.invalidateQueries({
        queryKey: queryKeys.runsAll(repository.installationId),
      });
    },
    onError: (error) => toast.error(error.message),
  });

  if (!isAdmin) {
    return (
      <AdminButton isAdmin={false} size="sm" variant="outline">
        <FlaskConical />
        Dry run
      </AdminButton>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" disabled={!repository.enabled}>
          <FlaskConical />
          Dry run
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <PopoverHeader>
          <PopoverTitle>Dry-run a review</PopoverTitle>
          <PopoverDescription>
            Review a past or open pull request in {repository.name} with the current settings.
            Nothing is posted to GitHub.
          </PopoverDescription>
        </PopoverHeader>
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) {
              dryRun.mutate(parsed);
            }
          }}
        >
          <div className="flex flex-1 flex-col gap-1.5">
            <Label htmlFor={inputId}>Pull request number</Label>
            <Input
              id={inputId}
              inputMode="numeric"
              placeholder="42"
              value={number}
              onChange={(event) => setNumber(event.target.value)}
            />
          </div>
          <Button type="submit" size="sm" disabled={!valid || dryRun.isPending}>
            {dryRun.isPending ? <Spinner className="size-3.5" /> : null}
            Run
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
