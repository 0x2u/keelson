# syntax=docker/dockerfile:1
#
# Build from the repository root, so the image can carry the agent the dashboard installs on servers:
#
#   docker build -f dashboard/Dockerfile --build-arg VERSION="$(scripts/version.sh)" -t keelson-dashboard .
#
# VERSION names the dashboard and the agent it carries (v0.1.0 on a release; scripts/version.sh says how it is derived). REVISION
# is the commit. The .git directory is not part of the build context, so both come in as build args.

# The agent: for the Linux servers it is installed on, and for the Macs and laptops that connect out as build machines. A static binary.
# It runs on the builder's own architecture and cross-compiles all four targets, so a multi-platform image never emulates the Go build.
# The four targets build side by side: each one compiles the standard library for its own platform, which is most of the time.
FROM --platform=$BUILDPLATFORM golang:1.27-bookworm AS agent
WORKDIR /src
COPY agent/go.mod agent/go.sum ./
RUN go mod download
COPY agent/ ./
ARG VERSION=dev
RUN set -eu; pids=""; \
    for target in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64; do \
      CGO_ENABLED=0 GOOS=${target%/*} GOARCH=${target#*/} go build -trimpath -ldflags "-s -w -X main.version=${VERSION}" \
        -o /out/keelson-agent-${target%/*}-${target#*/} ./cmd/keelson-agent & pids="$pids $!"; \
    done; \
    for pid in $pids; do wait "$pid"; done; \
    echo "${VERSION}" > /out/VERSION

# The dashboard is built once, on the builder's own architecture, and copied into each platform's image: its standalone output is
# JavaScript only (next.config.ts keeps the native sharp binaries out), so a multi-platform image never emulates pnpm or next build.
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS base
RUN npm install --global pnpm@12.14.0
WORKDIR /app

FROM base AS deps
COPY dashboard/package.json dashboard/pnpm-lock.yaml dashboard/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY dashboard/ ./
# dashboard/contract is a symlink to ../contract: the generated types of the agent API, outside the dashboard's folder.
COPY contract/ /contract/
RUN pnpm run build

# The data directory, made here so that the final image runs no command: nothing in a platform's image needs emulating.
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS data
RUN mkdir /data

FROM node:24-bookworm-slim AS run
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="Keelson dashboard" \
      org.opencontainers.image.description="The Keelson dashboard: one place to deploy to your own servers." \
      org.opencontainers.image.source="https://github.com/0x2u/keelson" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"
ENV NODE_ENV=production \
    KEELSON_DASHBOARD_VERSION=${VERSION} \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    KEELSON_DASHBOARD_DATA_DIR=/data \
    KEELSON_AGENT_BIN_DIR=/app/agent-bin
# The operating system packages with the security fixes published since the base image was built, and no package manager: the
# dashboard runs `node server.js`, nothing here installs anything, and npm brings a copy of tar of its own that scanners flag.
RUN apt-get update && apt-get -y --no-install-recommends upgrade && rm -rf /var/lib/apt/lists/* \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
WORKDIR /app
# The standalone output carries its own minimal node_modules and server.js.
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=agent --chown=node:node /out /app/agent-bin
# "Revoke all access" without a browser: docker compose exec dashboard node scripts/revoke-access.ts
COPY --from=build --chown=node:node /app/scripts/revoke-access.ts ./scripts/
COPY --from=build --chown=node:node /app/lib/revoke-core.ts ./lib/
COPY --from=data --chown=node:node /data /data
USER node
VOLUME /data
EXPOSE 3000
# The probe asks the address the server listens on (PORT, HOSTNAME): on a host-network server the fixed 3000 can be another
# app's port, whose health would then stand for the dashboard's.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "const h=process.env.HOSTNAME;const host=!h||h==='0.0.0.0'||h==='::'?'127.0.0.1':h;fetch('http://'+host+':'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
