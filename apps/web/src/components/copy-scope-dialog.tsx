import type { RepositoryView } from "@cucabot/contract";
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
import { Check, Copy, Layers, Search } from "lucide-react";
import { useMemo, useState } from "react";

const ORG_TARGET = "org";

/** Dialog to copy a memory or guideline (or all of them) to another repository or org-wide. */
export function CopyScopeDialog({
  title,
  description,
  repositories,
  excludeRepoId,
  pending,
  onConfirm,
  onClose,
}: {
  readonly title: string;
  readonly description: string;
  readonly repositories: ReadonlyArray<RepositoryView>;
  readonly excludeRepoId: number | null;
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
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search destination repository…"
              className="pl-9"
            />
          </div>
          <div className="max-h-64 overflow-y-auto rounded-md border p-1">
            {excludeRepoId !== null ? (
              <button
                type="button"
                className="flex w-full items-center justify-between rounded-sm px-2.5 py-2 text-left text-sm hover:bg-accent"
                onClick={() => setSelected(ORG_TARGET)}
              >
                <span className="flex items-center gap-2 font-medium">
                  <Layers className="size-4 text-muted-foreground" />
                  All repositories (org-wide)
                </span>
                {selected === ORG_TARGET ? <Check className="size-4" /> : null}
              </button>
            ) : null}
            {filtered.map((repo) => {
              const key = String(repo.id);
              return (
                <button
                  key={repo.id}
                  type="button"
                  className="flex w-full items-center justify-between rounded-sm px-2.5 py-2 text-left text-sm hover:bg-accent"
                  onClick={() => setSelected(key)}
                >
                  <span className="truncate">
                    <span className="font-medium">{repo.name}</span>
                    <span className="ml-1.5 font-mono text-xs text-muted-foreground">
                      {repo.owner}/{repo.name}
                    </span>
                  </span>
                  {selected === key ? <Check className="size-4 shrink-0" /> : null}
                </button>
              );
            })}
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
