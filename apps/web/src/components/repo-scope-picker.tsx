import type { RepositoryView } from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import { Input } from "@cucabot/ui/components/input";
import { Popover, PopoverContent, PopoverTrigger } from "@cucabot/ui/components/popover";
import { Separator } from "@cucabot/ui/components/separator";
import { SidebarMenuButton } from "@cucabot/ui/components/sidebar";
import { Check, ChevronsUpDown, FolderGit2, Layers, Search } from "lucide-react";
import { useMemo, useState } from "react";

const monogram = (name: string): string =>
  name
    .split(/[-_.\s]+/)
    .filter((part) => part.length > 0)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("") || "R";

/**
 * T3 Code-style global repository scope picker for the sidebar: defaults to
 * "All repositories", with live search and enabled repositories surfaced first.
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
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <SidebarMenuButton
          aria-label="Select repository scope"
          className="border border-sidebar-border bg-sidebar-accent/40 data-[state=open]:bg-sidebar-accent"
        >
          {selected === undefined ? (
            <Layers className="text-muted-foreground" />
          ) : (
            <FolderGit2 className={selected.enabled ? "text-success" : "text-muted-foreground"} />
          )}
          <span className="truncate font-medium">
            {selected === undefined ? "All repositories" : selected.name}
          </span>
          <ChevronsUpDown className="ml-auto size-3.5 text-muted-foreground" />
        </SidebarMenuButton>
      </PopoverTrigger>
      <PopoverContent align="start" side="right" sideOffset={8} className="w-80 p-0">
        <div className="relative p-2">
          <Search className="pointer-events-none absolute top-1/2 left-4.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search repositories"
            aria-label="Search repositories"
            className="h-8 pl-8"
          />
        </div>
        <Separator />
        <div className="max-h-80 overflow-y-auto p-1">
          {query.trim() === "" ? (
            <Button
              type="button"
              variant="ghost"
              className="h-auto w-full justify-between gap-2 px-2.5 py-2 text-left font-normal"
              onClick={() => {
                onSelect(undefined);
                setOpen(false);
              }}
            >
              <div className="flex items-center gap-2.5">
                <div className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted">
                  <Layers className="size-3.5" />
                </div>
                <div>
                  <div className="text-sm font-medium">All repositories</div>
                  <div className="text-[11px] text-muted-foreground">
                    Org defaults · {enabledCount} of {repositories.length} enabled
                  </div>
                </div>
              </div>
              {selectedRepoId === undefined ? <Check className="size-4 shrink-0" /> : null}
            </Button>
          ) : null}

          {filtered.length === 0 ? (
            <div className="flex flex-col items-center gap-1 py-6 text-center text-xs text-muted-foreground">
              <FolderGit2 className="size-5 opacity-50" />
              <span>No matching repositories</span>
            </div>
          ) : (
            filtered.map((repo) => (
              <Button
                key={repo.id}
                type="button"
                variant="ghost"
                className="h-auto w-full justify-between gap-2 px-2.5 py-2 text-left font-normal"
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
              </Button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
