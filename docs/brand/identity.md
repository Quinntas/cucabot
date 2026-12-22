# Brand identity

## Name

**cucabot** — always lowercase, one word, even at the start of a sentence in UI copy
("cucabot reviewed 12 files"). In prose where lowercase looks like a typo, keep it lowercase
anyway; consistency beats grammar here.

*Cuca* is Brazilian Portuguese slang for **head / mind** — *"quebrar a cuca"* means "to rack your
brain". cucabot is the sharp mind that racks its brain over your pull requests so your team
doesn't have to. (The nod to the green Cuca of Brazilian folklore explains the color.)

## Positioning

> The self-hosted code reviewer that knows your codebase and learns your team.

Three ideas carry the brand:

1. **Context, not noise.** It reads the code graph, your guidelines and past decisions before it
   comments. Fewer, better findings.
2. **Yours.** Self-hosted, bring your own model key or your own GitHub/Google account. Your code
   and your keys stay with you.
3. **It learns.** Feedback your team acts on becomes memory; dismissed noise never comes back.

## Personality

| We are | We are not |
| --- | --- |
| Sharp, precise, evidence-first | Pedantic or nit-picky |
| Calm and direct | Alarmist ("CRITICAL!!!") |
| Warm, a little playful | Cute, emoji-heavy, mascot-driven |
| A senior teammate | A gatekeeper or a judge |

## Voice & tone

- **Lead with the fact, then the why.** "`user` can be undefined here — `findUser` returns `null`
  for deleted accounts."
- **Short sentences, active voice, no hedging filler** ("It seems like maybe…").
- **Numbers over adjectives.** "3 blockers in 2 files", not "several important issues".
- **Name things exactly**: file paths and symbols in `code`, real counts, real durations.
- **Celebrate quietly.** "Code Looks Good 👍" — one emoji, no exclamation marks.
- **Errors are actionable.** Say what happened and what to do next:
  "No model configured. Add a credential in **Models**."

### Microcopy examples

| Situation | Write | Avoid |
| --- | --- | --- |
| Empty repositories | "No repositories yet. Install the GitHub App on a repo and press **Sync from GitHub**." | "Oops! Nothing here 😢" |
| Review verdict | "Needs Changes — 2 blockers" | "Your PR has problems" |
| Partial review | "423 files weren't reviewed because this pull request is over the review limits. Split it into smaller ones, or raise the limits in **Settings** and re-review." | "Some files may have been skipped" |
| Memory | "Learned from 4 PRs · 87% confidence" | "AI magic learned something" |
| Destructive action | "Remove credential *OpenAI prod*? Reviews using it will fall back to the default." | "Are you sure?" |
| Loading | "Indexing code graph…" | "Please wait…" |

## Logo

| Asset | Use |
| --- | --- |
| [`mark.svg`](mark.svg) | App icon, favicon, avatar for the GitHub App, social images |
| [`mark-mono.svg`](mark-mono.svg) | Single-color contexts (inherits `currentColor`) |
| [`wordmark.svg`](wordmark.svg) | Headers, login screen, docs |

The mark is a **C** with a **bot eye**: a thick round-capped arc opening to the right, and a dot
sitting in the opening — a mind looking at your code.

- Minimum size: 16 px for the mark, 96 px wide for the wordmark.
- Clear space: at least the eye's diameter (≈ 14% of the mark) on every side.
- On lime backgrounds use the mono mark in Ink. On photos, always use the full mark (with its Ink tile).
- Don't recolor the eye separately, rotate the mark, add outlines/shadows, or set the wordmark in
  another typeface (Geist SemiBold, −1 letter spacing at 32 px).

## Brand colors (summary)

| Name | Hex | Role |
| --- | --- | --- |
| **Cuca Lime** | `#C6F432` | Primary accent: primary actions, focus, highlights, chart series 1 |
| **Ink** | `#0B0D0B` | Dark surfaces, text on lime, logo tile |
| **Moss** | `#4D6B00` | Lime's accessible partner on light backgrounds (links, focus rings) |
| **Paper** | `#FAFBF7` | Light mode background — slightly warm, never pure white |

Full token tables are in the [style guide](design/style-guide.md#color).
