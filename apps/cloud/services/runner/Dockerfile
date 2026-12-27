# syntax=ghcr.io/k2b-dev/mirror/docker/dockerfile:1.7-labs@sha256:b99fecfe00268a8b556fad7d9c37ee25d716ae08a5d7320e6d51c4dd83246894
# workerd requires glibc; use the mirrored Debian Bun image, not Alpine.
FROM ghcr.io/k2b-dev/mirror/oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS build
ARG INSTALL_LIMIT_SECONDS
USER root
WORKDIR /app
RUN apt-get update && apt-get install --no-install-recommends -y gcc libc6-dev
COPY apps/cloud/services/runner/native /app/native
RUN cc -O2 -Wall -Wextra -Werror /app/native/isolate.c -o /app/runner-isolate \
    && cc -O2 -Wall -Wextra -Werror /app/native/entrypoint.c -o /app/runner-entrypoint \
    && cc -O2 -Wall -Wextra -Werror /app/native/job-isolate.c -o /app/job-isolate \
    && cc -O2 -Wall -Wextra -Werror /app/native/checker-isolate.c -o /app/checker-isolate
COPY package.json bun.lock bunfig.toml ./
COPY patches/ patches/
COPY scripts/ci-install.ts scripts/
COPY --parents packages/*/package.json apps/*/package.json apps/cloud/*/package.json apps/cloud/pwas/*/package.json apps/cloud/services/*/package.json tests/fixtures/*/package.json ./
RUN bun scripts/ci-install.ts --image --ignore-scripts
# The checker consumes the editor chart schema and its public, browser-free UI core.
# Build the same public package exports as the application images.
COPY tsconfig.base.json ./
COPY packages/ssr/src packages/ssr/src
COPY packages/stdlib/src packages/stdlib/src
COPY packages/ui packages/ui
RUN bun run --cwd packages/ui build
COPY packages/cloud/src packages/cloud/src
COPY packages/editor/src/chart-schema.ts packages/editor/src/chart-locale.ts packages/editor/src/charts.ts packages/editor/src/
COPY packages/cloud/scripts/code-check*.ts packages/cloud/scripts/
RUN bun packages/cloud/scripts/code-check-stdlib.ts /app/code-stdlib
COPY apps/cloud/services/runner/src apps/cloud/services/runner/src
COPY apps/cloud/services/runner/scripts apps/cloud/services/runner/scripts
# workerd's JS launcher needs Node. Copy the pinned native binary directly instead.
RUN bun -e 'import binary from "./apps/cloud/services/runner/node_modules/workerd/lib/main.js"; await Bun.write("/app/workerd", Bun.file(binary));' \
    && chmod 755 /app/workerd && /app/workerd --version
RUN bun build apps/cloud/services/runner/src/index.ts --target=bun --outfile=/app/runner.js \
    && bun build apps/cloud/services/runner/scripts/code-test.ts --target=bun --outfile=/app/code-test.js \
    && bun build packages/cloud/scripts/code-check.ts --target=bun --outfile=/app/checker.js \
    && bun build packages/cloud/scripts/code-check-worker.ts --target=bun --external=@typescript/typescript6 --outfile=/app/check-worker.js \
    && bun build packages/cloud/scripts/code-check-analysis.ts --target=bun --external=@typescript/typescript6 --outfile=/app/check-analysis.js \
    && mkdir -p /runner-libs/node_modules/@typescript \
    && cp -RL packages/cloud/node_modules/@typescript/typescript6 /runner-libs/node_modules/@typescript/typescript6 \
    && bun -e 'import {cp} from "node:fs/promises"; import {dirname} from "node:path"; const shim = dirname(Bun.resolveSync("@typescript/typescript6/package.json", "/app/packages/cloud")); await cp(dirname(Bun.resolveSync("@typescript/old/package.json", shim)), "/runner-libs/node_modules/@typescript/old", {recursive:true});' \
    && bun -e 'import getExePath from "./packages/cloud/node_modules/typescript/lib/getExePath.js"; import {cp} from "node:fs/promises"; import {dirname} from "node:path"; await cp(dirname(getExePath()), "/app/compiler", {recursive:true});' \
    && chmod 755 /app/compiler/tsc

FROM ghcr.io/k2b-dev/mirror/oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS runtime
WORKDIR /app
COPY --from=build /app/runner.js /app/runner.js
COPY --from=build /app/code-test.js /app/code-test.js
COPY --from=build /app/checker.js /app/checker.js
COPY --from=build /app/check-worker.js /app/check-worker.js
COPY --from=build /app/check-analysis.js /app/check-analysis.js
COPY --from=build /app/code-stdlib /app/code-stdlib
COPY --from=build /app/compiler /app/compiler
COPY --from=build /runner-libs/node_modules/@typescript /app/node_modules/@typescript
COPY --from=build /app/job-isolate /app/job-isolate
COPY --from=build /app/checker-isolate /app/checker-isolate
COPY --from=build /app/workerd /app/workerd
COPY apps/cloud/services/runner/src/assets/host.js /app/assets/host.js
COPY apps/cloud/services/runner/src/assets/console.js /app/assets/console.js
COPY --from=build /app/runner-isolate /app/runner-isolate
COPY --from=build /app/runner-entrypoint /app/runner-entrypoint
RUN mkdir /run/runner-key && chmod 0700 /run/runner-key
# Entrypoint removes its startup-only DAC_OVERRIDE before exec of any command.
USER root
ENTRYPOINT ["/app/runner-entrypoint"]
CMD ["bun", "/app/runner.js"]

# CI exercises every native engine test in the same privilege envelope as production.
FROM build AS test-build
COPY apps/cloud/services/runner/test apps/cloud/services/runner/test
COPY apps/cloud/services/assistant/src/chat-code apps/cloud/services/assistant/src/chat-code
COPY packages/editor/src/charts.ts packages/editor/src/charts.ts
COPY packages/ui/src packages/ui/src
COPY packages/cloud/scripts/code-check-worker.ts packages/cloud/scripts/
RUN bun build packages/ui/src/charts.ts packages/ui/src/chart-inspection.ts --target=browser --outdir=packages/ui/dist/browser \
    && bun apps/cloud/services/runner/test/build-code-fixture.ts /app/test-kit-checked.json \
    && bun apps/cloud/services/runner/test/build-chat-fixture.ts /app/chat-fixture.json /app/chat-pieces-fixture.json /app/chat-csv-fixture.json \
    && bun build apps/cloud/services/runner/test/job-probe.ts --target=bun --outfile=/app/job-probe.js
COPY scripts/fixtures/app-key-fixtures.ts scripts/fixtures/app-key-fixtures.ts
RUN cc -O2 -Wall -Wextra -Werror apps/cloud/services/runner/test/isolation-probe.c -o /app/isolation-probe
RUN bun build apps/cloud/services/runner/test/engine.test.ts apps/cloud/services/runner/test/isolation.test.ts apps/cloud/services/runner/test/shutdown.test.ts apps/cloud/services/runner/test/entrypoint.test.ts --target=bun --outdir=/app/tests --external=bun:test

FROM runtime AS test
COPY --from=test-build /app/tests/ /app/
COPY --from=test-build /app/isolation-probe /app/isolation-probe
COPY --from=test-build /app/test-kit-checked.json /app/test-kit-checked.json
COPY --from=test-build /app/chat-fixture.json /app/chat-fixture.json
COPY --from=test-build /app/chat-pieces-fixture.json /app/chat-pieces-fixture.json
COPY --from=test-build /app/chat-csv-fixture.json /app/chat-csv-fixture.json
COPY --from=test-build /app/job-probe.js /app/job-probe.js
COPY apps/cloud/services/runner/test/fixed-clock.ts /app/fixed-clock.ts

# The default production target does not contain test fixtures.
FROM runtime AS production
