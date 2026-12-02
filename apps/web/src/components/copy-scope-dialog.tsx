import type { RepositoryView } from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@cucabot/ui/components/dialog";
import { Input } from "@cucabot/ui/components/input";
import { Check, Copy, FolderGit2, Layers, Search } from "lucide-react";
import { useMemo, useState } from "react";

const ORG_TARGET = "org";

/** Dialog to copy a memory or guideline (or all of them) to another repository or org-wide. */
export function CopyScopeDialog({
  title,
  description,
  repositories,
  excludeRepoId,
  allowOrgTarget = true,
  pending,
  onConfirm,
  onClose,
}: {
  readonly title: string;
  readonly description: string;
  readonly repositories: ReadonlyArray<RepositoryView>;
  readonly excludeRepoId: number | null;
  readonly allowOrgTarget?: boolean;
  readonly pending: boolean;
  readonly onConfirm: (targetRepoId: number | null) => Promise<void>;
  readonly onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return repositories
      .filter((repo) => repo.id !== excludeRepoId)
      .filter(
        (repo) =>
          needle === "" ||
          repo.name.toLowerCase().includes(needle) ||
          `${repo.owner}/${repo.name}`.toLowerCase().includes(needle),
      )
      .toSorted((left, right) => {
        if (left.enabled !== right.enabled) {
          return Number(right.enabled) - Number(left.enabled);
        }
        return left.name.localeCompare(right.name);
      });
  }, [repositories, excludeRepoId, query]);

  const submit = async () => {
    if (selected === null) {
      return;
    }
    const targetRepoId = selected === ORG_TARGET ? null : Number(selected);
    await onConfirm(targetRepoId);
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md overflow-hidden">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search destination repository…"
              className="pl-9"
            />
          </div>
          <div className="max-h-64 w-full overflow-x-hidden overflow-y-auto rounded-md border p-1">
            {allowOrgTarget && excludeRepoId !== null ? (
              <Button
                type="button"
                variant={selected === ORG_TARGET ? "secondary" : "ghost"}
                className="h-auto w-full min-w-0 justify-between gap-2 px-2.5 py-2 text-left text-sm font-normal whitespace-normal"
                onClick={() => setSelected(ORG_TARGET)}
              >
                <span className="flex min-w-0 flex-1 items-center gap-2 truncate font-medium">
                  <Layers className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">All repositories (org-wide)</span>
                </span>
                {selected === ORG_TARGET ? <Check className="size-4 shrink-0" /> : null}
              </Button>
            ) : null}
            {filtered.length === 0 ? (
              <div className="flex flex-col items-center gap-1 py-6 text-center text-xs text-muted-foreground">
                <FolderGit2 className="size-5 opacity-50" />
                <span>No matching repositories</span>
              </div>
            ) : (
              filtered.map((repo) => {
                const key = String(repo.id);
                const isSelected = selected === key;
                return (
                  <Button
                    key={repo.id}
                    type="button"
                    variant={isSelected ? "secondary" : "ghost"}
                    className="h-auto w-full min-w-0 justify-between gap-2 px-2.5 py-2 text-left text-sm font-normal whitespace-normal"
                    onClick={() => setSelected(key)}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium">{repo.name}</span>
                        {repo.enabled ? (
                          <Badge
                            variant="outline"
                            className="h-4 shrink-0 border-transparent bg-success/15 px-1 text-[10px] text-success"
                          >
                            On
                          </Badge>
                        ) : null}
                      </div>
                      <div className="truncate font-mono text-[11px] text-muted-foreground">
                        {repo.owner}/{repo.name}
                      </div>
                    </div>
                    {isSelected ? <Check className="size-4 shrink-0" /> : null}
                  </Button>
                );
              })
            )}
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={selected === null || pending}
            onClick={() => void submit()}
          >
            <Copy />
            {pending ? "Copying…" : "Copy"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
