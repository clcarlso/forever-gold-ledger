# One image for the bot, the market worker and the dashboard.
FROM node:22-bookworm-slim AS build
RUN corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm typecheck && pnpm --filter @fgl/web build \
 && cp -r apps/web/.next/static apps/web/.next/standalone/apps/web/.next/static

FROM node:22-bookworm-slim
RUN corepack enable && useradd --create-home --uid 10001 app
WORKDIR /app
COPY --from=build --chown=app:app /app /app
USER app
ENV NODE_ENV=production FGL_ROOT=/app
# Default: the Discord bot. docker-compose overrides the command per service.
CMD ["pnpm", "bot"]
