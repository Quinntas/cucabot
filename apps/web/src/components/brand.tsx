import { cn } from "@cucabot/ui/lib/utils";

/** The cucabot mark: a "C" with a bot eye (see docs/brand/identity.md). */
export function Mark({ className }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={cn("size-8", className)} role="img" aria-label="cucabot">
      <rect width="64" height="64" rx="16" fill="#0B0D0B" />
      <path
        d="M40.6 21.4A15 15 0 1 0 40.6 42.6"
        fill="none"
        stroke="#C6F432"
        strokeWidth="8"
        strokeLinecap="round"
      />
      <circle cx="44.5" cy="32" r="4.5" fill="#C6F432" />
    </svg>
  );
}

export function Wordmark({ className }: { readonly className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <Mark className="size-7" />
      <span className="text-lg font-semibold tracking-tight">cucabot</span>
    </span>
  );
}
