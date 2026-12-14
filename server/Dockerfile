# syntax=docker/dockerfile:1.7

# Stage 1 — build: install full deps, generate Prisma client, transpile TS.
FROM node:22.24.0-alpine3.24 AS builder
RUN apk add --no-cache openssl
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY prisma ./prisma
RUN npx prisma generate

COPY tsconfig.json ./
COPY src ./src
RUN npx tsc

# Stage 2 — runtime: minimal image carrying built artifacts + the Prisma
# client that was generated against this image's native binary target.
# Pin Alpine 3.24 so postgresql16-client stays available and matches production PG 16.
FROM node:22.24.0-alpine3.24 AS runtime
# pg_dump / pg_restore talk to PostgreSQL over the normal network protocol.
# This keeps portable backups independent from Docker sockets and host volumes.
RUN apk add --no-cache openssl tini wget tar gzip postgresql16-client ffmpeg util-linux && \
    addgroup -S app && adduser -S app -G app
WORKDIR /app
# 不设 TZ：业务日历已在代码层显式使用 Asia/Shanghai（lib/businessTime.ts），
# 与运行时区无关；镜像层改 TZ 会波及所有本地日期运算（每日风控、Dashboard），
# 且 CI 仍是 UTC——如需全局时区改造应独立立项而非顺手改。
ENV NODE_ENV=production \
    PORT=3000

# Carrying full node_modules (including prisma CLI) keeps the image
# ~80MB larger than --omit=dev but avoids reinstalling at startup just
# to run `prisma migrate deploy`. Acceptable for now; revisit if pulling
# image becomes a bottleneck.
COPY --from=builder --chown=app:app /app/node_modules ./node_modules
COPY --from=builder --chown=app:app /app/dist ./dist
COPY --from=builder --chown=app:app /app/prisma ./prisma
COPY --chown=app:app package.json package-lock.json ./
COPY --chown=app:app scripts/migrate-deploy.mjs ./scripts/migrate-deploy.mjs

# Optional CI artifact at /app/build-info.json (non-public). A missing file
# must not fail the image; runtime reports source=unavailable.
ARG BUILD_INFO_FILE=build-info.json
ENV BUILD_INFO_PATH=/app/build-info.json
RUN --mount=type=bind,source=.,target=/src \
    if [ -f "/src/${BUILD_INFO_FILE}" ]; then \
      cp "/src/${BUILD_INFO_FILE}" /app/build-info.json && \
      chown app:app /app/build-info.json; \
    fi

USER app
# Import the compiled registry from the final image as the runtime user. This
# catches missing JSON assets before an image can be published or deployed.
RUN npm run check:build
EXPOSE 3000

# Tini reaps zombies properly (Node.js doesn't by default in PID 1).
ENTRYPOINT ["/sbin/tini", "--"]

# Run migrations then replace sh with node via `exec` so tini delivers SIGTERM
# directly to Node.js for graceful in-flight draining (instead of hanging until
# Docker sends SIGKILL). If migrations fail, the container exits non-zero.
CMD ["sh", "-c", "node scripts/migrate-deploy.mjs && node dist/scripts/governanceMigrate.js verify && exec node dist/main.js"]
