import type { RepositoryView } from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@cucabot/ui/components/popover";
import { Check, ChevronDown, FolderGit2, Layers, Search } from "lucide-react";
import { useMemo, useState } from "react";

const monogram = (name: string): string =>
  name
    .split(/[-_.\s]+/)
    .filter((part) => part.length > 0)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("") || "R";

/**
 * T3 Code-style global scope dropdown: defaults to "All repositories", with
 * live search and enabled repositories surfaced first.
 */
export function RepoScopePicker({
  repositories,
  selectedRepoId,
  onSelect,
}: {
  readonly repositories: ReadonlyArray<RepositoryView>;
  readonly selectedRepoId: number | undefined;
  readonly onSelect: (repoId: number | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const selected = repositories.find((repo) => repo.id === selectedRepoId);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list =
      needle === ""
        ? repositories
        : repositories.filter(
            (repo) =>
              repo.name.toLowerCase().includes(needle) ||
              `${repo.owner}/${repo.name}`.toLowerCase().includes(needle),
          );
    return list.toSorted((left, right) => {
      if (left.enabled !== right.enabled) {
        return Number(right.enabled) - Number(left.enabled);
      }
      return left.name.localeCompare(right.name);
    });
  }, [repositories, query]);

  const enabledCount = useMemo(
    () => repositories.filter((repo) => repo.enabled).length,
    [repositories],
  );

  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className="hidden sm:inline">Scope:</span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 gap-2 px-2.5 text-xs font-medium text-foreground"
            aria-label="Select repository scope"
          >
            {selected === undefined ? (
              <>
                <Layers className="size-3.5 text-muted-foreground" />
                <span>All repositories</span>
              </>
            ) : (
              <>
                <span
                  className={
                    selected.enabled
                      ? "size-2 rounded-full bg-success"
                      : "size-2 rounded-full bg-muted-foreground/40"
                  }
                />
                <span className="max-w-44 truncate">{selected.name}</span>
              </>
            )}
            <ChevronDown className="size-3.5 text-muted-foreground" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 p-0">
          <div className="flex items-center border-b px-3 py-2">
            <Search className="mr-2 size-4 shrink-0 text-muted-foreground" />
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search repositories"
              className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>
          <div className="max-h-80 overflow-y-auto p-1">
            {query.trim() === "" ? (
              <button
                type="button"
                className="flex w-full items-center justify-between gap-2 rounded-sm px-2.5 py-2 text-left text-sm hover:bg-accent hover:text-accent-foreground"
                onClick={() => {
                  onSelect(undefined);
                  setOpen(false);
                }}
              >
                <div className="flex items-center gap-2.5">
                  <div className="flex size-6 items-center justify-center rounded-md bg-muted">
                    <Layers className="size-3.5" />
                  </div>
                  <div>
                    <div className="font-medium">All repositories</div>
                    <div className="text-[11px] text-muted-foreground">
                      Org defaults · {enabledCount} of {repositories.length} enabled
                    </div>
                  </div>
                </div>
                {selectedRepoId === undefined ? <Check className="size-4 shrink-0" /> : null}
              </button>
            ) : null}

            {filtered.length === 0 ? (
              <div className="flex flex-col items-center gap-1 py-6 text-center text-xs text-muted-foreground">
                <FolderGit2 className="size-5 opacity-50" />
                <span>No matching repositories</span>
              </div>
            ) : (
              filtered.map((repo) => (
                <button
                  key={repo.id}
                  type="button"
                  className="flex w-full items-center justify-between gap-2 rounded-sm px-2.5 py-2 text-left hover:bg-accent hover:text-accent-foreground"
                  onClick={() => {
                    onSelect(repo.id);
                    setQuery("");
                    setOpen(false);
                  }}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <div
                      className={
                        repo.enabled
                          ? "flex size-6 shrink-0 items-center justify-center rounded-md bg-brand-soft font-mono text-[10px] font-semibold text-brand-soft-foreground"
                          : "flex size-6 shrink-0 items-center justify-center rounded-md bg-muted font-mono text-[10px] text-muted-foreground"
                      }
                    >
                      {monogram(repo.name)}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-sm font-medium">{repo.name}</span>
                        {repo.enabled ? (
                          <Badge
                            variant="outline"
                            className="h-4 border-transparent bg-success/15 px-1 text-[10px] text-success"
                          >
                            On
                          </Badge>
                        ) : null}
                      </div>
                      <div className="truncate font-mono text-[11px] text-muted-foreground">
                        {repo.owner}/{repo.name}
                      </div>
                    </div>
                  </div>
                  {selectedRepoId === repo.id ? <Check className="size-4 shrink-0" /> : null}
                </button>
              ))
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
