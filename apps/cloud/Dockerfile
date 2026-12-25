# syntax=ghcr.io/k2b-dev/mirror/docker/dockerfile:1.7-labs@sha256:b99fecfe00268a8b556fad7d9c37ee25d716ae08a5d7320e6d51c4dd83246894
# Per-app production image.
#
# Run from the top folder of the repository, which is the build context:
#
#   docker build -f apps/cloud/Dockerfile --build-arg APP_ID=<id> \
#     --build-arg CLOUD_VERSION=<semver> --build-arg CLOUD_RELEASE=<tag> -t cloud-<id> .
#
# `deps` and `deps-dev` are independent of APP_ID and of application sources,
# so the install and the @k2b/ui build are cached across all release apps.
# `build` and `runtime` are app-specific. The image is built natively per
# architecture: the native canvas binary must match the target platform.

# ──────────────────────────────────────────────────────────────────────
# Stage 1: deps — production install (cache-shared, ships to runtime builds).
# ──────────────────────────────────────────────────────────────────────
FROM ghcr.io/k2b-dev/mirror/oven/bun:1.4.4-alpine@sha256:4cf82f5686b196504fe119db3fcd9185b191f82ece82c40680e597228ec6070a AS deps
ARG INSTALL_LIMIT_SECONDS
WORKDIR /app

COPY package.json bun.lock bunfig.toml ./
COPY patches/ patches/
COPY scripts/ci-install.ts scripts/
COPY --parents packages/*/package.json apps/*/package.json apps/cloud/*/package.json apps/cloud/pwas/*/package.json apps/cloud/services/*/package.json fixtures/*/package.json ./

# --production keeps CI/dev-only tools (Biome, TypeScript, @types, etc.) out
# of production images. This avoids optional platform binaries in multi-arch
# Docker installs while preserving runtime/build dependencies.
# --ignore-scripts: bun-plugin-tailwind declares `bun` as a peer dep, which
# pulls the npm `bun` package whose postinstall extracts a platform binary
# and fails inside the build sandbox. We don't need it (the base image has bun).
RUN bun scripts/ci-install.ts --image --ignore-scripts --production

# ──────────────────────────────────────────────────────────────────────
# Stage 2: deps-dev — build toolchain + compiled @k2b/ui (cache-shared).
# ──────────────────────────────────────────────────────────────────────
FROM deps AS deps-dev
ENV NODE_ENV=production

# @k2b/ui's stylesheet is compiled in this disposable stage, so install its
# build-time toolchain here. Only packages/ui and the @k2b/ssr and @k2b/stdlib
# sources its declarations import are copied: this layer must stay identical for every
# APP_ID and for source changes elsewhere.
RUN bun scripts/ci-install.ts --image --ignore-scripts
COPY tsconfig.base.json ./
COPY packages/ssr/src packages/ssr/src
COPY packages/stdlib/src packages/stdlib/src
COPY packages/ui packages/ui
RUN bun run --cwd packages/ui build

# ──────────────────────────────────────────────────────────────────────
# Stage 3: build — bundle one app into /app/dist.
# ──────────────────────────────────────────────────────────────────────
FROM deps-dev AS build
ARG APP_ID
ARG CLOUD_VERSION=0.0.0-local
ARG CLOUD_RELEASE=local
ENV APP_ID=${APP_ID} \
    CLOUD_VERSION=${CLOUD_VERSION} \
    CLOUD_RELEASE=${CLOUD_RELEASE}

COPY packages packages
COPY apps/cloud/services apps/cloud/services
COPY apps/cloud/cli apps/cloud/cli
COPY apps/speedtest apps/speedtest
COPY styles.css ./
RUN bun run packages/cloud/scripts/build.ts

# ──────────────────────────────────────────────────────────────────────
# Stage 4: geoip-snapshot — archived DB-IP gzip files.
# ──────────────────────────────────────────────────────────────────────
# Data only: .github/mirror-images.sh pushes it for linux/amd64, maybe as an
# index with an attestation, so every target platform takes that manifest.
FROM --platform=linux/amd64 ghcr.io/k2b-dev/mirror/dbip-lite:2026-10 AS geoip-snapshot

# ──────────────────────────────────────────────────────────────────────
# Stage 5: geoip — pinned snapshot, independent of application sources.
# ──────────────────────────────────────────────────────────────────────
FROM ghcr.io/k2b-dev/mirror/oven/bun:1.4.4-alpine@sha256:4cf82f5686b196504fe119db3fcd9185b191f82ece82c40680e597228ec6070a AS geoip
ARG APP_ID
# DB-IP Lite, CC BY 4.0; attribution in THIRD_PARTY_NOTICES.md.
# Only Core reads it; every build mounts the snapshot, but only Core checks and unpacks it.
# DB-IP keeps only two months; .github/mirror-images.sh keeps every pinned month in the mirror.
# bun scripts/geoip-snapshot.ts moves the pin.
RUN --mount=type=bind,from=geoip-snapshot,target=/snapshot set -eu; mkdir -p /geoip; \
    if [ "$APP_ID" = "core" ]; then \
      cd /snapshot; \
      echo "c839d407f85a1e0bddba354cef16b2c398182d1c34ed8d985555dce134b36b14  dbip-city-lite.mmdb.gz" | sha256sum -c -; \
      echo "6cdde02baa8c1bd619ab84c2e505ecd91d45288b5a87faadf1b7c41525a17a94  dbip-asn-lite.mmdb.gz" | sha256sum -c -; \
      gunzip -c dbip-city-lite.mmdb.gz > /geoip/dbip-city-lite.mmdb; \
      gunzip -c dbip-asn-lite.mmdb.gz > /geoip/dbip-asn-lite.mmdb; \
    fi

# ──────────────────────────────────────────────────────────────────────
# Stage 6: runtime — only the bundled output + bun runtime.
# ──────────────────────────────────────────────────────────────────────
FROM ghcr.io/k2b-dev/mirror/oven/bun:1.4.4-alpine@sha256:4cf82f5686b196504fe119db3fcd9185b191f82ece82c40680e597228ec6070a AS runtime
WORKDIR /app
ARG APP_ID
ARG CLOUD_VERSION=0.0.0-local
ARG CLOUD_RELEASE=local
ENV NODE_ENV=production \
    HOME=/home/bun \
    CLOUD_VERSION=${CLOUD_VERSION} \
    CLOUD_RELEASE=${CLOUD_RELEASE}
COPY --from=build --chown=bun:bun /app/dist ./
COPY --from=geoip /geoip /app/geoip
USER bun

EXPOSE 3000
CMD ["bun", "server.js"]
