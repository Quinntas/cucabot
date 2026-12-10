# Architecture notes

How the main moving parts work. Read the [README's architecture section](../../README.md#architecture) first for the package map.

- [Review pipeline](review-pipeline.md): from a pull request event to a posted review
- [Job queue](job-queue.md): how background work is queued, claimed, retried, and recovered
- [Memory lifecycle](memory-lifecycle.md): how cucabot learns from your team and forgets stale rules
