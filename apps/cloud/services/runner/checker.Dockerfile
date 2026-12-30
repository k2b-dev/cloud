# syntax=ghcr.io/k2b-dev/mirror/docker/dockerfile:1.7-labs@sha256:b99fecfe00268a8b556fad7d9c37ee25d716ae08a5d7320e6d51c4dd83246894
# Separate, credential-free checker role. No workerd or runner app key is needed to parse and bundle source.
FROM ghcr.io/k2b-dev/mirror/oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS build
ARG INSTALL_LIMIT_SECONDS
USER root
WORKDIR /app
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install --no-install-recommends -y gcc libc6-dev
COPY package.json bun.lock bunfig.toml ./
COPY patches/ patches/
COPY scripts/ci-install.ts scripts/
COPY --parents packages/*/package.json apps/*/package.json apps/cloud/*/package.json apps/cloud/pwas/*/package.json apps/cloud/services/*/package.json tests/fixtures/*/package.json ./
RUN bun scripts/ci-install.ts --image --ignore-scripts
# The same checker inputs as in the runner image: the public exports of @k2b/ui, @k2b/stdlib and the chart schema.
COPY tsconfig.base.json ./
COPY packages/ssr/src packages/ssr/src
COPY packages/stdlib/src packages/stdlib/src
COPY packages/ui packages/ui
RUN bun run --cwd packages/ui build
COPY packages/cloud/src packages/cloud/src
COPY packages/editor/src/chart-schema.ts packages/editor/src/chart-locale.ts packages/editor/src/charts.ts packages/editor/src/
COPY packages/cloud/scripts/code-check*.ts packages/cloud/scripts/
RUN bun packages/cloud/scripts/code-check-stdlib.ts /checker/code-stdlib
COPY apps/cloud/services/runner/native/checker-isolate.c apps/cloud/services/runner/native/namespace-filter.h /app/
RUN mkdir -p /checker/node_modules/@typescript \
    && cc -O2 -Wall -Wextra -Werror /app/checker-isolate.c -o /checker/checker-isolate \
    && bun build packages/cloud/scripts/code-check.ts --target=bun --outfile=/checker/checker.js \
    && bun build packages/cloud/scripts/code-check-worker.ts --target=bun --external=@typescript/typescript6 --outfile=/checker/check-worker.js \
    && bun build packages/cloud/scripts/code-check-analysis.ts --target=bun --external=@typescript/typescript6 --outfile=/checker/check-analysis.js \
    && cp -RL packages/cloud/node_modules/@typescript/typescript6 /checker/node_modules/@typescript/typescript6 \
    && bun -e 'import {cp} from "node:fs/promises"; import {dirname} from "node:path"; const shim = dirname(Bun.resolveSync("@typescript/typescript6/package.json", "/app/packages/cloud")); await cp(dirname(Bun.resolveSync("@typescript/old/package.json", shim)), "/checker/node_modules/@typescript/old", {recursive:true});' \
    && bun -e 'import getExePath from "./packages/cloud/node_modules/typescript/lib/getExePath.js"; import {cp} from "node:fs/promises"; import {dirname} from "node:path"; await cp(dirname(getExePath()), "/checker/compiler", {recursive:true});' \
    && chmod 755 /checker/compiler/tsc

FROM ghcr.io/k2b-dev/mirror/oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d
WORKDIR /app
COPY --from=build /checker/ /app/
USER bun
ENTRYPOINT ["bun", "--no-env-file", "/app/checker.js"]
