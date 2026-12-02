# syntax=docker/dockerfile:1
# Standalone Dockerfile for the API server & background job worker (Dokploy build context: repo root ".")
FROM oven/bun:1.3.14-slim AS base
WORKDIR /app

FROM base AS deps
COPY package.json bun.lock bunfig.toml brand.config.json tsconfig.base.json tsconfig.json tsconfig.web.json ./
COPY apps ./apps
COPY packages ./packages
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

FROM base AS runtime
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
