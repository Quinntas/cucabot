# Product references

Studied in December 2026 to ground the dashboard design. Sources are the public product sites and
documentation listed per product (app UIs behind login were not available, so some notes describe
documented behaviour rather than screenshots).

## CodeRabbit — docs.coderabbit.ai, coderabbit.ai

- Multi-product shell (Review, Triage, Explain, Verify, Secure, Agents, CLI/IDE, API/MCP, Admin).
- Admin area: **Dashboard** (review activity, quality metrics, export), **Reports** (scheduled and
  on-demand), billing/usage, **Connections** (MCP, Jira/Linear, CI), org admin (roles, audit log), SSO.
- Review **tone profiles** (Quiet / Chill / Assertive) instead of raw knobs.
- Marketing hero is a PR thread: bot comment + diff + agent reply "Fixed in `9f2c4a1`".
- Orange brand accent.

## Greptile — greptile.com, greptile.com/docs

- Config in repo (`greptile.json`, `.greptile/rules`) with dashboard values as **org-wide defaults**;
  rules scoped by repo, directory or file type; reads existing `AGENTS.md`/`.cursor` rules.
- Learning from 👍/👎, replies and merged code.
- Terse, technical visual language: bracketed mono labels (`[ AGENT ]`), terminal-style cards.
- 5-minute quickstart, persona entry points ("developer", "team setup", "self-hosting").

## Graphite — graphite.com (formerly graphite.dev)

- Product areas: Insights, Protections, Merge Queue, Reviewer Assignment, Automations, PR inbox.
- **PR inbox with custom filters** across many repos.
- Confident minimal copy, large plain headings, light and dark logo variants.

## Optibot (Optimal AI) — getoptimal.ai, getoptimal.ai/docs

- Left sidebar with a **Velocity** group (PR cycle time) and **Contributors**; repo detail with tabs
  including **Review Memory**.
- **Cycle time split into stages**: time to open, in review, time to merge, merged to staging.
- Tables with reworks, check failure rate, PR size, comment count, plus quick-highlight buttons
  ("Longest review time", "Most discussions").
- **Global filter bar** on every analytics page: date presets (7/14/30/90 days + custom),
  team/individual, repositories, Average/Median toggle.
- **AI Insight** side panel (TL;DR, trends, patterns, actions) tied to the active filters.
- **Review memory as a managed list**: pattern, observations, confidence, last seen; states Active,
  Aging, Low confidence, Archived, Protected; actions edit (protects), pin, disable, archive; org
  **Norms**; contradiction detection.
- Symptom → fix troubleshooting tables in every insights doc.

## Linear — linear.app (style reference)

- Restrained, product-as-hero visuals, dense lists grouped by status, right-hand properties panel,
  agents shown as collaborators/assignees.
- Keyboard-first, quiet chrome, typography doing most of the work.

## Geist — vercel.com/geist (design-system reference)

- 10 color scales with **fixed step roles** (100 bg, 200 hover, 300 active, 400–600 borders,
  700–800 high-contrast fills, 900 secondary text, 1000 primary text); gray as the default.
- Geist Sans / Mono with named text styles (`label-14`, `copy-14`, `label-13-mono`).

---

## What cucabot borrows

| Pattern | From | Where in cucabot |
| --- | --- | --- |
| Neutral canvas + single accent, step-based tokens | Geist, Linear | [Style guide](style-guide.md) color system |
| Mono eyebrow labels, technical tone | Greptile, Geist | `text-eyebrow` style, KPI cards |
| Global date-range filter shared by analytics | Optibot | Overview + Activity (search param `days`) |
| Cycle time broken into stages + medians | Optibot | Overview KPIs (first review, merge) |
| Memory list with confidence, observations, lifecycle, pin/edit/disable/archive, norms | Optibot | **Memory** page |
| Repo config file + dashboard org defaults | Greptile | **Settings → Review defaults** writes org `defaults`; `.cucabot.json` overrides |
| Scoped rules from a shared repo | Greptile | **Guidelines** page (shared rules modes) |
| Connections / integrations hub | CodeRabbit | **Integrations** page (Jira, Slack) |
| Usage & model management | CodeRabbit, Greptile | **Models** page (BYOK + account credentials) |
| Activity feed of agent work | Linear, CodeRabbit | **Activity** page (agent runs) |
| Short onboarding with clear first step | Greptile, Graphite | Empty state: install the GitHub App → Sync |

## What we deliberately skip (for now)

- AI insight side panel and tone presets (good ideas; tracked for later).
- Kanban PR triage and merge queue (out of scope for a reviewer).
- Seat-based billing screens (self-hosted product).
