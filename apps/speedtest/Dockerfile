# syntax=ghcr.io/k2b-dev/mirror/docker/dockerfile:1.7-labs@sha256:b99fecfe00268a8b556fad7d9c37ee25d716ae08a5d7320e6d51c4dd83246894
FROM ghcr.io/k2b-dev/mirror/oven/bun:1.4.4-alpine@sha256:4cf82f5686b196504fe119db3fcd9185b191f82ece82c40680e597228ec6070a AS build
ARG INSTALL_LIMIT_SECONDS
WORKDIR /app
COPY package.json bun.lock bunfig.toml tsconfig.base.json ./
COPY patches/ patches/
COPY scripts/ci-install.ts scripts/
COPY --parents packages/*/package.json apps/*/package.json apps/cloud/*/package.json apps/cloud/pwas/*/package.json apps/cloud/services/*/package.json tests/fixtures/*/package.json ./
RUN bun scripts/ci-install.ts --image --ignore-scripts
COPY packages/ssr/src packages/ssr/src
COPY packages/stdlib/src packages/stdlib/src
COPY packages/ui packages/ui
COPY apps/speedtest apps/speedtest
RUN bun run --cwd packages/ui build && bun apps/speedtest/scripts/build.ts

FROM ghcr.io/k2b-dev/mirror/oven/bun:1.4.4-alpine@sha256:4cf82f5686b196504fe119db3fcd9185b191f82ece82c40680e597228ec6070a
WORKDIR /app
COPY --from=build --chown=bun:bun /app/apps/speedtest/dist ./
USER bun
EXPOSE 8080/tcp 8080/udp
HEALTHCHECK --interval=30s --timeout=3s CMD ["bun", "-e", "fetch('http://127.0.0.1:'+(process.env.SPEEDTEST_PORT||8080)+'/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["bun", "server.js"]

# TEMPORARY: a broken build must turn the job red.
RUN false
