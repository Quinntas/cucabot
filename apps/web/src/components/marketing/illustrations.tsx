import { BRAND } from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import { cn } from "@cucabot/ui/lib/utils";
import { Check, GitPullRequest, Network, ShieldAlert, Sparkles, Terminal } from "lucide-react";
import { useState } from "react";
import { Mark } from "#components/brand";

type HeroTabId = "graph" | "security" | "memory";

interface HeroScenario {
  readonly id: HeroTabId;
  readonly label: string;
  readonly prTitle: string;
  readonly prNumber: string;
  readonly diffStats: string;
  readonly filePath: string;
  readonly severityLabel: string;
  readonly severityDotClass: string;
  readonly metaTag: string;
  readonly headline: string;
  readonly explanation: string;
  readonly diffLines: ReadonlyArray<{
    readonly num: string;
    readonly kind: "context" | "del" | "add";
    readonly text: string;
  }>;
  readonly contextLabel: string;
  readonly contextDetail: string;
  readonly replyCommand: string;
  readonly replyResult: string;
}

const HERO_SCENARIOS: ReadonlyArray<HeroScenario> = [
  {
    id: "graph",
    label: "Code Graph",
    prTitle: "feat(billing): enforce active customer before renewal charge",
    prNumber: "#418",
    diffStats: "+142 −19 · 6 files",
    filePath: "src/billing/charge.ts:42",
    severityLabel: "High",
    severityDotClass: "bg-severity-high",
    metaTag: "bug · Blocker · 94% confidence",
    headline: "`customer` can be null for soft-deleted accounts",
    explanation:
      "findCustomer() in src/billing/customers.ts returns null when deletedAt is set. Both webhookRenewal() and retryInvoice() pass unverified IDs here.",
    diffLines: [
      { num: " 41", kind: "context", text: "const customer = await findCustomer(id);" },
      { num: "-42", kind: "del", text: "return chargeCard(customer.cardId, amount);" },
      { num: "+42", kind: "add", text: "if (!customer) return notFound(id);" },
      { num: "+43", kind: "add", text: "return chargeCard(customer.cardId, amount);" },
    ],
    contextLabel: "Critic-verified · Graph depth 2",
    contextDetail: "2 callers · workspace alias resolved · charge.test.ts unedited",
    replyCommand: `@${BRAND.botAlias} fix this`,
    replyResult: "Auto-resolved in 9f2c4a1 · Ready to Merge",
  },
  {
    id: "security",
    label: "Secret Scan",
    prTitle: "chore(ci): wire staging webhook verification smoke test",
    prNumber: "#421",
    diffStats: "+38 −4 · 2 files",
    filePath: "scripts/smoke-webhook.ts:14",
    severityLabel: "Critical",
    severityDotClass: "bg-severity-critical",
    metaTag: "security · Blocker · deterministic",
    headline: "Live provider token committed on added line",
    explanation:
      "Deterministic secret scanner matched a high-entropy Stripe live key pattern before LLM invocation. Rotate the credential and read from process.env.",
    diffLines: [
      { num: " 13", kind: "context", text: "const endpoint = process.env.WEBHOOK_URL;" },
      { num: "-14", kind: "del", text: 'const token = "stripe_live_example_redacted";' },
      { num: "+14", kind: "add", text: 'const token = requireEnv("STRIPE_WEBHOOK_TOKEN");' },
    ],
    contextLabel: "Deterministic scanner",
    contextDetail: "0ms LLM wait · Check run marked failing",
    replyCommand: `@${BRAND.botAlias} compliance`,
    replyResult: "SOC 2 scan: 1 secret finding · 0 access regressions",
  },
  {
    id: "memory",
    label: "Review Memory",
    prTitle: "feat(migrations): backfill installation plan quotas",
    prNumber: "#425",
    diffStats: "+64 −0 · 3 files",
    filePath: "packages/db/drizzle/0014_quotas.sql:8",
    severityLabel: "High",
    severityDotClass: "bg-severity-high",
    metaTag: "convention · Org norm · 91% confidence",
    headline: "Avoid table-locking NOT NULL without default on live tables",
    explanation:
      "Matches org norm learned from 4 resolved PRs across api-core and billing-service: add nullable column first, backfill in batches, then validate constraint.",
    diffLines: [
      { num: "  7", kind: "context", text: "ALTER TABLE installation_billing" },
      { num: "- 8", kind: "del", text: "  ADD COLUMN quota_cap integer NOT NULL;" },
      { num: "+ 8", kind: "add", text: "  ADD COLUMN quota_cap integer DEFAULT 30 NOT NULL;" },
    ],
    contextLabel: "Org memory · 4 PRs",
    contextDetail: "Promoted from 2 repos · Protected norm",
    replyCommand: `@${BRAND.botAlias} review`,
    replyResult: "Incremental pass clean · Ready to Merge",
  },
];

/** Interactive above-the-fold PR review showcase grounded in real cucabot output. */
export function HeroReviewIllustration({ className }: { readonly className?: string }) {
  const [activeId, setActiveId] = useState<HeroTabId>("graph");
  const scenario = HERO_SCENARIOS.find((item) => item.id === activeId) ?? HERO_SCENARIOS[0];

  if (scenario === undefined) {
    return null;
  }

  return (
    <div className={cn("relative min-w-0", className)}>
      <div
        className="pointer-events-none absolute -inset-4 rounded-3xl bg-brand/10 blur-2xl dark:bg-brand/12"
        aria-hidden
      />
      <div className="relative min-w-0 overflow-hidden rounded-xl border bg-card shadow-lg shadow-black/5 dark:shadow-black/40">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/60 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <GitPullRequest className="size-4 shrink-0 text-success" aria-hidden />
            <span className="truncate font-mono text-xs font-medium text-foreground">
              {scenario.prTitle}
            </span>
            <span className="shrink-0 font-mono text-xs text-muted-foreground">
              {scenario.prNumber}
            </span>
          </div>
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
            {scenario.diffStats}
          </span>
        </div>

        {/* Scenario switcher */}
        <div
          className="flex flex-wrap items-center gap-1.5 border-b px-4 py-2"
          role="tablist"
          aria-label="Preview cucabot review scenarios"
        >
          {HERO_SCENARIOS.map((item) => {
            const active = item.id === scenario.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveId(item.id)}
                className={cn(
                  "shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 font-mono text-[11px] font-medium transition-colors",
                  active
                    ? "bg-brand-soft text-brand-soft-foreground"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {item.label}
              </button>
            );
          })}
          <span className="ml-auto hidden shrink-0 font-mono text-[11px] text-muted-foreground xl:inline">
            Critic-verified
          </span>
        </div>

        {/* Review finding card */}
        <div className="space-y-4 p-4 sm:p-5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Mark className="size-5 shrink-0" />
            <span className="font-semibold text-foreground">{BRAND.displayName}</span>
            <span className="inline-flex items-center gap-1.5 rounded-sm border bg-muted px-1.5 py-0.5 font-medium">
              <span className={cn("size-2 rounded-full", scenario.severityDotClass)} aria-hidden />
              {scenario.severityLabel}
            </span>
            <span className="text-muted-foreground">{scenario.metaTag}</span>
            <span className="ml-auto font-mono text-[11px] text-muted-foreground">
              {scenario.filePath}
            </span>
          </div>

          <div className="space-y-1.5">
            <p className="text-sm font-semibold text-foreground">{scenario.headline}</p>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {scenario.explanation}
            </p>
          </div>

          {/* Committable diff block */}
          <div className="overflow-x-auto rounded-lg border bg-muted/50">
            <div className="flex items-center justify-between border-b bg-muted/80 px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
              <span>Suggested change</span>
              <span className="text-link">Committable suggestion</span>
            </div>
            <pre className="p-3 font-mono text-xs leading-5">
              {scenario.diffLines.map((line) => (
                <div
                  key={`${line.num}-${line.text}`}
                  className={cn(
                    "rounded-xs px-1.5",
                    line.kind === "del" && "bg-destructive/10 text-destructive",
                    line.kind === "add" && "bg-success/10 text-success",
                    line.kind === "context" && "text-muted-foreground",
                  )}
                >
                  <span className="mr-3 inline-block w-7 select-none opacity-70">{line.num}</span>
                  <span>{line.text}</span>
                </div>
              ))}
            </pre>
          </div>

          {/* Context & resolution footer */}
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="flex items-start gap-2.5 rounded-lg border bg-muted/40 px-3 py-2.5">
              <Network className="mt-0.5 size-4 shrink-0 text-link" aria-hidden />
              <div className="min-w-0">
                <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-foreground">
                  {scenario.contextLabel}
                </p>
                <p className="truncate text-xs text-muted-foreground">{scenario.contextDetail}</p>
              </div>
            </div>
            <div className="flex items-start gap-2.5 rounded-lg border bg-muted/40 px-3 py-2.5">
              <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
              <div className="min-w-0">
                <p className="font-mono text-[11px] font-medium text-foreground">
                  {scenario.replyCommand}
                </p>
                <p className="truncate text-xs text-success">{scenario.replyResult}</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Custom SVG illustration: tree-sitter code graph traversal across callers, defs, and tests. */
export function CodeGraphIllustration({ className }: { readonly className?: string }) {
  return (
    <div className={cn("overflow-hidden rounded-xl border bg-card p-4 sm:p-5", className)}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="eyebrow">TREE-SITTER SYMBOL GRAPH · DEPTH 2</span>
        <Badge variant="outline" className="font-mono text-[11px]">
          12k token budget
        </Badge>
      </div>
      <svg
        viewBox="0 0 560 320"
        className="h-auto w-full"
        role="img"
        aria-label="Tree-sitter code graph showing changed symbol createCharge connected to callers, outbound definitions, and related tests"
      >
        <defs>
          <pattern id="cg-grid" width="24" height="24" patternUnits="userSpaceOnUse">
            <path
              d="M 24 0 L 0 0 0 24"
              fill="none"
              stroke="var(--border)"
              strokeWidth="0.8"
              opacity="0.55"
            />
          </pattern>
        </defs>

        <rect width="560" height="320" rx="10" fill="var(--muted)" fillOpacity="0.45" />
        <rect width="560" height="320" rx="10" fill="url(#cg-grid)" />

        {/* Depth traversal rings centered on changed symbol */}
        <circle
          cx="280"
          cy="148"
          r="118"
          fill="none"
          stroke="var(--border)"
          strokeDasharray="4 4"
          strokeWidth="1.2"
        />
        <circle
          cx="280"
          cy="148"
          r="74"
          fill="none"
          stroke="var(--link)"
          strokeDasharray="3 4"
          strokeWidth="1.2"
          opacity="0.55"
        />

        {/* Typed graph edges */}
        <path
          d="M 150 76 C 195 76, 200 132, 224 140"
          fill="none"
          stroke="var(--link)"
          strokeWidth="1.75"
        />
        <path
          d="M 150 220 C 195 220, 200 164, 224 156"
          fill="none"
          stroke="var(--link)"
          strokeWidth="1.75"
        />
        <path
          d="M 336 140 C 370 132, 376 76, 408 76"
          fill="none"
          stroke="var(--severity-high)"
          strokeWidth="1.75"
        />
        <path
          d="M 336 156 C 370 164, 376 220, 408 220"
          fill="none"
          stroke="var(--success)"
          strokeWidth="1.75"
        />

        {/* Edge badges */}
        <g fontFamily="var(--font-mono)" fontSize="9.5" fontWeight="600">
          <rect
            x="156"
            y="95"
            width="58"
            height="18"
            rx="4"
            fill="var(--card)"
            stroke="var(--border)"
          />
          <text x="185" y="107" textAnchor="middle" fill="var(--link)">
            CALLER
          </text>

          <rect
            x="150"
            y="186"
            width="64"
            height="18"
            rx="4"
            fill="var(--card)"
            stroke="var(--border)"
          />
          <text x="182" y="198" textAnchor="middle" fill="var(--link)">
            IMPORTS
          </text>

          <rect
            x="342"
            y="95"
            width="62"
            height="18"
            rx="4"
            fill="var(--card)"
            stroke="var(--border)"
          />
          <text x="373" y="107" textAnchor="middle" fill="var(--severity-high)">
            NULLABLE
          </text>

          <rect
            x="344"
            y="186"
            width="60"
            height="18"
            rx="4"
            fill="var(--card)"
            stroke="var(--border)"
          />
          <text x="374" y="198" textAnchor="middle" fill="var(--success)">
            TESTED BY
          </text>
        </g>

        {/* Left caller node 1 */}
        <g transform="translate(22, 46)">
          <rect
            width="128"
            height="58"
            rx="8"
            fill="var(--card)"
            stroke="var(--border)"
            strokeWidth="1.2"
          />
          <text
            x="12"
            y="24"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="10"
          >
            webhook.ts
          </text>
          <text
            x="12"
            y="43"
            fill="var(--foreground)"
            fontFamily="var(--font-mono)"
            fontSize="11.5"
            fontWeight="600"
          >
            onRenewal()
          </text>
        </g>

        {/* Left caller node 2 */}
        <g transform="translate(22, 190)">
          <rect
            width="128"
            height="58"
            rx="8"
            fill="var(--card)"
            stroke="var(--border)"
            strokeWidth="1.2"
          />
          <text
            x="12"
            y="24"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="10"
          >
            invoices.ts
          </text>
          <text
            x="12"
            y="43"
            fill="var(--foreground)"
            fontFamily="var(--font-mono)"
            fontSize="11.5"
            fontWeight="600"
          >
            retryInvoice()
          </text>
        </g>

        {/* Center changed symbol node */}
        <g transform="translate(208, 114)">
          <rect
            width="144"
            height="68"
            rx="10"
            fill="var(--primary)"
            stroke="var(--primary)"
            strokeWidth="1.5"
          />
          <text
            x="14"
            y="25"
            fill="var(--primary-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="9.5"
            fontWeight="600"
            opacity="0.78"
          >
            CHANGED IN DIFF
          </text>
          <text
            x="14"
            y="45"
            fill="var(--primary-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="12.5"
            fontWeight="700"
          >
            createCharge()
          </text>
          <text
            x="14"
            y="60"
            fill="var(--primary-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="9.5"
            opacity="0.8"
          >
            src/billing/charge.ts
          </text>
        </g>

        {/* Right outbound definition node */}
        <g transform="translate(408, 46)">
          <rect
            width="130"
            height="58"
            rx="8"
            fill="var(--card)"
            stroke="var(--severity-high)"
            strokeWidth="1.4"
          />
          <text
            x="12"
            y="24"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="10"
          >
            customers.ts
          </text>
          <text
            x="12"
            y="43"
            fill="var(--foreground)"
            fontFamily="var(--font-mono)"
            fontSize="11.5"
            fontWeight="600"
          >
            findCustomer()
          </text>
        </g>

        {/* Right test link node */}
        <g transform="translate(408, 190)">
          <rect
            width="130"
            height="58"
            rx="8"
            fill="var(--card)"
            stroke="var(--success)"
            strokeWidth="1.4"
          />
          <text
            x="12"
            y="24"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="10"
          >
            charge.test.ts
          </text>
          <text
            x="12"
            y="43"
            fill="var(--foreground)"
            fontFamily="var(--font-mono)"
            fontSize="11.5"
            fontWeight="600"
          >
            deleted acct
          </text>
        </g>

        {/* Bottom parser legend strip */}
        <g transform="translate(22, 274)">
          <rect width="516" height="30" rx="6" fill="var(--card)" stroke="var(--border)" />
          <text
            x="14"
            y="19"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="10"
          >
            On-the-fly PR AST + tsconfig/monorepo aliases: TS · TSX · JS · Py · Go · Java · Rust
          </text>
        </g>
      </svg>
    </div>
  );
}

/** Custom SVG illustration: review memory lifecycle and noise suppression. */
export function MemoryLifecycleIllustration({ className }: { readonly className?: string }) {
  return (
    <div className={cn("overflow-hidden rounded-xl border bg-card p-4 sm:p-5", className)}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="eyebrow">REVIEW MEMORY LIFECYCLE</span>
        <Badge variant="outline" className="font-mono text-[11px]">
          Auto-promoted at ≥ 2 repos
        </Badge>
      </div>
      <svg
        viewBox="0 0 560 300"
        className="h-auto w-full"
        role="img"
        aria-label="Review memory lifecycle showing resolved PR threads promoted into active memory and org norms, while dismissed comments are suppressed"
      >
        <rect width="560" height="300" rx="10" fill="var(--muted)" fillOpacity="0.45" />

        {/* Upper flow arrows */}
        <path d="M 164 88 L 202 88" stroke="var(--link)" strokeWidth="1.75" strokeLinecap="round" />
        <polygon points="202,83 212,88 202,93" fill="var(--link)" />

        <path d="M 358 88 L 392 88" stroke="var(--link)" strokeWidth="1.75" strokeLinecap="round" />
        <polygon points="392,83 402,88 392,93" fill="var(--link)" />

        {/* Step 1: Signal source */}
        <g transform="translate(20, 44)">
          <rect width="144" height="88" rx="8" fill="var(--card)" stroke="var(--border)" />
          <text x="12" y="24" fill="var(--link)" fontFamily="var(--font-mono)" fontSize="9.5">
            01 · SIGNAL
          </text>
          <text
            x="12"
            y="45"
            fill="var(--foreground)"
            fontFamily="var(--font-sans)"
            fontSize="12.5"
            fontWeight="600"
          >
            Resolved thread
          </text>
          <text
            x="12"
            y="63"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-sans)"
            fontSize="10.5"
          >
            Replies &amp; merged fixes
          </text>
          <text
            x="12"
            y="78"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="9.5"
          >
            even on unmerged PRs
          </text>
        </g>

        {/* Step 2: Repo memory */}
        <g transform="translate(212, 44)">
          <rect width="146" height="88" rx="8" fill="var(--card)" stroke="var(--border)" />
          <text x="12" y="24" fill="var(--link)" fontFamily="var(--font-mono)" fontSize="9.5">
            02 · REPO MEMORY
          </text>
          <text
            x="12"
            y="45"
            fill="var(--foreground)"
            fontFamily="var(--font-sans)"
            fontSize="12.5"
            fontWeight="600"
          >
            Confidence 87%
          </text>
          {/* Progress bar */}
          <rect x="12" y="56" width="120" height="6" rx="3" fill="var(--muted)" />
          <rect x="12" y="56" width="104" height="6" rx="3" fill="var(--success)" />
          <text
            x="12"
            y="78"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="9.5"
          >
            4 observations · Active
          </text>
        </g>

        {/* Step 3: Org norm */}
        <g transform="translate(402, 44)">
          <rect
            width="138"
            height="88"
            rx="8"
            fill="var(--brand-soft)"
            stroke="var(--link)"
            strokeWidth="1.4"
          />
          <text
            x="12"
            y="24"
            fill="var(--brand-soft-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="9.5"
            fontWeight="600"
          >
            03 · ORG NORM
          </text>
          <text
            x="12"
            y="45"
            fill="var(--brand-soft-foreground)"
            fontFamily="var(--font-sans)"
            fontSize="12.5"
            fontWeight="700"
          >
            Team standard
          </text>
          <text
            x="12"
            y="63"
            fill="var(--brand-soft-foreground)"
            fontFamily="var(--font-sans)"
            fontSize="10.5"
            opacity="0.85"
          >
            Shared across repos
          </text>
          <text
            x="12"
            y="78"
            fill="var(--brand-soft-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="9.5"
          >
            Pin · Protect · Copy
          </text>
        </g>

        {/* Lower noise-suppression rail */}
        <line x1="20" y1="162" x2="540" y2="162" stroke="var(--border)" strokeDasharray="4 4" />

        <path
          d="M 218 228 L 284 228"
          stroke="var(--muted-foreground)"
          strokeWidth="1.5"
          strokeDasharray="4 3"
        />
        <polygon points="284,223 294,228 284,233" fill="var(--muted-foreground)" />

        <g transform="translate(20, 188)">
          <rect width="198" height="82" rx="8" fill="var(--card)" stroke="var(--border)" />
          <text
            x="14"
            y="24"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="9.5"
          >
            NOISE CONTROL
          </text>
          <text
            x="14"
            y="46"
            fill="var(--foreground)"
            fontFamily="var(--font-sans)"
            fontSize="12.5"
            fontWeight="600"
          >
            Thumbs-down or resolve
          </text>
          <text
            x="14"
            y="65"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-sans)"
            fontSize="10.5"
          >
            Thumbs-down or dashboard dismiss
          </text>
        </g>

        <g transform="translate(294, 188)">
          <rect width="246" height="82" rx="8" fill="var(--card)" stroke="var(--border)" />
          <text
            x="14"
            y="24"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="9.5"
          >
            NEGATIVE-FEEDBACK MEMORY
          </text>
          <text
            x="14"
            y="46"
            fill="var(--foreground)"
            fontFamily="var(--font-sans)"
            fontSize="12.5"
            fontWeight="600"
          >
            “Do not flag” rule learned
          </text>
          <text
            x="14"
            y="65"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="10"
          >
            Aging · Archived · Dry-run testable
          </text>
        </g>
      </svg>
    </div>
  );
}

/** Custom SVG illustration: zero-retention BYOK & self-hosted security boundary. */
export function ArchitectureIllustration({ className }: { readonly className?: string }) {
  return (
    <div className={cn("overflow-hidden rounded-xl border bg-card p-4 sm:p-5", className)}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="eyebrow">DATA FLOW &amp; ENCRYPTION BOUNDARY</span>
        <Badge variant="outline" className="font-mono text-[11px]">
          AES-256-GCM · Base-branch rules
        </Badge>
      </div>
      <svg
        viewBox="0 0 640 250"
        className="h-auto w-full"
        role="img"
        aria-label="Architecture diagram showing GitHub repositories connecting to self-hosted or cloud cucabot with AES-256-GCM encrypted credentials and direct calls to your chosen model provider"
      >
        <rect width="640" height="250" rx="10" fill="var(--muted)" fillOpacity="0.45" />

        {/* Connectors */}
        <path d="M 190 120 L 228 120" stroke="var(--link)" strokeWidth="1.8" />
        <polygon points="228,115 238,120 228,125" fill="var(--link)" />

        <path d="M 412 120 L 450 120" stroke="var(--link)" strokeWidth="1.8" />
        <polygon points="450,115 460,120 450,125" fill="var(--link)" />

        {/* Column 1: GitHub */}
        <g transform="translate(18, 36)">
          <rect width="172" height="168" rx="10" fill="var(--card)" stroke="var(--border)" />
          <text x="14" y="26" fill="var(--link)" fontFamily="var(--font-mono)" fontSize="9.5">
            1 · SOURCE
          </text>
          <text
            x="14"
            y="48"
            fill="var(--foreground)"
            fontFamily="var(--font-sans)"
            fontSize="13.5"
            fontWeight="600"
          >
            GitHub App
          </text>
          <text
            x="14"
            y="72"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="10"
          >
            • Opt-in repos only
          </text>
          <text
            x="14"
            y="92"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="10"
          >
            • Base-branch config
          </text>
          <text
            x="14"
            y="112"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="10"
          >
            • Signed webhooks
          </text>
          <rect x="14" y="130" width="144" height="24" rx="5" fill="var(--muted)" />
          <text
            x="86"
            y="146"
            textAnchor="middle"
            fill="var(--foreground)"
            fontFamily="var(--font-mono)"
            fontSize="9.5"
          >
            No PR prompt injection
          </text>
        </g>

        {/* Column 2: cucabot engine */}
        <g transform="translate(238, 24)">
          <rect
            width="174"
            height="192"
            rx="10"
            fill="var(--card)"
            stroke="var(--link)"
            strokeWidth="1.5"
          />
          <text x="14" y="26" fill="var(--link)" fontFamily="var(--font-mono)" fontSize="9.5">
            2 · YOUR INSTANCE OR CLOUD
          </text>
          <text
            x="14"
            y="48"
            fill="var(--foreground)"
            fontFamily="var(--font-sans)"
            fontSize="14"
            fontWeight="700"
          >
            {BRAND.displayName} engine
          </text>
          <rect x="14" y="64" width="146" height="28" rx="6" fill="var(--muted)" />
          <text x="24" y="82" fill="var(--foreground)" fontFamily="var(--font-mono)" fontSize="10">
            Tree-sitter code graph
          </text>
          <rect x="14" y="100" width="146" height="28" rx="6" fill="var(--muted)" />
          <text x="24" y="118" fill="var(--foreground)" fontFamily="var(--font-mono)" fontSize="10">
            AES-256-GCM key vault
          </text>
          <rect x="14" y="136" width="146" height="28" rx="6" fill="var(--muted)" />
          <text x="24" y="154" fill="var(--foreground)" fontFamily="var(--font-mono)" fontSize="10">
            Deterministic secrets
          </text>
        </g>

        {/* Column 3: Chosen model */}
        <g transform="translate(460, 36)">
          <rect width="162" height="168" rx="10" fill="var(--card)" stroke="var(--border)" />
          <text x="14" y="26" fill="var(--success)" fontFamily="var(--font-mono)" fontSize="9.5">
            3 · YOUR PROVIDER
          </text>
          <text
            x="14"
            y="48"
            fill="var(--foreground)"
            fontFamily="var(--font-sans)"
            fontSize="13.5"
            fontWeight="600"
          >
            BYOK / OAuth
          </text>
          <text
            x="14"
            y="72"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="10"
          >
            • Anthropic / OpenAI
          </text>
          <text
            x="14"
            y="92"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="10"
          >
            • GitHub Models
          </text>
          <text
            x="14"
            y="112"
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="10"
          >
            • Vertex AI / Ollama
          </text>
          <rect x="14" y="130" width="134" height="24" rx="5" fill="var(--brand-soft)" />
          <text
            x="81"
            y="146"
            textAnchor="middle"
            fill="var(--brand-soft-foreground)"
            fontFamily="var(--font-mono)"
            fontSize="9.5"
            fontWeight="600"
          >
            Zero LLM training
          </text>
        </g>
      </svg>
    </div>
  );
}

/** Terminal + Agent Skill illustration showing local review and coding agent handoff. */
export function CliWorkflowIllustration({ className }: { readonly className?: string }) {
  return (
    <div className={cn("min-w-0 overflow-hidden rounded-xl border bg-card", className)}>
      <div className="flex items-center justify-between border-b bg-muted/60 px-4 py-2.5">
        <div className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
          <Terminal className="size-3.5 text-link" aria-hidden />
          <span>{BRAND.cliCommand} review --agent</span>
        </div>
        <div className="flex items-center gap-1.5" aria-hidden>
          <span className="size-2.5 rounded-full bg-border" />
          <span className="size-2.5 rounded-full bg-border" />
          <span className="size-2.5 rounded-full bg-border" />
        </div>
      </div>
      <div className="space-y-4 p-4 sm:p-5">
        <pre className="overflow-x-auto rounded-lg border bg-muted/50 p-3.5 font-mono text-xs leading-6 text-foreground">
          <span className="text-muted-foreground">$ </span>
          <span>
            {BRAND.cliCommand} mcp # review, graph, ask, security{"\n"}
          </span>
          <span className="text-muted-foreground">$ </span>
          <span>
            {BRAND.cliCommand} review --branch origin/main --agent{"\n"}
          </span>
          <span className="text-muted-foreground">
            › Repo Quinntas/api · 4 changed files · PR AST + graph depth 2{"\n"}› Loaded 3 REVIEW.md
            files &amp; 14 active memories · critic pass ok{"\n"}
          </span>
          <span className="text-severity-high">● HIGH </span>
          <span>src/auth/verify.ts:68 · token expiry skips clock skew{"\n"}</span>
          <span className="text-severity-medium">● MED </span>
          <span>src/jobs/queue.ts:112 · missing SKIP LOCKED in retry{"\n"}</span>
          <span className="text-success">✓ Ready for agent patch · 1.9s</span>
        </pre>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
            <Sparkles className="size-3.5 text-link" aria-hidden />
            MCP &amp; Skill ready in
          </span>
          {["Claude Code", "Cursor", "Codex", "Windsurf", "Antigravity", "T3 Code"].map((agent) => (
            <span
              key={agent}
              className="rounded-md border bg-muted/50 px-2 py-0.5 font-mono text-[11px] text-foreground"
            >
              {agent}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Subtle decorative icon badge for compliance callouts. */
export function SecurityShieldBadge() {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border bg-card px-3 py-1 font-mono text-[11px] text-muted-foreground">
      <ShieldAlert className="size-3.5 text-link" aria-hidden />
      Self-hosted fonts · Zero ad trackers
    </span>
  );
}
