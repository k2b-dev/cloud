# syntax=ghcr.io/k2b-dev/mirror/docker/dockerfile:1.7-labs@sha256:b99fecfe00268a8b556fad7d9c37ee25d716ae08a5d7320e6d51c4dd83246894
FROM --platform=$BUILDPLATFORM ghcr.io/k2b-dev/mirror/oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS build
ARG INSTALL_LIMIT_SECONDS

WORKDIR /workspace
ARG CLOUD_DOCS_SITE_URL
RUN test -n "$CLOUD_DOCS_SITE_URL" \
  || (echo "CLOUD_DOCS_SITE_URL build argument is required" >&2; exit 1)
ENV CLOUD_DOCS_SITE_URL=$CLOUD_DOCS_SITE_URL

COPY package.json bun.lock bunfig.toml ./
COPY patches/ patches/
COPY scripts/ci-install.ts scripts/
COPY --parents packages/*/package.json apps/*/package.json apps/cloud/*/package.json apps/cloud/pwas/*/package.json apps/cloud/services/*/package.json fixtures/*/package.json ./
COPY tsconfig.base.json ./
COPY packages/ui/tsconfig.json packages/ui/tsconfig.build.json packages/ui/
RUN bun scripts/ci-install.ts --image --ignore-scripts

# The offline OpenAPI export loads each publishing application's router in the build stage only.
COPY scripts/workspace.ts scripts/
COPY packages/ packages/
COPY apps/cloud/services/ apps/cloud/services/
COPY apps/cloud/cli/ apps/cloud/cli/
COPY apps/speedtest/ apps/speedtest/
COPY styles.css ./
COPY apps/cloud/docs apps/cloud/docs
# The PR docs job also typechecks tests. This image ships only the built site.
RUN bun packages/ui/scripts/build.ts \
  && bun run --cwd apps/cloud/docs tsc --checkers 2 -p ./tsconfig.build.json --noEmit --pretty false \
  && cd apps/cloud/docs \
  && NODE_ENV=production bun src/build.ts

FROM ghcr.io/k2b-dev/mirror/oven/bun:1.4.4-slim@sha256:1846adf22496bd711036aae8be147e57bdebbaea2e5264e3e0b5af1db187d9a4

WORKDIR /app
ARG CLOUD_VERSION=0.0.0-local
ARG CLOUD_RELEASE=local
ENV NODE_ENV=production \
    PORT=3000 \
    CLOUD_VERSION=$CLOUD_VERSION \
    CLOUD_RELEASE=$CLOUD_RELEASE
ARG CLOUD_DOCS_SITE_URL
ENV CLOUD_DOCS_SITE_URL=$CLOUD_DOCS_SITE_URL

COPY --from=build /workspace/apps/cloud/docs/dist/server.js ./server.js
COPY --from=build /workspace/apps/cloud/docs/dist/server.js.map ./server.js.map
COPY --from=build /workspace/apps/cloud/docs/dist/ui-v2-reference.json ./ui-v2-reference.json
COPY --from=build /workspace/apps/cloud/docs/dist/_ssr ./_ssr
COPY --from=build /workspace/apps/cloud/docs/dist/.fibel ./.fibel
COPY --from=build /workspace/apps/cloud/docs/dist/assets ./assets
COPY --from=build /workspace/apps/cloud/docs/docs ./docs
COPY --from=build /workspace/apps/cloud/docs/apps-content ./apps-content
COPY --from=build /workspace/apps/cloud/docs/code-content ./code-content

EXPOSE 3000
CMD ["bun", "server.js"]
