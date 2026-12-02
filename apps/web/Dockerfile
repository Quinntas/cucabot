# syntax=docker/dockerfile:1
# Standalone Dockerfile for the TanStack Start dashboard + /api/* & /webhooks/* proxy (Dokploy build context: repo root ".")
FROM oven/bun:1.3.14-slim AS base
WORKDIR /app

FROM base AS deps
COPY package.json bun.lock bunfig.toml brand.config.json tsconfig.base.json tsconfig.json tsconfig.web.json ./
COPY apps ./apps
COPY packages ./packages
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

FROM deps AS build
RUN bun run build:web

FROM base AS runtime
COPY --from=build /app/package.json /app/bun.lock /app/bunfig.toml /app/brand.config.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/web/package.json /app/apps/web/serve.ts ./apps/web/
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY --from=build /app/apps/web/node_modules ./apps/web/node_modules
COPY --from=build /app/packages/client ./packages/client
COPY --from=build /app/packages/contract ./packages/contract
COPY --from=build /app/packages/ui ./packages/ui
USER bun
ENV NODE_ENV=production \
    PORT=3001
EXPOSE 3001
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
    CMD bun -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["bun", "apps/web/serve.ts"]
