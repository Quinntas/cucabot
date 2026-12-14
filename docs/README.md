# cucabot docs

| Document | What it covers |
| --- | --- |
| [Architecture](architecture/README.md) | Review pipeline, job queue, memory lifecycle |
| [Brand identity](brand/identity.md) | Name, story, personality, voice & tone, logo usage |
| [MCP server for AI coding agents](mcp-server.md) | Configuring `cucabot mcp` over stdio, exposed tools, authentication, and repository resolution |
| [Style guide](brand/design/style-guide.md) | Color tokens, typography, spacing, radius, elevation, icons, motion, components, data viz, accessibility, known drift |
| [Product references](brand/design/references.md) | What we studied in CodeRabbit, Greptile, Graphite, Optibot, Linear, T3 Code and Geist, and what we borrowed |
| [Dashboard information architecture](brand/design/information-architecture.md) | Routes, app shell, repository scope, screens, states, interaction patterns and the API each screen uses |

Brand assets live in [`brand/`](brand): `mark.svg` (app icon), `mark-mono.svg` (single color, uses `currentColor`) and `wordmark.svg`.

The tokens described in the style guide are implemented in
[`packages/ui/src/styles/globals.css`](../packages/ui/src/styles/globals.css) — that file is the
source of truth; update the guide when you change it.
