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

`plan.ts` drops ignored and generated files (`reviewableFiles`), ranks the rest by risk, and applies the file limits (`applyReviewLimits`). It records omitted files so the review can list them.

Before spending tokens, the reviewer claims the head commit in `pull_requests` (`markReviewed`). A newer push or a closed PR stops the review here as `Superseded` or `Cancelled`.

## 3. Context

These load in parallel:

- **Guidelines** (`packages/guidelines`): `REVIEW.md` and other instruction files, dashboard guidelines, pattern rules, and shared rules.
- **Memories** (`packages/memory`): the ten most relevant learned rules for the changed paths. See [Memory lifecycle](memory-lifecycle.md).
- **Code graph** (`packages/code-graph`): when the repository is indexed, this adds the enclosing symbols, their callers and dependents, and related tests. Unindexed repositories get file-header context only.

## 4. Passes (`reviewer/passes.ts`)

Files are batched by token budget (about 24k tokens per batch). Each batch runs the review prompt through the model, up to three batches at a time. A failed batch is logged and the others still count. The output is a list of structured findings.

## 5. Verification (`reviewer/verify.ts`)

- **New findings**: a second model call re-reads each candidate with a numbered excerpt of the code and keeps only confirmed ones. This removes most false positives.
- **Fixed findings**: open findings from earlier reviews whose code changed are checked against the new diff. A confirmed fix marks the finding `fixed`, resolves its thread, and [reinforces](memory-lifecycle.md#positive-signals) matching memories.

## 6. Post-processing (`postprocess.ts`)

`postProcess` deduplicates findings, applies the sensitivity threshold, drops muted categories (except blockers), and suppresses findings the team dismissed before (by fingerprint) or reacted to with 👎. The deterministic secret scanner runs over the diff. The verdict is `needs_changes` when there are blockers or secrets, and `ready_to_merge` otherwise.

## 7. Publishing (`reviewer/publish.ts`)

Under a per-PR publish lock, the reviewer checks once more that the PR head has not moved, then:

1. posts the review with inline comments, each carrying a hidden fingerprint marker,
2. resolves threads of findings that were fixed,
3. completes the `cucabot` check run with the verdict,
4. saves findings in `review_findings` and records the run with token usage.

Later feedback updates finding status (`resolved`, `dismissed`, `fixed`). That status drives the acceptance metrics, calibration suggestions, and memory extraction.

## Local and dry-run reviews

`Reviewer.reviewLocalDiff` runs stages 3 to 6 on a diff without GitHub publishing. It is used by:

- the CLI (`cucabot review`), with local files and instruction files,
- the guideline playground,
- `DryRunReview`, which reviews any PR from the dashboard and stores the report on the run only. Dry runs never change the real PR's findings.
