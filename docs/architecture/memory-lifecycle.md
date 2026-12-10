# Memory lifecycle

cucabot keeps a per-installation set of learned rules ("memories"), such as "use the shared `retry` helper for HTTP calls". It feeds the relevant ones into each review. The code is in `packages/memory`.

## What a memory is

| Field          | Meaning                                                                                         |
| -------------- | ----------------------------------------------------------------------------------------------- |
| `pattern`      | The rule, in one sentence                                                                       |
| `rationale`    | Why the team wants it                                                                           |
| `category`     | `bug`, `security`, `error-handling`, `performance`, or `convention`                             |
| `pathGlob`     | Optional scope, for example `packages/api/**`                                                    |
| `repoId`       | The repository, or `null` for an org-wide norm                                                   |
| `observations` | How many times the rule was seen                                                                |
| `confidence`   | `1 - 0.5^observations`: 0.5, 0.75, 0.875, …                                                      |
| `state`        | `active`, `aging`, `low_confidence`, `archived`, or `protected`                                  |

## Learning

`ExtractMemories` jobs ask the fast model for candidate rules from team feedback:

- **Merged PRs** (`learn`): findings the team acted on (fixed or resolved) before merging.
- **Resolved threads** (`learnFromThread`): a review thread with a back-and-forth that was resolved.
- **Dismissed findings** (`learnFromDismissed`): findings the team dismissed teach cucabot what *not* to flag.

Each candidate is matched against existing memories (`findMatch`, word overlap ≥ 0.5). A match adds an observation, which raises confidence and refreshes `lastSeenAt`. Otherwise a new memory starts with one observation.

## Positive signals

When a later push fixes a finding (step 5 of the [review pipeline](review-pipeline.md#5-verification-reviewerverifyts)), `Memories.reinforce` adds an observation to the repo memories that finding backs up. A memory counts when it is enabled and not archived, its category matches (a `convention` memory also matches style, maintainability, architecture, and test findings), its path glob matches the file, and the finding repeats at least half of the rule's content words (`REINFORCE_THRESHOLD`, ignoring common words, and never fewer than two). Low-confidence memories and suppression rules ("Do not flag …") are never reinforced, because a fix of what they suppress is evidence against them. The increment happens in SQL (`observations = observations + 1`), so concurrent jobs don't lose counts. Rules that keep catching real problems become more confident without anyone editing them.

A fixed finding can count twice: once here when the fix is pushed, and again at merge time when `learn` folds fixed and resolved findings into memory. That is deliberate. A fix that survives to merge is stronger evidence than one that is still in review.

## Using memories in reviews

`Memories.relevant` scores usable memories (enabled, not archived, not low confidence) for a change. The path scope must match, then overlap between the rule's words and the diff ranks them, and confidence breaks ties. The top ten go into the review prompt (`renderMemories`).

## Decay and maintenance

`MaintainMemories` runs daily (03:00 UTC) and applies `nextState` to every memory:

```text
                 idle ≥ 60 days              idle ≥ 180 days
   active ──────────────────────▶ aging ─────────────────────▶ archived
     │  confidence < 0.3
     └──────────────────▶ low_confidence   (not used in reviews)

   pinned or edited ──▶ protected   (never decays)
```

Seeing a rule again (a new observation or a reinforcement) resets `lastSeenAt`, so a rule in use stays active.

## Org norms

Maintenance also looks for the same rule in at least two repositories (`proposeNorms`, `NORM_MIN_REPOS`). Those become org-wide memories (`repoId = null`) that apply to every repository in the installation.

## People stay in control

On the dashboard's Memory page, people can pin, edit, disable, delete, and copy memories between repositories. Pinned and edited memories are `protected`.
