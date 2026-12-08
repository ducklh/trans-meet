# syntax=docker/dockerfile:1
FROM node:24.11.1-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/translation-provider/package.json ./packages/translation-provider/package.json
COPY apps/agent/package.json ./apps/agent/package.json
COPY apps/parser/package.json ./apps/parser/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY apps/admin/package.json ./apps/admin/package.json
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund --maxsockets=1
COPY apps/admin/tsconfig.json apps/admin/vite.config.ts apps/admin/index.html ./apps/admin/
COPY apps/admin/src ./apps/admin/src
RUN npm run build --workspace @trans-meet/admin

FROM nginx:1.27-alpine
COPY --from=build /app/apps/admin/dist /usr/share/nginx/html
COPY apps/admin/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
