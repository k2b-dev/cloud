# Run all Grids tests

## Full verification

From the repository root:

```bash
bun run --cwd apps/cloud/services/grids test:all
```

Use the Bun version in the root `packageManager` field. The command needs local
PostgreSQL with permission to create databases, NATS with JetStream, Valkey,
Gotenberg, rsql and a dedicated S3 bucket. Set the test variables explicitly.

- `CLOUD_TEST_DATABASE_URL` for a PostgreSQL database ending in `_test`
- `CLOUD_TEST_VALKEY_URL` for Valkey
- `CLOUD_TEST_NATS_SERVERS` for NATS (for example `nats://127.0.0.1:4222`)
- `CLOUD_TEST_NATS_CREDS_FILE` for the NATS test identity on the development
  broker (the absolute path of `.local/nats/test.creds` in the checkout that
  runs the development stack)
- `CLOUD_TEST_GOTENBERG_URL` for Gotenberg (for example `http://localhost:3001`)
- `CLOUD_TEST_RSQL_URL` and `RSQL_API_TOKEN` for rsql 1.2.1 or later, which the
  engine's integration suites use (`src/engine/engine.integration.test.ts`)
- `CLOUD_TEST_S3_ENDPOINT` and `CLOUD_TEST_S3_BUCKET` for a local bucket ending in
  `-test`, together with `CLOUD_TEST_S3_ACCESS_KEY_ID`, `CLOUD_TEST_S3_SECRET_ACCESS_KEY`
  and `CLOUD_TEST_S3_REGION` from the
  [integration test setup](../../../docs/docs/en/contributing/testing-integration.md)

The runner rejects remote PostgreSQL, NATS, Gotenberg and S3 URLs. It checks service
readiness and bucket access before creating the test database. Missing
infrastructure fails verification.

Use dedicated test services when the development stack is busy. CI supplies its
own services and uses the same PostgreSQL limit of 300 connections as the
repository's Compose files. Separate test databases do not isolate connection
capacity from other applications using the same PostgreSQL instance.

The runner creates a temporary database, migrates it, and seeds a synthetic user.
It never runs tests against the database named in `CLOUD_TEST_DATABASE_URL`. It removes its
temporary database after success or failure. Sync tests use disposable namespaces.

Every phase must pass without skipped tests. Every Grids test file runs in
exactly one phase. The runner finds test files as `bun run test` does. Files that
need a process of their own (page routes with a real session, file sweeps,
transfers and destructive operations) are listed by name in
`scripts/verification-phases.ts`. CI puts table, record, transfer and trash flows on the first job
in `browser-data`. The first job also runs `browser-navigation` in its own
process so page modules use the navigation harness’s island registry. The
second job runs the other workspace tests in `browser-workspace`. The third
job runs the file and destruction tests and `database-and-standard`.
The runner and the fast `bun test` subset both fail when a file would
run in no phase or in more than one.

Each phase retains JUnit and complete process logs, including module-load errors.
The printed `grids-verification-*` directory also records the commit, dirty state,
lockfile hash and runtime versions in `environment.json`. Set
`GRIDS_VERIFY_REPORTS_DIR` to choose the parent directory. Reports remain after
success or failure.

## Release gate

The `Grids certification` workflow runs the same command and an unfiltered Grids
typecheck on pull requests affecting Grids or its shared dependencies. It retains
reports and logs as a workflow artifact. The full runner rejects skipped tests.

The Docker workflow calls certification from the same commit whenever its image
selection contains Grids. No image in that selection is published unless
certification succeeds. A failed, cancelled or unexpectedly skipped certification
blocks that release. Releases selecting only other applications do not run it.

`bun test` without `CLOUD_TEST_*` is the fast subset, not proof that integrations
pass. With `CLOUD_TEST_DATABASE_URL` set, `bun test` uses that database directly;
its name must end in `_test`.
