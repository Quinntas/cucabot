# syntax=docker/dockerfile:1
FROM oven/bun:1.3.14-slim AS base
WORKDIR /app

# Install all workspace dependencies
FROM base AS deps
COPY package.json bun.lock bunfig.toml brand.config.json tsconfig.base.json tsconfig.json tsconfig.web.json ./
COPY apps ./apps
COPY packages ./packages
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

# Build the TanStack Start dashboard
FROM deps AS web-build
RUN bun run build:web

# Runtime: API server & job worker (git + ca-certificates needed for repo checkouts)
FROM base AS server
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /data/cache \
    && chown bun:bun /data/cache
COPY --from=deps /app/package.json /app/bun.lock /app/bunfig.toml /app/brand.config.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/server ./apps/server
COPY --from=deps /app/packages ./packages
USER bun
ENV NODE_ENV=production \
    PORT=3000 \
    CUCABOT_CACHE_DIR=/data/cache
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 \
    CMD bun -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["bun", "apps/server/src/main.ts"]

# Runtime: Dashboard + same-origin /api/* and /webhooks/* proxy
FROM base AS web
COPY --from=web-build /app/package.json /app/bun.lock /app/bunfig.toml /app/brand.config.json ./
COPY --from=web-build /app/node_modules ./node_modules
COPY --from=web-build /app/apps/web/package.json /app/apps/web/serve.ts ./apps/web/
COPY --from=web-build /app/apps/web/dist ./apps/web/dist
COPY --from=web-build /app/apps/web/node_modules ./apps/web/node_modules
COPY --from=web-build /app/packages/client ./packages/client
COPY --from=web-build /app/packages/contract ./packages/contract
COPY --from=web-build /app/packages/ui ./packages/ui
USER bun
ENV NODE_ENV=production \
    PORT=3001
EXPOSE 3001
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
    CMD bun -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["bun", "apps/web/serve.ts"]
