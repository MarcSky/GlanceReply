FROM node:22-alpine AS build
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/contract/package.json packages/contract/
COPY apps/backend/package.json apps/backend/
COPY apps/glasses/package.json apps/glasses/
COPY apps/miniapp/package.json apps/miniapp/
RUN pnpm install --frozen-lockfile --filter "@glancereply/miniapp..."
COPY packages/contract packages/contract
COPY apps/miniapp apps/miniapp
# The Mini App shares its UI kit and the line-breaking rules of the lens with the glasses app.
COPY apps/glasses/src apps/glasses/src
RUN pnpm --filter @glancereply/miniapp build

FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=8787 \
    DB_PATH=/data/glancereply.db \
    MINIAPP_DIR=/app/miniapp
WORKDIR /app
COPY apps/backend/src ./backend
COPY --from=build /src/apps/miniapp/dist ./miniapp
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- "http://127.0.0.1:${PORT}/health" || exit 1
CMD ["node", "--experimental-strip-types", "--disable-warning=ExperimentalWarning", "backend/main.ts"]
