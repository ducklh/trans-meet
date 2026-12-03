FROM node:24.11.1-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY packages/translation-provider ./packages/translation-provider
COPY apps/api/package.json ./apps/api/package.json
COPY apps/api/tsconfig.json ./apps/api/tsconfig.json
COPY apps/api/prisma ./apps/api/prisma
COPY apps/api/src ./apps/api/src
COPY apps/worker/package.json ./apps/worker/package.json
COPY apps/agent/package.json ./apps/agent/package.json
COPY apps/parser/package.json ./apps/parser/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN NODE_OPTIONS=--max-old-space-size=768 npm ci --no-audit --no-fund --maxsockets=1
RUN npm run build --workspace @trans-meet/shared
RUN npm run build --workspace @trans-meet/translation-provider
RUN npm run db:generate --workspace @trans-meet/api
RUN npm run build --workspace @trans-meet/api

FROM node:24.11.1-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared ./packages/shared
COPY --from=build /app/packages/translation-provider ./packages/translation-provider
COPY --from=build /app/apps/api ./apps/api
EXPOSE 4000
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy --schema apps/api/prisma/schema.prisma && node apps/api/dist/server.js"]
