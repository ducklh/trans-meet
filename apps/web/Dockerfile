FROM node:24.11.1-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY packages/translation-provider/package.json ./packages/translation-provider/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/worker/package.json ./apps/worker/package.json
COPY apps/agent/package.json ./apps/agent/package.json
COPY apps/parser/package.json ./apps/parser/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY apps/web/tsconfig.json apps/web/vite.config.ts apps/web/index.html ./apps/web/
COPY apps/web/src ./apps/web/src
COPY packages/shared ./packages/shared
RUN NODE_OPTIONS=--max-old-space-size=768 npm ci --no-audit --no-fund --maxsockets=1
RUN npm run build --workspace @trans-meet/web

FROM nginx:1.27-alpine
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
