# Dashboard information architecture

The dashboard (`apps/web`, TanStack Start) talks to the backend REST API (`packages/http`) through a
same-origin proxy (`/api/*`), so Better Auth cookies stay first-party.

## Navigation

```
/login                                   Sign in with GitHub · Sign in with Google
/                                        → first installation, or onboarding when there is none
/$installationId                         (app shell: sidebar + top bar)
  ├─ /                 Overview          KPIs + charts for the selected period
  ├─ /activity         Activity          Agent runs table (reviews, CI fixes, summaries…)
  ├─ /repositories     Repositories      Repos, code-graph index status, re-index
  ├─ /memory           Memory            Learned patterns and org norms
  ├─ /guidelines       Guidelines        Shared rules repo + rule modes
  ├─ /models           Models            Model credentials (BYOK + account sign-in)
  ├─ /integrations     Integrations      Jira, Slack
  └─ /settings         Settings          Org review defaults
```

**Sidebar** (top → bottom): installation switcher (org avatar + name + role) · *Insights*: Overview,
Activity · *Configure*: Repositories, Memory, Guidelines, Models · *Connect*: Integrations ·
Settings · footer: user menu (theme, sign out).

**Top bar**: sidebar toggle, breadcrumb (`acme / Overview`), page-level filters (date range on
analytics pages), docs link.

## Screens

| Screen | Content | API |
| --- | --- | --- |
| Login | Wordmark, value line, GitHub button (primary), Google button (secondary), self-hosting note | `POST /api/auth/sign-in/social` |
| Onboarding (no installations) | Steps: 1) install the GitHub App, 2) **Sync installations**, 3) add a model | `POST /api/installations/sync` |
| Overview | KPI row (PRs opened · merged · median time to first review · median time to merge · findings · acted-on rate); charts: findings by severity, findings by category, agent runs by kind (succeeded/failed); top contributors | `GET /api/installations/:id/insights?days=` |
| Activity | Filter by kind; table: when, kind, status, repository/PR, summary, model, duration | `GET …/runs?kind=&limit=` |
| Repositories | Table: name, visibility, default branch, indexed sha + time; action: re-index | `GET …/repositories`, `POST …/repositories/:repoId/reindex` |
| Memory | Tabs: Active · Norms · Archived; table: pattern + rationale, category, confidence bar, observations, last seen, state; actions: edit, pin, disable, archive/restore | `GET …/memories`, `PATCH …/memories/:mid` |
| Guidelines | Card: shared rules source (repo, branch, root) + **Re-map**; table of mapped rules with mode select (pick/owner/excluded); explainer of `REVIEW.md` scoping | `GET\|PUT …/settings`, `GET\|PATCH\|DELETE …/shared-rules`, `POST …/shared-rules/remap` |
| Models | Linked accounts (GitHub, Google: connect buttons); credentials table (label, provider, kind, models, default); add API key / add account dialogs; set default, remove | `GET /api/me`, `GET\|POST …/credentials*` |
| Integrations | Jira card (base URL, email, API token); Slack card (incoming webhook URL) | `PUT …/settings`, `PUT\|DELETE …/secrets/:name` |
| Settings | Review defaults form (auto review, on push, drafts, after CI, approve, request changes, suggestions, sensitivity, skip files, excluded labels/users, summaries, agents) | `GET\|PUT …/settings` |

## States every data view handles

| State | Treatment |
| --- | --- |
| Loading | Skeletons in the shape of the content |
| Empty | Empty state component with the next action |
| Error | Inline alert with the server message and **Retry** |
| Forbidden (member, admin-only action) | Action disabled with tooltip "Admins only" |
| Unauthenticated | Redirect to `/login?redirect=…` |
