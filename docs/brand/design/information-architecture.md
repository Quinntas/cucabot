# Dashboard information architecture

The dashboard (`apps/web`, TanStack Start) talks to the backend REST API (`packages/http`) through a
same-origin proxy (`/api/*`), so Better Auth cookies stay first-party. Typed calls live in
`packages/client/src/api.ts`; query keys and polling intervals in `packages/client/src/queries.ts`.

Everything under `/_app` renders on the client (`ssr: false`) and is `noindex`. Public pages
(landing, legal, login) render on the server.

## Routes

```
Public (PublicShell: top nav + footer + cookie banner)
/                                        Landing page (hero, features, how it works, CLI, security, pricing, FAQ)
/privacy · /terms · /cookies             Legal pages
/login                                   Sign in with GitHub (primary) · Google (secondary)
/cli/auth?port=&state=&host=             Authorize a CLI login (loopback callback)

Authenticated (/_app)
/app                                     → first installation, or onboarding when there is none
/admin/plans                             Plan overrides (super-admins only)
/$installationId                         App shell: sidebar + banners + page
  ├─ /                      Overview          KPIs, charts, calibration, setup checklist
  ├─ /activity              Activity          Agent runs table (live)
  ├─ /reviews/$reviewId     Review detail     One review: verdict, findings, secrets, context
  ├─ /code-graph            Code Graph        Interactive dependency graph of one repository
  ├─ /repositories          Repositories      Opt-in per repo, index status, dry run
  ├─ /settings              Settings          Review defaults / per-repo overrides
  ├─ /models                Models            Credentials, connected accounts, model options
  ├─ /guidelines            Guidelines        Custom guidelines, shared rules repo, playground
  ├─ /memory                Memory            Learned patterns and org norms
  ├─ /integrations          Integrations      Jira, ClickUp, Notion, Slack
  ├─ /members               Members           Members, roles, invitations
  ├─ /operations            Operations        LLM spend cap, webhook deliveries, audit log
  ├─ /cli                   CLI tokens        Personal CLI sessions and CI tokens
  ├─ /billing               Billing & Plan    Plan, usage meters, checkout (or self-hosted notice)
  └─ /docs                  Docs              In-app setup docs (config, CLI, MCP, CI)

Server-only: /api/* (proxy to the REST API) · /webhooks/* (GitHub webhooks)
```

## App shell

There is **no top bar**. The shell is a fixed 256 px sidebar (`collapsible="none"`) and a content
column (`SidebarInset`) that stacks, in order: billing banners, the spend banner, then the page.

**Sidebar** (top → bottom):

1. **Installation switcher**: mark + account name + `Organization|Personal · role`. Menu lists
   installations, then **Sync from GitHub** and **Install on another account** (opens GitHub).
2. **Scope**: the repository scope picker (see below).
3. **Insights**: Overview, Activity, Code Graph.
4. **Configure**: Repositories, Settings, Models, Guidelines, Memory.
5. **Organization**: Integrations, Members, Operations, CLI Tokens, Billing & Plan (with plan tier
   badge), Docs.
6. **Footer**: user menu (avatar, name, email) → theme submenu, *Plan overrides (Admin)* for
   super-admins, **Sign out**.

**Page**: `Page` (max width 1280 px, 16 px padding on mobile, 24 px from `md`) containing a
`PageHeader`: title + one-line description on the left, actions on the right. The description
always restates the current scope ("…across all repositories" / "…for acme/api").

### Global repository scope (`?repo=`)

Every page inside an installation accepts `?repo=<id>`; omitted means **All repositories**. The
sidebar picker (search, enabled repositories first) writes it, and nav links marked *scoped* carry
it along. What scope means per page:

| Page | All repositories | One repository |
| --- | --- | --- |
| Overview, Activity | Aggregate across the installation | Filtered to the repo |
| Code Graph | Picks a repo (page has its own repo select) | That repo's graph |
| Settings | Org defaults (**Save defaults**) | Per-repo overrides (**Save overrides**, *Inherited from org* / *Custom override* badge, **Reset to org defaults**) |
| Models | Org credentials | Repo credentials override org ones; org ones show *Inherited from org* |
| Guidelines | Org guidelines + shared rules repo card | Repo guidelines (including org-wide ones) |
| Memory | Org norms | Memories for that repo |
| Integrations | Org credentials | Per-repo overrides; unset values inherit |

Repositories, Members, Operations, CLI tokens, Billing and Docs ignore the scope.

### Banners (top of every installation page)

| Banner | When | Action |
| --- | --- | --- |
| Payment past due (destructive) | Polar payment failed | Update payment method / View billing |
| Repository limit exceeded (destructive) | Enabled repos > plan limit | Manage repositories / Upgrade plan |
| Spend cap (warning → destructive) | This month's LLM spend nears or passes the cap | Manage spend → Operations |

## Screens

| Screen | Content | API (`…` = `/api/installations/:id`) |
| --- | --- | --- |
| Landing | Hero, ecosystem strip, features, in-thread PR commands, 5-minute quickstart, CLI, security, pricing, FAQ, final CTA | — |
| Login | Value proposition with sample finding on the left; card with **Continue with GitHub** (primary), **Continue with Google**, legal links | `POST /api/auth/sign-in/social` |
| CLI authorize | Card explaining what the CLI can do, **Authorize CLI**; redirects to the loopback port | `POST /api/cli/tokens` |
| Onboarding (`/app`, no installations) | "Let's get cucabot reviewing", 3 steps: install the GitHub App, **Sync installations**, add a model | `POST /api/installations/sync` |
| Overview | Period toggle (7/14/30/90 d, longer periods locked by plan); **setup checklist** until done; KPI row (pull requests, merged, time to first review, time to merge, findings, acted on, estimated LLM spend); findings by severity + by category; findings & signal trend + **Calibration** card (mute a noisy category, raise/lower sensitivity); agent runs + top contributors | `GET …/insights?days=&repoId=`, `PUT …/settings` |
| Activity | Agent filter select + search; table: when, agent, status, target, summary, model, duration, row actions (**Rerun review** ▾ incremental/full, **Details**). Polls every 5 s while something runs, else 30 s | `GET …/runs?kind=&repoId=`, `POST …/reviews/:rid/rerun` |
| Review detail | **Back to Activity**, **Rerun review**, **Open PR on GitHub**; header with verdict badge (*Code Looks Good* / *Partly Reviewed* / *Needs Changes*), source badge (PR / dry run / CLI), head SHA, `head → base`; KPIs (findings, files reviewed, duration + model + cost, avg confidence); severity breakdown + categories & resolution; tabs **Findings** (search, severity and status filters, finding cards) · **Secrets** · **Files & Guidelines** (reviewed / not reviewed files, guidelines applied, memories injected, resolved since last review, code graph & token telemetry) | `GET …/reviews/:rid`, `PATCH …/reviews/:rid/findings/:fp`, `POST …/memories` |
| Code Graph | Repo select + **Re-index**; KPIs (indexed files, symbols, dependencies, languages); search + edge-type filter; force-directed canvas (drag nodes, scroll to zoom, drag to pan, zoom buttons, cluster legend) beside a 360 px panel: top connected files, or the **node inspector** (symbols / connections tabs) | `GET …/repositories/:rid/graph?q=`, `POST …/repositories/:rid/reindex` |
| Repositories | Header: plan usage badge (`3 / 5 enabled`), **Manage on GitHub**, **Sync from GitHub**; tabs All · Enabled · Disabled; table: enable switch, repository (visibility icon), default branch, code graph SHA + time, actions (**Graph**, **Configure**, **Re-index**, **Dry run** popover asking for a PR number) | `GET …/repositories`, `PATCH …/repositories/:rid`, `POST …/repositories/:rid/reindex`, `POST …/repositories/:rid/dry-run` |
| Settings | One form, saved from the header. Tabs: **Reviews** (triggers, review behavior), **Exclusions & Limits** (skip globs, labels, authors, muted categories, review limits), **Agents & Summaries** (summaries, review fixer, CI fixer, dependency bundle, secret scanning), **Code Graph** | `GET\|PUT …/settings?repoId=` |
| Models | Header: **Add API key** (no **Use account** button); connect cards (GitHub Models, Google Vertex AI, ChatGPT plan, OpenRouter) with connected/disconnect state; credentials table (credential, review model and fast model each with their variant, e.g. `High · Fast`, added, row menu: edit, set default, remove); add/edit dialogs pick each model with a searchable combobox and its options (effort, thinking, fast mode) with the variant picker on the field's label row. Per-repository models come from repository credentials (or `models.review` / `models.fast` in `.cucabot.json`); there is no separate overrides card | `GET /api/me`, `GET\|POST …/credentials*`, `POST …/credentials/connect/{start,complete}`, `POST …/credentials/disconnect`, `DELETE /api/me/accounts/:provider` |
| Guidelines | Header: **In-repo guidelines** (→ Docs), **Copy all to repo…**, **Test guideline** (playground: guideline + sample diff → dry-run review), **Add guideline**; guidelines table (on, guideline, updated, actions); org scope only: **Shared rules repository** card + mapped rules table with mode select | `…/guidelines*`, `POST …/guidelines/test`, `GET\|PATCH\|DELETE …/shared-rules`, `POST …/shared-rules/remap` |
| Memory | Header: **Copy all to repo…**, **Add memory**; tabs Active · Archived; table: pattern + rationale (pin icon), repository (org scope), category, confidence bar, seen, last seen, state, row menu (edit, copy, pin, disable, archive/restore) | `GET\|POST …/memories`, `PATCH …/memories/:mid`, `POST …/memories/:mid/copy`, `POST …/memories/copy-all` |
| Integrations | Grid of cards (Jira, ClickUp, Notion, Slack) with status badge (*Enabled*, *Configured*, *Inherited*, *Not connected*) and plan lock; clicking opens a dialog with that integration's form | `PUT …/settings`, `PUT\|DELETE …/secrets/:name` |
| Members | Header: seat usage badge, **Sync from GitHub**, **Add member** (email + role); members table (member, role select, joined, remove); pending invitations card | `GET\|POST …/members`, `PATCH\|DELETE …/members/:uid`, `DELETE …/invites/:iid` |
| Operations | Tabs **Spend** (this month's spend + progress against the cap; cap form: cap, warn at, when over: pause or use the fast model) · **Webhooks** (admins; recent deliveries, *Failed only* switch, **Redeliver**) · **Audit log** (admins; when, who, action, target, changed; **Load older**) | `GET …/spend`, `PUT …/settings`, `GET …/webhook-deliveries`, `POST …/webhook-deliveries/:did/redeliver`, `GET …/audit-log?before=` |
| CLI tokens | Header: **CLI & MCP docs**, **New CI token** (plan-locked); table: token, last used, expires, revoke. Creating shows the token once with env var snippet | `GET\|POST /api/cli/tokens`, `DELETE /api/cli/tokens/:tid` |
| Billing & Plan | Enforced: current plan card (**Manage billing**), limit meters (reviews, agent runs, enabled repos, members, guidelines), plan cards with monthly/yearly toggle → Polar checkout. Self-hosted: notice + usage meters only | `GET …/billing`, `POST …/billing/{checkout,portal,reconcile}` |
| Docs | Sticky "On this page" nav + sections: getting started, repository config (`.cucabot.json`), guidelines, CLI, agent docs, MCP server, agent skill, CI. Commands in `CopySnippet` blocks | — |
| Plan overrides (admin) | Search; table: installation, Polar base, effective plan, usage, override; dialog to set or clear an override | `GET /api/admin/installations`, `PUT\|DELETE /api/admin/installations/:id/plan` |

## States every data view handles

| State | Treatment |
| --- | --- |
| Loading | `PageSkeleton` (title bar, 4 KPI tiles, one large block) as the route pending component; never a page spinner |
| Empty | `EmptyState` (dashed border, icon tile, title, one-line explanation, optional action), also rendered inside empty tables |
| Filtered empty | Same component, "No matches for …" with a hint to change the filter |
| Error | `RouteError`: destructive alert with the server message and **Retry** |
| Forbidden (member, admin-only action) | `AdminButton`: stays focusable, `aria-disabled`, tooltip "Admins only". Admin-only tabs show an "Admins only" empty state |
| Plan-locked | `FeatureLockBadge` (lock + required tier) next to the action, action disabled; locked period toggles show a lock and a tooltip |
| Running / live | `StatusBadge` with spinner; the view polls (Activity: 5 s while running) |
| Unauthenticated | Redirect to `/login?redirect=…` |
| Unknown installation or route | `NotFound` page |

## Interaction patterns

- **Mutations** toast on success (past tense: "Guideline created") and on error (server message).
  Queued work says where it will appear ("It shows up in Activity once a worker picks it up").
- **Destructive actions** use an `AlertDialog` naming the object ("Remove *OpenAI prod*?").
- **Create/edit** flows use a `Dialog` with a TanStack Form; short single-field actions (dry run)
  use a `Popover`.
- **Copy between scopes**: memories and guidelines have *Copy* (one) and *Copy all to repo…*
  (`CopyScopeDialog`), targeting a repository or All repositories.
- **Tables** (`DataTable`): client-side search, sort and pagination (10 rows), optional toolbar
  slot for filters, trailing row actions.
- **Selects** open as a dropdown below the trigger; searchable lists (models, repositories) use a
  combobox. **Option menus** (model variants) are a `DropdownMenu` of labelled radio groups.
- **Filters live in the URL** (`?days=`, `?kind=`, `?tab=`, `?repo=`) so views are shareable.
