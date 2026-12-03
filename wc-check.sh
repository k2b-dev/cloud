#!/usr/bin/env bash
mv wc-check.sh /tmp/wt-c-gateway-ops-$$
bun wc-tiles.ts > /tmp/gh-t.out 2>&1; echo "tiles exit $?"; grep -aE "^WC|WC-ERROR|rror" /tmp/gh-t.out | head -12; mv wc-tiles.ts /tmp/gh-src-$$; mv wc-tiles /tmp/gh-png-$$
bunx biome check --write packages/gateway-ops/src > /tmp/wt-gateway-ops-b.out 2>&1; echo "biome write exit $?"; grep -E "Fixed" /tmp/wt-gateway-ops-b.out; mkdir -p /tmp/wt-fmt-$$ && cp -r --parents packages/gateway-ops/src /tmp/wt-fmt-$$/
bun run --cwd packages/gateway-ops typecheck > /tmp/wt-gateway-ops-tc.out 2>&1; echo "gateway-ops typecheck exit $?"; grep "error TS" /tmp/wt-gateway-ops-tc.out | head -8
env -u CLOUD_TEST_DATABASE_URL -u CLOUD_TEST_NATS_SERVERS -u CLOUD_TEST_VALKEY_URL -u CLOUD_TEST_FILEGATE_URL -u CLOUD_TEST_GOTENBERG_URL -u CLOUD_TEST_RSQL_URL bun run test --filter packages/gateway-ops > /tmp/wt-gateway-ops-pkg.out 2>&1; echo "gateway-ops package tests exit $?"; grep -aE "^\(fail\)|^error:" -A8 /tmp/wt-gateway-ops-pkg.out | head -40; grep -aE "^ *[0-9]+ (pass|fail|skip)$|Failed test suites" /tmp/wt-gateway-ops-pkg.out | tail -12
bun test tests/dashboard-legacy-boards.test.ts packages/cloud/src/_internal/registry.test.ts > /tmp/wt-gateway-ops-u.out 2>&1; echo "board tests exit $?"; tail -3 /tmp/wt-gateway-ops-u.out
bun run test --integration --filter packages/gateway-ops > /tmp/wt-gateway-ops-int.out 2>&1; echo "gateway-ops integration exit $?"; grep -aE "^\(fail\)|^error:|widget-timing [a-z]" -A4 /tmp/wt-gateway-ops-int.out | head -40; grep -aE "^ *[0-9]+ (pass|fail|skip)$|Failed test suites" /tmp/wt-gateway-ops-int.out | tail -8
bun run --cwd docs-site check:docs > /tmp/wt-gateway-ops-docs.out 2>&1; echo "docs exit $?"
bun scripts/check.ts biome boundaries cycles localization capability-presentation capability-manifest-size test-short-ids test-clock skills island-bundles > /tmp/wt-gateway-ops-rules.out 2>&1; echo "rules exit $?"; grep -E "^(ok|FAIL)|^  - " /tmp/wt-gateway-ops-rules.out
mv /tmp/wt-fmt-$$ wc-fmt
mv /tmp/gh-png-$$ wc-tiles
