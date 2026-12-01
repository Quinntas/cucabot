# Style guide

The dashboard is built with **shadcn/ui** (Radix primitives + Tailwind CSS v4) in
[`packages/ui`](../../packages/ui). Everything below maps to CSS variables in
`packages/ui/src/styles/globals.css`, exposed to Tailwind through `@theme inline`
(`bg-background`, `text-muted-foreground`, `bg-severity-high`, …).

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
| `--muted` | `#171A16` | `#F1F3EC` `oklch(0.961 0.009 120)` | Subtle fills, table header |
| `--muted-foreground` | `#8E968C` `oklch(0.664 0.017 139)` | `#5C6459` `oklch(0.493 0.020 137)` | Secondary text (≥ 5.9:1) |
| `--border` / `--input` | `#262B25` `oklch(0.282 0.013 141)` | `#E2E6DC` `oklch(0.919 0.014 125)` | Hairlines, inputs |
| `--primary` | `#C6F432` `oklch(0.903 0.208 123)` | `#C6F432` | Primary buttons, active nav marker |
| `--primary-foreground` | `#0B0D0B` | `#0B0D0B` | Text on lime (15.2:1) |
| `--accent` | `#1E221D` | `#F1F3EC` | Hover/selected rows and menu items |
| `--ring` | `#C6F432` | `#4D6B00` (Moss) | Focus ring — Moss in light mode for 6.1:1 contrast |
| `--destructive` | `#F04438` `oklch(0.637 0.210 29)` | same | Delete, failures |
| `--brand-soft` | `#2A3A06` | `#E9F9C0` | Tinted backgrounds for brand callouts |
| `--link` | `#C6F432` | `#4D6B00` | Inline links |

> Lime on white is only 1.28:1 — **never use lime for text, icons or thin lines in light mode.**
> Lime is a fill; Moss is the light-mode line/text color.

### Semantic & severity

| Token | Hex | Meaning |
| --- | --- | --- |
| `--success` | `#2FBF71` | Succeeded runs, merged, "Ready to Merge" |
| `--warning` | `#F5A524` | Aging memory, partial failures |
| `--info` | `#3B82F6` | Neutral information, low severity |
| `--severity-critical` | `#F04438` | Critical findings |
| `--severity-high` | `#F97316` | High |
| `--severity-medium` | `#F5A524` | Medium |
| `--severity-low` | `#3B82F6` | Low |
| `--severity-info` | `#8E968C` | Info |

Severity is always shown as **dot + label** (never color alone): `● High`.

### Charts

| Token | Hex | Default series |
| --- | --- | --- |
| `--chart-1` | `#C6F432` lime | Primary metric / "succeeded" |
| `--chart-2` | `#2DD4BF` teal | Secondary metric |
| `--chart-3` | `#A78BFA` violet | Tertiary |
| `--chart-4` | `#F5A524` amber | Warnings |
| `--chart-5` | `#38BDF8` sky | Comparison |

In light mode `--chart-1` becomes `#8DB800` so bars stay visible on white.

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
| Heading | 16 / 24 | 600 | `text-base font-semibold` | Card titles |
| Body | 14 / 20 | 400 | `text-sm` | Default text, tables |
| Small | 13 / 18 | 400 | `text-[13px]` | Descriptions under titles |
| Caption | 12 / 16 | 500 | `text-xs font-medium` | Badges, helper text |
| Eyebrow | 11 / 16 | 500, +0.08em, uppercase, mono | `text-eyebrow` | Section labels: `REVIEW MEMORY` |

Numbers in KPIs and tables use `tabular-nums`.

---

## Spacing, layout & radius

- 4 px base grid (Tailwind default scale). Common steps: 4, 8, 12, 16, 24, 32.
- **App shell**: 256 px sidebar (collapses to icons at 48 px), 56 px top bar, content max width
  1280 px with 24 px padding (16 px on mobile).
- **Page header**: title + one-line description on the left, primary action on the right.
- **Cards**: 24 px padding (`p-6`), 16 px gap between cards.
- **Tables**: 40 px rows, 12 px horizontal cell padding, header in `--muted`.

| Token | Value | Use |
| --- | --- | --- |
| `--radius` | `0.5rem` (8 px) | Base |
| `rounded-sm` | 4 px | Badges, kbd |
| `rounded-md` | 6 px | Inputs, buttons |
| `rounded-lg` | 8 px | Cards, popovers |
| `rounded-xl` | 12 px | Dialogs, login card |

## Elevation

Flat by default. Separation comes from borders, not shadows.

| Level | Use | Style |
| --- | --- | --- |
| 0 | Page, cards | border only |
| 1 | Popovers, dropdowns | border + `shadow-md` (dark: `shadow-black/40`) |
| 2 | Dialogs, sheets | border + `shadow-xl` + 60% Ink overlay |

## Iconography

- **lucide-react**, 16 px in dense UI (`size-4`), 20 px in empty states, 1.5 px stroke (default 2 → set `strokeWidth={1.75}` on large icons).
- Icons sit left of labels with 8 px gap. Icon-only buttons need an `aria-label` and a tooltip.
- Domain icons: Review `ScanSearch`, Memory `Brain`, Guidelines `BookText`, Code graph `Network`,
  CI fixer `Wrench`, Models `Cpu`, Integrations `Plug`, Settings `Settings2`, Activity `Activity`.

## Motion

- 150 ms for hover/press, 200 ms for popovers, 250 ms for dialogs/sheets; `ease-out` in, `ease-in` out.
- Skeletons shimmer for loading data; never spinners on whole pages.
- Respect `prefers-reduced-motion` (tw-animate-css animations are disabled by it).

---

## Components

| Component | Rules |
| --- | --- |
| **Button** | `default` (lime) = the single primary action per view. `secondary` for other actions, `outline` in toolbars, `ghost` for icon buttons, `destructive` only inside confirmation dialogs. |
| **Badge** | Status (`succeeded` success, `failed` destructive, `skipped` outline), severity (dot + label), memory state, roles. |
| **Card** | Title (Heading) + optional description (Small, muted) + content. KPI cards: eyebrow label, Display value, delta/hint line. |
| **Table** | TanStack Table + shadcn `Table`. Sticky header, sortable columns show an arrow, row actions in a trailing `…` menu, empty state inside the table body. |
| **Forms** | TanStack Form + shadcn inputs. Label above field, helper text below in muted, errors replace helper text in destructive. Submit button disabled while pending and shows "Saving…". |
| **Dialog** | For create/edit flows with ≤ 6 fields; longer flows get their own page. |
| **Empty state** | Icon in a 40 px muted tile, one-line title, one-line explanation, one action. |
| **Toasts** | sonner, bottom-right. Success = short past tense ("Credential added"); errors include the server message. |
| **Code** | Inline `code` in mono with `--muted` fill; blocks in mono 13 px. |

## Data visualization

- One question per chart; title it with the question's answer ("Median time to first review: 2.4h").
- Bars for categories, lines/areas for time, no pies (use horizontal bars).
- Axis labels in muted 12 px mono, gridlines dashed at 40% border color, no chart borders.
- Always pair a chart with the number it summarizes (KPI above, chart below).
- Tooltips show exact values with units.

## Accessibility

- Text contrast ≥ 4.5:1 (muted text is ≥ 5.9:1 in both themes), UI components ≥ 3:1.
- Visible focus ring on every interactive element (2 px `--ring`, 2 px offset).
- Everything keyboard reachable; dialogs trap focus (Radix).
- Color is never the only signal (severity dots have labels, status badges have text).
- `prefers-color-scheme` sets the initial theme; the user's choice is remembered.

## Content

Follow the [voice & tone](../brand/identity.md#voice--tone) rules. Sentence case everywhere
("Add credential", not "Add Credential"). Dates are relative within 7 days ("3h ago"), absolute
after ("Dec 1, 2026"). Durations: `42s`, `3m`, `2.4h`, `1.5d`.
