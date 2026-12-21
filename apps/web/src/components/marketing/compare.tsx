import { BRAND } from "@cucabot/contract";
import { Button } from "@cucabot/ui/components/button";
import { Link } from "@tanstack/react-router";
import { ArrowRight, ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { PublicLayout } from "#components/marketing/public-shell";

export interface CompareRow {
  readonly label: string;
  readonly ours: ReactNode;
  readonly theirs: ReactNode;
}

const selfHostUrl = `https://github.com/${BRAND.githubRepo}#self-hosting-with-docker`;

/** Calls to action shared by the comparison and solution pages. */
export function CompareActions() {
  return (
    <div className="flex flex-wrap gap-3">
      <Button asChild>
        <Link to="/login">
          Start free
          <ArrowRight className="size-4" aria-hidden />
        </Link>
      </Button>
      <Button variant="outline" asChild>
        <a href={selfHostUrl} target="_blank" rel="noreferrer">
          Self-host with Docker
          <ExternalLink className="size-3.5" aria-hidden />
        </a>
      </Button>
    </div>
  );
}

/** A side-by-side table; `theirsLabel` names the other product. */
export function CompareTable({
  theirsLabel,
  rows,
  caption,
}: {
  readonly theirsLabel: string;
  readonly rows: ReadonlyArray<CompareRow>;
  readonly caption: ReactNode;
}) {
  return (
    <div className="overflow-x-auto rounded-xl border">
      <table className="w-full min-w-[560px] text-left text-sm">
        <caption className="caption-bottom px-4 py-3 text-left text-xs text-muted-foreground">
          {caption}
        </caption>
        <thead className="bg-card">
          <tr className="border-b">
            <th scope="col" className="w-1/4 px-4 py-3 font-medium text-muted-foreground">
              <span className="sr-only">Feature</span>
            </th>
            <th scope="col" className="px-4 py-3 font-semibold text-foreground">
              {BRAND.displayName}
            </th>
            <th scope="col" className="px-4 py-3 font-semibold text-foreground">
              {theirsLabel}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} className="border-b align-top last:border-b-0">
              <th scope="row" className="px-4 py-3 font-medium text-foreground">
                {row.label}
              </th>
              <td className="px-4 py-3 text-muted-foreground">{row.ours}</td>
              <td className="px-4 py-3 text-muted-foreground">{row.theirs}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Layout for comparison and solution pages: a hero with actions, then prose. */
export function ComparePageLayout({
  eyebrow,
  title,
  summary,
  children,
}: {
  readonly eyebrow: string;
  readonly title: string;
  readonly summary: string;
  readonly children: ReactNode;
}) {
  return (
    <PublicLayout>
      <div className="mx-auto max-w-4xl space-y-12 px-4 py-12 sm:px-6 lg:py-16">
        <header className="space-y-4">
          <span className="eyebrow">{eyebrow}</span>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
          <p className="text-base leading-relaxed text-muted-foreground">{summary}</p>
          <CompareActions />
        </header>
        <article className="space-y-10 text-sm leading-relaxed text-muted-foreground [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_h2]:text-foreground [&_li]:ml-5 [&_li]:list-disc [&_section]:space-y-3 [&_strong]:font-medium [&_strong]:text-foreground">
          {children}
        </article>
        <footer className="space-y-4 rounded-xl border bg-card p-6">
          <p className="text-base font-medium text-foreground">
            Try it on a repository today. The Free plan needs no card.
          </p>
          <CompareActions />
        </footer>
      </div>
    </PublicLayout>
  );
}
