# syntax=docker/dockerfile:1
# Deux images : « web » (l'app, servie par Caddy en HTTPS automatique) et « sync » (le serveur).
# L'app est la même partout : construite une fois, sur l'architecture de la machine qui construit.
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /src
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
RUN pnpm build

FROM node:22-alpine AS sync
ENV NODE_ENV=production DATA_DIR=/data PORT=8080
RUN mkdir /data && chown node:node /data
WORKDIR /app
# Node lit le TypeScript directement ; package.json indique que ce sont des modules ES.
COPY package.json ./
COPY server/*.ts ./server/
USER node
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/api/sante || exit 1
CMD ["node", "server/main.ts"]

FROM caddy:2-alpine AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /src/dist /srv
