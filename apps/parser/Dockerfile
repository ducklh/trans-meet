FROM node:24.11.1-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/worker/package.json ./apps/worker/package.json
COPY apps/agent/package.json ./apps/agent/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY apps/parser/package.json ./apps/parser/package.json
COPY apps/parser/tsconfig.json ./apps/parser/tsconfig.json
COPY apps/parser/src ./apps/parser/src
RUN NODE_OPTIONS=--max-old-space-size=768 npm ci --no-audit --no-fund --maxsockets=1
RUN npm run build --workspace @trans-meet/document-parser

FROM node:24.11.1-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/parser ./apps/parser
USER node
EXPOSE 4100
CMD ["node", "apps/parser/dist/server.js"]
