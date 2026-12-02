### Integration tests the runner never started

- **What happened:** `scripts/fixtures/sql-meter.integration.test.ts`, `database-activity.integration.test.ts` and `integration-migrations.test.ts` gate themselves on the test database. `bun run test --integration` never started them, and every ordinary run skipped them, so they never ran with their infrastructure. Nobody noticed, because a skipped gated test looks the same as one without a target.
- **Root cause:** The runner finds an integration file by the text `scripts/fixtures/test-infra` in its source. These files sit next to the gate and imported it as `./test-infra`.
- **Error class:** A test that gates itself on infrastructure but does not match the runner's discovery, so it is skipped in every run that has no target and is never started in the run that has one.
- **Guard:** The rule `integration-discovery` (`scripts/checks/integration-discovery.ts`) reports every test file that imports the gate by a path the runner's pattern does not match. It uses the runner's own `integrationImport`, so the two cannot drift apart.
