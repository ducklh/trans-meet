# syntax=docker/dockerfile:1
FROM node:24.11.1-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/translation-provider/package.json ./packages/translation-provider/package.json
COPY apps/agent/package.json ./apps/agent/package.json
COPY apps/parser/package.json ./apps/parser/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund --maxsockets=8
COPY packages/shared ./packages/shared
COPY packages/translation-provider ./packages/translation-provider
COPY apps/agent/tsconfig.json ./apps/agent/tsconfig.json
COPY apps/agent/src ./apps/agent/src
RUN npm run build --workspace @trans-meet/shared
RUN npm run build --workspace @trans-meet/translation-provider
RUN npm run build --workspace @trans-meet/agent
RUN npm prune --omit=dev

FROM node:24.11.1-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared ./packages/shared
COPY --from=build /app/packages/translation-provider ./packages/translation-provider
COPY --from=build /app/apps/agent ./apps/agent
USER node
CMD ["node", "apps/agent/dist/index.js", "start"]
