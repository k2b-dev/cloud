import { expect, test } from "bun:test";
import { workspaceRoot } from "../workspace";
import { cleanupTimeoutFindings, rule } from "./ci-cleanup-timeouts";

test("current workflows bound every always() and failure() step", async () => {
  expect(await rule.run({ workspaceRoot, fix: false, flags: new Set() })).toEqual([]);
});

test("a job timeout and continue-on-error do not bound an individual cleanup step", () => {
  expect(
    cleanupTimeoutFindings(`
jobs:
  integration:
    timeout-minutes: 30
    steps:
      - name: Remove containers
        if: always()
        continue-on-error: true
        run: docker rm --force postgres
      - if: failure()
        uses: actions/upload-artifact@example
`),
  ).toEqual([
    "integration: step 1 (Remove containers) with always() or failure() needs timeout-minutes",
    "integration: step 2 with always() or failure() needs timeout-minutes",
  ]);
});

test("compound, wrapped and folded status conditions still need a step timeout", () => {
  expect(
    cleanupTimeoutFindings(`
jobs:
  browser:
    steps:
      - if: always() && matrix.browser == 'webkit'
        run: docker rm --force playwright
      - if: \${{ failure() && github.event_name == 'pull_request' }}
        run: docker logs --tail 200 playwright
      - if: >-
          failure () ||
          cancelled()
        run: echo diagnostics
`),
  ).toHaveLength(3);
});

test("step timeouts satisfy the rule; job conditions, shell text and comments are not step conditions", () => {
  expect(
    cleanupTimeoutFindings(`
jobs:
  gate:
    if: always()
    steps:
      - run: |
          echo 'if: failure()'
          echo 'timeout-minutes: 1'
  reusable:
    if: failure()
    uses: ./.github/workflows/other.yml
  integration:
    steps:
      # if: always()
      - if: false
        run: echo skip
      - if: success()
        run: echo test
      - if: always()
        timeout-minutes: 1
        run: docker rm --force postgres
      - if: failure()
        timeout-minutes: 1
        uses: actions/upload-artifact@example
`),
  ).toEqual([]);
});

test("a missing or non-positive step timeout cannot silently pass", () => {
  for (const value of ["null", "0", "-1"]) {
    expect(cleanupTimeoutFindings(`jobs: { integration: { steps: [{ if: always(), timeout-minutes: ${value} }] } }`)).toHaveLength(1);
  }
});
