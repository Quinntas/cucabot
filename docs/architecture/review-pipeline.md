# Review pipeline

What happens between a pull request event and a posted review. The code is in `packages/review/src/Reviewer.ts`, and the stages it calls are in `packages/review/src/reviewer/`.

## 1. Routing (`packages/automations`)

`POST /webhooks/github` verifies the signature, then `route.ts` turns the event into actions. For `opened`, `reopened`, and `ready_for_review` it enqueues `ReviewPullRequest` (deduplicated per head commit) and a summary. For `synchronize` it does the same after `PUSH_REVIEW_DELAY`. Comment commands (`@cucabot review`) enqueue manual reviews.

The `ReviewPullRequest` handler (`handlers/review.ts`):

1. loads the repository context and skips disabled repositories,
2. resolves the repo config: dashboard defaults, then `.cucabot.json` on the base branch, clamped to the plan,
3. checks the plan quota and the spend cap (over the cap, reviews use the fast model or pause),
4. calls `Reviewer.review`, and records the run.

## 2. Scope (`reviewer/passes.ts`)

`scopeFor` decides what to review:

- **Incremental**: when the PR was reviewed before and the new head descends from the reviewed commit, only the commits since then are reviewed.
- **Full**: the whole PR diff, used for first reviews, force pushes, and `@cucabot full review`.

`plan.ts` drops ignored and generated files (`reviewableFiles`), ranks the rest by risk, and applies the size limits (`applyReviewLimits`): changed lines per file (`maxFileLines`, default 5,000) and per review (`maxTotalLines`, default 50,000). The number of files is not limited. It records omitted files so the review can list them, including files GitHub sends no diff for (`filesWithoutDiff`).

Before spending tokens, the reviewer claims the head commit in `pull_requests` (`markReviewed`). A newer push or a closed PR stops the review here as `Superseded` or `Cancelled`.

## 3. Context

These load in parallel:

- **Guidelines** (`packages/guidelines`): `REVIEW.md` and other instruction files, dashboard guidelines, pattern rules, and shared rules. With `guidelines.agentInstructions` on (default), instruction files written for other AI tools are read too: `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, Cursor, Claude, and Windsurf rule folders, and Copilot instructions.
- **Memories** (`packages/memory`): the ten most relevant learned rules for the changed paths. See [Memory lifecycle](memory-lifecycle.md).
- **Code graph** (`packages/code-graph`): when the repository is indexed, this adds the enclosing symbols, their callers and dependents, and related tests. Unindexed repositories get file-header context only.
- **Dependencies** (`packages/security`): when manifests or lockfiles change, added or upgraded packages are looked up in OSV (vulnerabilities and malware), checked against the license deny/allow lists, and new packages are checked for install scripts and typosquats.
- **IaC** (`packages/security`): rule-based checks for Dockerfiles, Kubernetes manifests, Terraform, and GitHub Actions workflows. These findings are deterministic, so they skip model verification.
- **Research** (`packages/research`): with `research.mcp` or `research.webSearch` on, the fast model plans up to `research.maxCalls` calls to allowlisted MCP tools or web search. Results go into the prompt as untrusted reference material. Research never fails a review.

## 4. Passes (`reviewer/passes.ts`)

Files are batched by the size of the compact diff (about 24k tokens per batch). Review and verification prompts include global rules and only the scoped instructions matching files in that batch. Each batch checks correctness, security and design in one model call, with up to three batches running concurrently. If a batch fails, the review fails so a partial review cannot approve the PR.

## 5. Verification (`reviewer/verify.ts`)

- **New findings**: the first pass is told to report every plausible bug, and a separate model call then removes false positives. Only candidates that could not matter are dropped beforehand (`worthVerifying`: very low confidence, style, or severity well below the sensitivity threshold). The check sees numbered source excerpts plus nearby hunks that delete lines, and can raise as well as lower severity and evidence. Candidates in the same request share overlapping lines from the same file. Each finding carries an evidence grade of `reproduced`, `traced`, `likely`, `possible`, or `speculative`.
- **Repeats**: the same call also sees the findings already posted on the PR and the last human replies in their threads. It links a candidate to the earlier finding it repeats, even in another file or in other words, so an answered point is not raised again. Fixed findings are left out, because a problem that comes back is new. Skipped when `reviews.suppressRepeated` is off.
- **Fixed findings**: open findings from earlier reviews whose code changed are checked against the new diff. A confirmed fix marks the finding `fixed`, resolves its thread, and [reinforces](memory-lifecycle.md#positive-signals) matching memories.

## 6. Post-processing (`postprocess.ts`)

`postProcess` deduplicates findings, applies the sensitivity threshold, drops muted categories (except blockers), and suppresses findings the team dismissed before (by fingerprint) or reacted to with 👎. Findings already raised on the PR go to a collapsed "Previously raised issues" list. A blocker is collapsed only when it matches an earlier finding by file, category and title, never on the model's judgment alone. The deterministic secret scanner runs over the diff. `applyEvidenceGate` demotes blockers whose evidence is weaker than `reviews.blockingEvidence` (default `likely`) to regular findings. The verdict is `needs_changes` when there are blockers, secrets, or blocking dependency alerts, and `ready_to_merge` otherwise.

When the review limits left files out, a `ready_to_merge` review is shown as **Partly Reviewed** instead of **Code Looks Good**, its check run ends neutral, and it never approves. Files left out earlier are carried forward by `unreviewedFiles`, so a later push that touches one small file does not clear them.

`assessMergeRisk` scores the PR low / medium / high from its size, sensitive paths, dependent code, new findings, and dependency alerts. Size, paths, and dependents always cover the whole PR, also in an incremental review. `decideApproval` applies the `approval` policy (mode, maximum risk, blocking severity, never-approve paths and authors, size limit; the bot never approves on behalf of the PR author). In `shadow` mode the decision is only recorded. When findings are open, `buildFixAllPrompt` writes a prompt for a coding agent; it goes into the review body and the dashboard, and `cucabot pr prompt <n>` prints it.

## 7. Publishing (`reviewer/publish.ts`)

Under a per-PR publish lock, the reviewer checks once more that the PR head has not moved, then:

1. posts the review with inline comments, each carrying a hidden fingerprint marker,
2. resolves threads of findings that were fixed,
3. completes the `cucabot` check run with the verdict,
4. saves findings in `review_findings` and records the run with token usage,
5. keeps `size/*` and `risk/*` labels current (`routing.labels`) and, on the first review only, suggests or requests reviewers (`routing.reviewers`) ranked from CODEOWNERS, recent commits to the changed files, and code-graph dependents. Very large PRs get a split suggestion on the first review.

Later feedback updates finding status (`resolved`, `dismissed`, `fixed`). When the PR merges, `settleAtMerge` checks the remaining open findings against the merged code: findings on files changed since their review are re-verified and marked `fixed` when the code no longer has the problem, and the rest are marked `unaddressed`. That gives the resolution rate on the Impact page. That status drives the acceptance metrics, calibration suggestions, and memory extraction.

## Local and dry-run reviews

`Reviewer.reviewLocalDiff` runs stages 3 to 6 on a diff without GitHub publishing. It is used by:

- the CLI (`cucabot review`), with local files and instruction files,
- the guideline playground,
- `DryRunReview`, which reviews any PR from the dashboard and stores the report on the run only. Dry runs never change the real PR's findings.
