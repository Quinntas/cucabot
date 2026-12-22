# Style guide

The dashboard is built with **shadcn/ui** (Radix primitives + Tailwind CSS v4) in
[`packages/ui`](../../../packages/ui). Everything below maps to CSS variables in
[`packages/ui/src/styles/globals.css`](../../../packages/ui/src/styles/globals.css), exposed to
Tailwind through `@theme inline` (`bg-background`, `text-muted-foreground`, `bg-severity-high`, …).
App-level building blocks live in [`apps/web/src/components`](../../../apps/web/src/components).

**Principles**

1. **Neutral canvas, one loud accent.** Interfaces are graphite-neutral; Cuca Lime marks the one
   thing you should do or look at. If two things are lime, one of them is wrong.
2. **Dense but calm.** It is a tool for engineers: compact tables, 14 px body text, generous
   whitespace *between* groups rather than inside them.
3. **Code is content.** Paths, SHAs, symbols and numbers use Geist Mono.
4. **Status is semantic, never decorative.** Red/orange/amber/blue only mean severity or state.
5. **Dark first, light equal.** Design in dark mode, verify every screen in light mode.

---

## Color

All colors are OKLCH (hex shown for reference). Neutrals carry a tiny green tint (hue ≈ 140) so
the gray scale feels related to the lime accent.

### Core tokens

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `--background` | `#0B0D0B` `oklch(0.156 0.005 145)` | `#FAFBF7` `oklch(0.986 0.005 118)` | Page |
| `--foreground` | `#ECEFE8` `oklch(0.948 0.010 126)` | `#11140F` `oklch(0.186 0.011 133)` | Primary text |
| `--card` | `#111411` `oklch(0.187 0.008 145)` | `#FFFFFF` | Cards, table containers |
| `--popover` | `#171A16` `oklch(0.213 0.009 138)` | `#FFFFFF` | Menus, popovers, dialogs |
| `--muted` | `#171A16` | `#F1F3EC` `oklch(0.961 0.009 120)` | Subtle fills, table header, code blocks |
| `--muted-foreground` | `#8E968C` `oklch(0.664 0.017 139)` | `#5C6459` `oklch(0.493 0.020 137)` | Secondary text (≥ 5.9:1) |
| `--secondary` / `--accent` | `#1E221D` `oklch(0.246 0.011 139)` | `#F1F3EC` | Secondary buttons and badges; hover/selected rows and menu items |
| `--border` / `--input` | `#262B25` `oklch(0.282 0.013 141)` | `#E2E6DC` `oklch(0.919 0.014 125)` | Hairlines, inputs |
| `--primary` | `#C6F432` `oklch(0.903 0.208 123)` | `#C6F432` | Primary buttons, progress fills, active nav marker |
| `--primary-foreground` | `#0B0D0B` | `#0B0D0B` | Text on lime (15.2:1) |
| `--ring` | `#C6F432` | `#4D6B00` (Moss) `oklch(0.486 0.124 126)` | Focus ring — Moss in light mode for 6.1:1 contrast |
| `--destructive` | `#F04438` `oklch(0.637 0.210 29)` | `oklch(0.577 0.215 27)` (deeper) | Delete, failures |
| `--brand-soft` / `--brand-soft-foreground` | `#2A3A06` / `#E9F9C0` | `#E9F9C0` / `#2A3A06` | Tinted brand callouts, *protected* memory badge, user avatar |
| `--link` | `#C6F432` | `#4D6B00` | Inline links, pin icon |
| `--sidebar*` | `oklch(0.14 0.005 145)` (darker than page) | `oklch(0.975 0.007 120)` | Sidebar surface, its accent and border |

> Lime on white is only 1.28:1 — **never use lime for text, icons or thin lines in light mode.**
> Lime is a fill; Moss is the light-mode line/text color.

### Semantic & severity

| Token | Dark hex | Meaning |
| --- | --- | --- |
| `--success` | `#2FBF71` | Succeeded runs, merged, *Code Looks Good* verdict, *Enabled* |
| `--warning` | `#F5A524` | Aging memory, nearing a limit or the spend cap |
| `--info` | `#3B82F6` | Running runs, neutral information |
| `--severity-critical` | `#F04438` | Critical findings |
| `--severity-high` | `#F97316` | High |
| `--severity-medium` | `#F5A524` | Medium |
| `--severity-low` | `#3B82F6` | Low |
| `--severity-info` | `#8E968C` | Info |

Light mode uses deeper variants of every semantic, severity and chart color (OKLCH lightness
≈ 0.58–0.72) so they keep contrast on Paper; `globals.css` holds the exact values.

Severity is always shown as **dot + label** (never color alone): `● High` (`SeverityLabel`).
Status tints are the color at 15% behind text in the full color: `bg-success/15 text-success`.

### Charts

| Token | Dark hex | Default series |
| --- | --- | --- |
| `--chart-1` | `#C6F432` lime | Primary metric / "succeeded" |
| `--chart-2` | `#2DD4BF` teal | Secondary metric |
| `--chart-3` | `#A78BFA` violet | Tertiary |
| `--chart-4` | `#F5A524` amber | Warnings |
| `--chart-5` | `#38BDF8` sky | Comparison |

In light mode `--chart-1` becomes `#8DB800` so bars stay visible on white; the others deepen too.

---

## Typography

| Family | Package | Use |
| --- | --- | --- |
| **Geist** (variable) | `@fontsource-variable/geist` | All UI text |
| **Geist Mono** (variable) | `@fontsource-variable/geist-mono` | Code, paths, SHAs, numbers in tables, eyebrow labels |

Fonts are self-hosted (no third-party font requests).

| Style | Size / line height | Weight | Tailwind | Use |
| --- | --- | --- | --- | --- |
| Display | 30 / 36 | 600, −0.02em | `text-3xl font-semibold tracking-tight` | Login headline, KPI values |
| Title | 20 / 28 | 600, −0.01em | `text-xl font-semibold tracking-tight` | Page titles |
| Heading | 16 / 24 | 600 | `text-base font-semibold` | Card titles (`CardTitle className="text-base"`) |
| Body | 14 / 20 | 400 | `text-sm` | Default text, tables |
| Small | 13 / 18 | 400 | `text-[13px]` | Descriptions under page titles |
| Caption | 12 / 16 | 500 | `text-xs font-medium` | Badges, helper text, snippet labels |
| Eyebrow | 11 / 16 | 500, +0.08em, uppercase, mono | `eyebrow` | Section labels: `REVIEW MEMORY`, sidebar groups, KPI labels |

Numbers in KPIs and tables use `tabular-nums`. The marketing pages go larger (`text-4xl`/`text-5xl`
hero, `text-3xl` section headings) but keep the same weights and eyebrows.

---

## Spacing, layout & radius

- 4 px base grid (Tailwind default scale). Common steps: 4, 8, 12, 16, 24, 32.
- **App shell**: fixed 256 px sidebar (no top bar), content column capped at 1280 px
  (`max-w-7xl`) with 16 px padding on mobile and 24 px from `md`. Sections stack with a 24 px gap.
- **Page header**: title + one-line description on the left, actions on the right (wraps below on
  narrow screens). The description restates the current repository scope.
- **Grids**: KPI rows `sm:grid-cols-2 xl:grid-cols-3` (Overview) or `lg:grid-cols-4` (detail
  pages); chart pairs `lg:grid-cols-2`; chart + side card `lg:grid-cols-[2fr_1fr]`; canvas + panel
  `xl:grid-cols-[minmax(0,1fr)_360px]`. 16 px gaps.
- **Cards**: 24 px padding (`p-6`), KPI cards 20 px (`p-5`), finding cards 16 px.
- **Tables**: 40 px header row in `bg-muted/60`, 16 px horizontal cell padding, 12 px vertical.

| Token | Value | Use |
| --- | --- | --- |
| `--radius` | `0.5rem` (8 px) | Base |
| `rounded-sm` | 4 px | Badges, kbd |
| `rounded-md` | 6 px | Inputs, buttons, inline callouts |
| `rounded-lg` | 8 px | Cards, popovers, code blocks, table containers |
| `rounded-xl` | 12 px | Dialogs, login card |

## Elevation

Flat by default. Separation comes from borders, not shadows.

| Level | Use | Style |
| --- | --- | --- |
| 0 | Page, cards | border only |
| 1 | Popovers, dropdowns | border + `shadow-md` (dark: `shadow-black/40`) |
| 2 | Dialogs, sheets | border + `shadow-xl` + 60% Ink overlay |

## Iconography

- **lucide-react**, 16 px in dense UI (`size-4`), 12–14 px inside `xs`/`sm` buttons and badges,
  20 px in empty states and connect cards.
- Icons sit left of labels with 8 px gap. Icon-only buttons need an `aria-label` and a tooltip.
- Provider and integration logos come from `provider-icons.tsx` and `integration-icons.tsx`
  (brand marks, not lucide).

| Concept | Icon | Concept | Icon |
| --- | --- | --- | --- |
| Overview | `LayoutDashboard` | Integrations | `Plug` |
| Activity | `Activity` | Members | `Users` |
| Code graph | `Network` | Operations | `Gauge` |
| Repositories | `FolderGit2` | CLI tokens | `Terminal` |
| Settings | `Settings2` | Billing | `CreditCard` |
| Models | `Cpu` | Docs | `BookOpen` |
| Guidelines | `BookText` | Review / findings | `ScanSearch` |
| Memory | `Brain` | Dry run / playground | `FlaskConical` |
| Rerun, sync, re-index | `RefreshCw` | Spend | `Wallet` / `Coins` |
| Plan-locked | `Lock` | Super-admin | `Shield` |

## Motion

- 150 ms for hover/press, 200 ms for popovers, 250 ms for dialogs/sheets; `ease-out` in, `ease-in` out.
- Skeletons for loading data; never spinners on whole pages. Small `Spinner`s are fine inside a
  pending button or a *running* status badge.
- Respect `prefers-reduced-motion` (tw-animate-css animations and `motion-reduce:animate-none`).

---

## Components

### Primitives (`packages/ui`)

| Component | Rules |
| --- | --- |
| **Button** | `default` (lime) = the single primary action per view. `outline` for secondary header actions and row actions, `secondary` sparingly, `ghost` for icon buttons and low-emphasis row actions (*Details*, *Dismiss*), `destructive` only inside confirmation dialogs. Sizes: `sm` in headers, `xs` inside tables and cards. |
| **Badge** | Status, severity, memory state, roles, counts and metadata (SHAs, branches in mono). Tinted (`bg-x/15 text-x`) for state, `outline` for neutral facts, `secondary` for sources. |
| **Card** | Title (Heading) + optional description (Small, muted) + content. |
| **Table** | Use `DataTable` (below), not raw `Table`, unless the data is paginated by the server (audit log). |
| **Tabs** | Sub-views of one page. Counts go in the trigger: `Active · 12`, `Findings (4)`. |
| **ToggleGroup** | Segmented choices with few options: period (`7d 14d 30d 90d`, mono), billing interval. |
| **Select** | Filters in toolbars (agent, severity, status, edge type) and enum fields with a short, fixed list. Opens as a dropdown **below** the trigger (Radix `position="popper"`), left-aligned and at least as wide as the trigger, flipping above only when there is no room; the selected option keeps a check. Don't use `position="item-aligned"` (the list centred on the selected option, macOS style): it covers the trigger and the fields above it. Long or searchable lists (models, repositories) use a combobox (`Popover` + search input) instead. |
| **Dialog** | Create/edit flows with ≤ 6 fields; longer flows get their own page or tabs. |
| **AlertDialog** | Every destructive action. Name the object: "Remove *OpenAI prod*?" |
| **Popover** | One-field quick actions (dry run: PR number). |
| **DropdownMenu** | Row action menus (`…`), split actions and option menus. Items may carry a muted second line explaining the option (Rerun review ▾ *Incremental* / *Full review*). Option menus group `DropdownMenuRadioGroup`s under a `DropdownMenuLabel`, separated by `DropdownMenuSeparator`, and mark the provider default with an `outline` **Default** badge (see `ModelVariantPicker`). |
| **Alert** | Page-level banners and inline errors. `destructive` for failures and hard limits. |
| **Progress** | Setup checklist, spend against cap. Lime fill. |
| **Toasts** | sonner, bottom-right. Success = short past tense ("Credential added"); queued work adds where it will appear; errors include the server message; `toast.info` for no-ops ("already queued"). |

A select opens below its trigger, aligned to its left edge:

![Select opening below its trigger](screenshots/select-dropdown.png)

### App components (`apps/web/src/components`)

| Component | Rules |
| --- | --- |
| **`Page` / `PageHeader`** | Every screen. Title, scope-aware description, actions slot. |
| **`DataTable`** | TanStack Table: search box (left), toolbar slot (right), sortable headers (ghost button + arrow on the active sort), 10 rows per page with `TablePagination`, empty state inside the body, trailing actions column right-aligned. |
| **`KpiCard`** | Eyebrow label + icon, Display value, optional muted hint line. |
| **`EmptyState`** | Dashed border, icon tile, one-line title, one-line explanation, at most one action. |
| **`PageSkeleton` / `RouteError`** | Route pending and error components; error shows the message and **Retry**. |
| **`AdminButton`** | Any admin-only action. Members see it at 50% opacity, still focusable, with an "Admins only" tooltip. |
| **`StatusBadge` / `SeverityLabel` / `MemoryStateBadge`** | The only way to render run status, severity and memory state. |
| **`PlanTierBadge` / `FeatureLockBadge` / `LimitMeter`** | Plan tier in the sidebar, lock + required tier next to gated actions, usage vs. limit meters (turn destructive when over). |
| **`RepoScopePicker`** | Sidebar scope; searchable, enabled repositories first, "All repositories" default. |
| **`ModelComboboxField`** | Model picker: searchable curated list per provider (label, ID in mono, one-line note) plus *Use custom* for any typed ID. |
| **`ModelVariantPicker`** | Model options, modelled on T3 Code's traits picker: a `ghost` `xs` trigger at the end of the model field's label row with a `Gauge` icon and the current variant (`High · Fast`), opening a `DropdownMenu` with **Effort** (levels with a one-line description, the provider default badged), then **Thinking** and **Fast mode** On/Off sections. Only the controls the model supports appear; models with none show no trigger. `ModelVariantSummary` repeats the label read-only under the model in tables. |
| **`CopyScopeDialog`** | Copy a memory or guideline (or all) to another repository or org-wide. |
| **`CopySnippet`** | Commands and config: caption label, mono block on `bg-muted/60`, copy button. |
| **`SetupChecklist`** | Overview card until every first-run step is done; dismissible per installation. |
| **`RerunReviewButton` / `DryRunButton`** | Queue reviews from Activity, review detail and Repositories. |
| **Banners** | `BillingStatusBanners`, `SpendBanner`: full-width alerts above the page with one or two actions. |
| **Forms** | `useAppForm` (TanStack Form + shadcn fields): label above field, helper text below in muted, errors replace helper text in destructive. `SwitchField` puts the description under the label. A field's `labelAction` sits at the end of the label row for a secondary control that belongs to the field (the model variant picker). `SubmitButton` is disabled while pending and shows a pending label ("Saving…"). |

### Patterns

- **Finding card**: header row of badges (severity, category in mono, *Blocker*, status, placement)
  with confidence and *GitHub thread* on the right; title; `path:line` in mono; explanation;
  *Why it matters* callout; *Code excerpt* and *Suggested fix* blocks with eyebrow labels; action
  row (*Copy AI prompt*, *Mark fixed*, *Dismiss* / *Reopen*, *Teach memory*).
- **Connect card** (Models, Integrations): logo, title, one-line description, status badge,
  connect/disconnect action; clicking opens the setup dialog.
- **Scope inheritance**: when a repository is selected, inherited values say *Inherited from org*
  and overridden ones *Custom override*, with a **Reset to org defaults** action.
- **Model options**: the model is picked first (combobox); its options (effort, thinking, fast mode)
  sit in a compact menu on the label row, so a model with no options adds nothing to the form.
  Defaults are never written: picking the default level clears it, and the request leaves it to the
  provider.

  ![Model options menu](screenshots/model-variant-menu.png)

- **Code**: inline `code` in mono with `--muted` fill; blocks in mono 12–13 px on `bg-muted/40–60`
  with a border, `rounded-lg`.

## Data visualization

- One question per chart; title it with the question's answer ("Median time to first review: 2.4h").
- Bars for categories, bars or areas for time, no pies (use horizontal bars).
- Axis labels in muted 12 px mono, gridlines dashed at 40% border color, no chart borders.
- Always pair a chart with the number it summarizes (KPI above, chart below).
- Tooltips show exact values with units.
- Graphs (code graph): color encodes the top-level directory cluster and is always repeated in a
  legend with the cluster name and count; outgoing edges lime, incoming sky; test edges dashed.

## Accessibility

- Text contrast ≥ 4.5:1 (muted text is ≥ 5.9:1 in both themes), UI components ≥ 3:1.
- Visible focus ring on every interactive element (2 px `--ring`, 2 px offset).
- Everything keyboard reachable; dialogs trap focus (Radix).
- Color is never the only signal (severity dots have labels, status badges have text).
- Disabled-for-permission controls use `aria-disabled` (not `disabled`) so the tooltip explaining
  why still opens on focus.
- `prefers-color-scheme` sets the initial theme; the user's choice (light, dark, system) is remembered.

## Content

Follow the [voice & tone](../identity.md#voice--tone) rules. Sentence case everywhere
("Add credential", not "Add Credential"). The exceptions are the review verdicts, which are product
labels shared with GitHub comments and the CLI: **Code Looks Good**, **Partly Reviewed** (nothing
blocks the merge, but the review limits left files out) and **Needs Changes**. Dates
are relative within 7 days ("3h ago"), absolute after ("Dec 1, 2026"). Durations: `42s`, `3m`,
`2.4h`, `1.5d`. Browser titles: `Page · cucabot`.

## Known drift

The code does not yet follow this guide everywhere. Fix these when you touch the file; don't copy
them into new screens.

| Where | Drift | Should be |
| --- | --- | --- |
| Sidebar nav (`app-sidebar.tsx`) | "Code Graph", "CLI Tokens", "Billing & Plan" | Sentence case: "Code graph", "CLI tokens", "Billing & plan" (page titles already say "CLI tokens") |
| Settings tabs | "Exclusions & Limits", "Agents & Summaries", "Code Graph" | Sentence case |
| Review detail | "Files & Guidelines" tab, "CLI Review" badge | "Files & guidelines", "CLI review" |
| Code graph canvas (`code-graph-canvas.tsx`, `code-graph-layout.ts`) | Hard-coded hex colors, including lime arrows and legend swatches that also render in light mode | Chart tokens (`--chart-*`), Moss for lines in light mode |
| App shell | Sidebar is not collapsible and there is no mobile navigation | Collapse to icons on desktop, sheet on mobile |
