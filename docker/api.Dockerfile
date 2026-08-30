# syntax=docker/dockerfile:1

FROM node:20-alpine AS base
RUN corepack enable
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter @scromble/api...

FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @scromble/api build
# The bundled migrator resolves its SQL relative to itself, so the files ship beside it.
RUN cp -r apps/api/src/db/migrations apps/api/dist/db/migrations

FROM base AS runtime
ENV NODE_ENV=production
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --prod --filter @scromble/api...

# Bake the pnpm binary into the image. `corepack enable` only installs a lazy shim, so
# `docker compose exec api pnpm admin:seed` would otherwise reach for the npm registry on
# first use — and that is the break-glass command, run on a box that may have no outbound
# network. COREPACK_HOME has to be a shared path rather than a home directory, because
# the build runs as root and the container runs as `node`.
ENV COREPACK_HOME=/opt/corepack
RUN corepack install && chmod -R a+rX /opt/corepack
COPY --from=build /app/apps/api/dist apps/api/dist
WORKDIR /app/apps/api
USER node
EXPOSE 3000 3001
CMD ["node", "dist/index.js"]
