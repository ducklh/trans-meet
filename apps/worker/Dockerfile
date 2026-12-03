FROM node:24.11.1-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY packages/translation-provider ./packages/translation-provider
COPY apps/api/package.json ./apps/api/package.json
COPY apps/api/prisma ./apps/api/prisma
COPY apps/worker/package.json ./apps/worker/package.json
COPY apps/worker/tsconfig.json ./apps/worker/tsconfig.json
COPY apps/worker/src ./apps/worker/src
COPY apps/agent/package.json ./apps/agent/package.json
COPY apps/parser/package.json ./apps/parser/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN NODE_OPTIONS=--max-old-space-size=768 npm ci --no-audit --no-fund --maxsockets=1
RUN npm run build --workspace @trans-meet/shared
RUN npm run build --workspace @trans-meet/translation-provider
RUN npm run db:generate --workspace @trans-meet/api
RUN npm run build --workspace @trans-meet/worker

FROM node:24.11.1-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared ./packages/shared
COPY --from=build /app/packages/translation-provider ./packages/translation-provider
COPY --from=build /app/apps/api/prisma ./apps/api/prisma
COPY --from=build /app/apps/worker ./apps/worker
CMD ["node", "apps/worker/dist/index.js"]
