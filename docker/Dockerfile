# syntax=docker/dockerfile:1

FROM node:26-slim AS builder

WORKDIR /app

RUN npm install --global pnpm@11.24.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=rusys-pnpm-store,target=/pnpm/store,sharing=locked \
    pnpm install --frozen-lockfile --store-dir=/pnpm/store

COPY next.config.ts postcss.config.mjs tsconfig.json ./
COPY scripts/postcss ./scripts/postcss
COPY src ./src
COPY public ./public
ARG APP_VERSION
ARG NEXT_PUBLIC_FARO_URL
ENV APP_VERSION=${APP_VERSION}
ENV NEXT_PUBLIC_FARO_URL=${NEXT_PUBLIC_FARO_URL}
RUN --mount=type=cache,id=rusys-turbopack,target=/app/.next/cache/turbopack,sharing=locked \
    pnpm exec next build

FROM node:26-slim

WORKDIR /app

ARG APP_VERSION
ARG CATALOG_SCHEMA_VERSION=2
ENV APP_VERSION=${APP_VERSION}

COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public

LABEL app.version=${APP_VERSION}
LABEL app.catalogSchemaVersion=${CATALOG_SCHEMA_VERSION}

EXPOSE 3000

CMD ["node", "server.js"]
