---
title: Integration testing
navTitle: Integration testing
section: Contributing
order: 1308
description: Run isolated integration suites with explicit test infrastructure and bounded fixtures.
tags: [contributing, testing, ci]
updated: 2026-12-26
---

# Integration testing

Continue from [Testing](/en/docs/contributing/testing).

## Run integration tests

Disposable PostgreSQL containers in CI, nightly, release smoke checks, and the local
`compose.sync-test.yml` and `compose.scale-test.yml` fixtures in `scripts/fixtures` keep their data on
a tmpfs capped at 4 GiB, with `fsync`, `synchronous_commit`, and
`full_page_writes` disabled. Their data is lost when the container stops; they
do not exercise crash durability. These settings reduce storage work during
tests but do not establish the cause of sporadic slow statements. CI
samples the whole cluster's tmpfs usage every 30 seconds during integration tests,
including WAL, to check capacity. Keep these settings confined to disposable
containers: a test database name does not make a shared development server
safe to reconfigure.

Integration tests gate themselves on `CLOUD_TEST_*` variables through
`scripts/fixtures/test-infra.ts`, which is loaded as a `bun test` preload. Set only
the targets that the suite you run needs:

| Variable | Example |
| --- | --- |
| `CLOUD_TEST_DATABASE_URL` | `postgres://postgres:postgres@127.0.0.1:5432/cloud_{checkout}_test` |
| `CLOUD_TEST_NATS_SERVERS` | `nats://127.0.0.1:4222` |
| `CLOUD_TEST_NATS_CREDS_FILE` | `/path/to/cloud/.local/nats/test.creds` (absolute path) |
| `CLOUD_TEST_VALKEY_URL` | `redis://127.0.0.1:6380` (no database index) |
| `CLOUD_TEST_FILEGATE_URL` | `http://127.0.0.1:4000` |
| `CLOUD_TEST_GOTENBERG_URL` | `http://127.0.0.1:3001` |
| `CLOUD_TEST_JMAP_URL` | `http://admin:cloud_jmap_test@127.0.0.1:8080` (dedicated test server) |
| `CLOUD_TEST_CLICKHOUSE_URL` | `http://cloud_ci:cloud_ci@127.0.0.1:8123` (test admin URL) |
| `CLOUD_TEST_RSQL_URL` | `http://127.0.0.1:8081` |
| `CLOUD_TEST_S3_ENDPOINT` | `http://127.0.0.1:3900` |
| `CLOUD_TEST_S3_BUCKET` | `cloud-test` (must end in `-test`) |
| `CLOUD_TEST_S3_ACCESS_KEY_ID` | Test-only S3 access key |
| `CLOUD_TEST_S3_SECRET_ACCESS_KEY` | Test-only S3 secret key |
| `CLOUD_TEST_S3_REGION` | `garage` |

The object-store suite uses a disposable Garage 2.3 instance. Start only that
fixture with `docker compose -f scripts/fixtures/compose.test-s3.yml up -d --wait`; its Compose
file declares the test-only key, secret, bucket, and loopback port. Export those
values as the five `CLOUD_TEST_S3_*` entries above, then run
`bun run test --integration --filter object-store`. Stop it with
`docker compose -f scripts/fixtures/compose.test-s3.yml down --volumes`. CI and nightly do this
automatically. Missing S3 configuration skips the suite; an endpoint with
missing credentials, region, a bucket without the `-test` suffix, or unusable
storage fails. The suite also needs the database and Valkey test targets. It
writes these connection values directly to the encrypted Core settings and
restores them afterward; production S3 environment variables do not exist.

The ports are the development stack's defaults. If you moved them with
`CLOUD_DEV_POSTGRES_PORT`, `CLOUD_DEV_TEST_VALKEY_PORT`, `CLOUD_DEV_NATS_PORT`, or `CLOUD_DEV_CLICKHOUSE_PORT`
([Change host ports](/en/docs/operations/monorepo-development#change-host-ports)),
use the same ports here.

A suite runs when its variables are present and fails loudly when the target
is unreachable. When a variable is absent, the suite is skipped and the
matching runtime variables (`NATS_SERVERS`, `GOTENBERG_URL`, and so on) are
removed, because unset is the off switch for those clients. `DATABASE_URL` and
`REDIS_URL` instead point at a closed loopback port
(`postgres://127.0.0.1:1/unset`, `redis://127.0.0.1:1`): Bun's default `sql`
and `redis` handles would otherwise dial `localhost`, so an ungated test that
reaches for them fails with a connection error instead of touching the stack
configured in `.env`.

`CLOUD_TEST_JMAP_URL` includes URL-encoded Basic Auth credentials in the form
`http://admin:<password>@127.0.0.1:<port>`. It has no runtime alias. The gate
checks `/jmap/session` within three seconds; an unset target skips JMAP suites,
and a configured but unusable target fails. Use a dedicated test server: the
fixture imports and deletes mail.

Start the same Stalwart 1.0.0 server locally with:

```bash
docker run --detach --name cloud-test-stalwart --publish 127.0.0.1:8080:8080 \
  --env STALWART_RECOVERY_ADMIN=admin:cloud_jmap_test \
  stalwartlabs/stalwart:v1.0.0@sha256:baafeacd6cbde77acdd94af49972d41c6709e54a376df48e18a9fe3f445eb3d5
```

Without a configuration file, Stalwart starts in setup mode. The recovery admin
can read and write mail immediately, and data lives in memory. Sending mail
needs a configured domain and account and is not covered here. Only HTTP on
port 8080 listens. Startup can take 60 seconds while the web admin download
times out; wait until `curl --silent --output /dev/null --write-out '%{http_code}'
http://127.0.0.1:8080/jmap/session` returns `200`, then run:

```bash
CLOUD_TEST_JMAP_URL=http://admin:cloud_jmap_test@127.0.0.1:8080 \
  bun run test --integration --filter stalwart
```

The fixture checks the authenticated session and Inbox, uploads and imports a
fictional message, finds it through `Email/changes`, then deletes it.
The Mail suite `jmap-stalwart-emails.integration.test.ts` checks production
email reading and mapping against the CI Stalwart server. Stop the server and
remove its anonymous volumes with
`docker rm --force --volumes cloud-test-stalwart`.

`CLOUD_TEST_CLICKHOUSE_URL` is an **admin URL**, including URL-encoded userinfo,
for example `http://cloud_ci:cloud_ci@127.0.0.1:8123` for the throwaway CI service.
It has no runtime alias: Pulse gets its store connection from app settings.
The gate checks `/ping` within three seconds. An unset target skips ClickHouse
suites; a configured but unusable target fails loudly. Diagnostics redact URL
passwords for every infrastructure kind.

ClickHouse tests use one `pulsetest_<8 hex>_` prefix per process. Generated
setup SQL grants the service user only that database wildcard. When loaded with
a configured target, `scripts/fixtures/test-clickhouse.ts` registers its own
`afterAll` hook to remove exactly that prefix's databases, users, settings
profiles, roles, quotas and row policies. Cleanup validates the prefix
before dropping anything and leaves objects outside it alone. Use a dedicated
test instance: checks deliberately probe instance-wide admin privileges and
create temporary users. CI and nightly provide ClickHouse 26.9.19.9 for these
suites. See [development setup](/en/docs/operations/monorepo-development#connect-pulse-to-development-clickhouse)
for local credentials. Installation tests in `pulse/src/migrate.integration.test.ts`
keep their own disposable Postgres database and run in the integration runner's
one-file process, as the previous schema test did.

Run integration tests through `bun run test`: the infrastructure preload selects
the explicit targets and initializes the platform's native SQL and Redis clients.
For a direct single-file run, use `BUN_OPTIONS=--no-env-file` and the same
`CLOUD_TEST_*` targets. `tests/integration/test-infra-redis-binding.integration.test.ts`
proves that the platform Redis client reaches the explicit Valkey target.

`bun run test` keeps the checkout's `.env` away from tests. The file
configures the development stack, for example `APP_URL` for a stack served
under another address, and its values would replace the defaults the tests
expect: the OAuth issuer would become the stack's public address. The runner
therefore starts itself with `--no-env-file` and hands the flag to every test
process through `BUN_OPTIONS`, which a Bun process started by a test inherits
with the rest of the environment. Tests see the same configuration as in CI
and in worktrees, which have no `.env`; variables you export in the shell
still reach them.

Package scripts receive the fixture preload through the same `BUN_OPTIONS`,
so a Bun process that such a test starts maps the `CLOUD_TEST_*` targets
again. Give that process another database through `CLOUD_TEST_DATABASE_URL`,
not only `DATABASE_URL`. A `DATABASE_URL` that names the test database with
its own `application_name` stays unchanged, so a test can find the sessions
of the process it started. To run a production script with exactly the
variables an operator would set, pass that environment without
`...process.env` and start the script with `--no-env-file`.

A direct `bun test` loads the dotenv files of its working directory. With a
`CLOUD_TEST_*` variable set, the fixture refuses such a process when a file
like `.env` exists there. Start a direct run from that directory with
`BUN_OPTIONS=--no-env-file bun test …`: unlike `bun --no-env-file test`, the
variable also reaches the Bun processes that tests and package scripts start.

Use `{checkout}` in the database name to give each worktree its own test
database. It expands to the checkout directory's name in lowercase, with
non-alphanumeric characters replaced by underscores, repeated underscores
collapsed, and leading and trailing underscores removed. The slug is shortened
so the full PostgreSQL database name fits within 63 bytes. For example,
`cloud_{checkout}_test` becomes `cloud_fix_cache_test` in a checkout named
`fix-cache`. A URL without the token keeps its existing database name.

The expanded database name must end in `_test`. Integration tests create and
delete rows; the fixture refuses any other name. Never point them at the
development database. `bun run test --integration` connects to the `postgres`
maintenance database on the same server and creates the target database if
missing, before probing it and running migrations. The configured PostgreSQL
role needs permission to create databases for templates and private fixtures,
even when the shared target already exists.

Use the token when running tests from several worktrees: migrations are
forward-only, so sharing a database lets one branch's schema changes leak into
another branch's tests. Every suite in a checkout shares its target database,
and it keeps what earlier runs left behind. A test that asserts on a
database-wide listing with a limit, such as
the oldest candidates of a background job, runs in a private database from
`useMigratedDatabase()` in `scripts/fixtures/test-infra`. Call `drop()` in
`afterAll` or `finally`.

Bun runs a top-level `afterAll` or `beforeAll` hook even when every test in
the file is skipped. Without `CLOUD_TEST_*` the platform `sql` is not started,
so a top-level hook that closes or queries it fails with "sql used before
platform start", and the run shows a failure that names no test. Guard such
a hook on the gated database (`if (!database) return;`) or put it inside a
gated suite. The `test-hook-sql` check rejects a top-level hook that uses the
platform `sql` before a guard.

Suites whose fixtures leave outbox work after cleanup use a private migrated database.
Deleting fixture records can enqueue more rows through triggers, even after
the suite has cleaned its application outbox. Those rows otherwise remain for
later suites and delay their dispatchers. Select the private database before
importing `authorization-preload` or a fixture that imports it, then register
`drop()` in `afterAll` immediately. When checking isolation, count shared outbox
rows after all cleanup hooks have finished.

The bootstrap also prepares an immutable PostgreSQL template with Core and
**every application's migrations**, using the same migration entry point as
the shared target. `createMigratedDatabase()` clones it without binding Bun's
default SQL client; `useMigratedDatabase()` also binds that client before its
first query. Mail's integration preload uses the clone before loading its
runtime. Ordinary file setup must not replay Core setup after cloning.
`createDisposableDatabase()` and `useFreshDatabase()` still create empty
databases for schema migration tests and suites that build stand-in tables.

Bun cannot stop the body of a test that timed out: its statements keep
running, or its transaction keeps holding locks, and every later hook would
wait on them. In a private database that the process owns, nothing else runs,
so after each test the fixture ends that leftover work: a statement still
running for more than 250 ms is cancelled, and a transaction left open is
ended. Termination waits for the backend to exit and release its locks, within
the fixture's own five-second deadline shared across all ended transactions.
The eight-transaction regression measured about 1.2 seconds on the test VM.
The cleanup hook allows ten seconds, so the fixture can report its own timeout
before Bun's hook watchdog expires. If a backend does not exit, cleanup fails
rather than reporting it ended. Termination and its failure recheck match both
the PID and the owned database; a stale PID belonging to another database is ignored.
Ordinary cleanup with no leftover work adds no wait. It logs each with its
statement and blocking processes, so the report also names what held the
timed-out test. `useFreshDatabase()` and
`useMigratedDatabase()` mark their database as owned; a preload that binds
its own private database calls `ownTestDatabase(name)`, as Filesv2's does.
The shared test database is never touched this way, because other processes
may use it at the same time.

With a database target configured, the preload observes test and per-test hook
callbacks before they are registered, including parameterized tests. If the
guard cancels or terminates work after a callback timed out, its late database
rejection is reported as a guard warning instead of an unhandled error between
tests. The original timeout still fails. SQL errors and cancellation during a
running callback still fail normally. Private-database suites run serially;
concurrent tests must not share a database that the guard owns.
`tests/integration/test-infra-cancellation.integration.test.ts` checks active
statements, timed-out hooks, idle transactions, and recovery of the next test.

Templates are keyed by a content hash of workspace runtime sources and assets,
the lockfile, workspace definition, and migration fixture code. Runtime inputs
are hashed conservatively because migrations import shared helpers and assets;
ordinary `*.test.*`, `*.spec.*`, and `*.test-fixture.*` edits do not invalidate
them. Other runtime-adjacent fixtures are included conservatively. A PostgreSQL
session advisory lock serializes builders across processes and shards. A template is published only
after migrations finish and its connections close, and then refuses direct
connections. An interrupted build is replaced by the next builder. Existing
clones keep their schema when sources change. The runner holds a shared advisory
lease until all its files finish, and each file holds its own lease. The last
user drops the template; the next run also removes marked templates and builds
whose processes died without releasing them. Cleanup takes exclusive advisory
locks and skips active runs and builders. Templates are never cloned from the
configured target's test data.

Run through `bun run test --integration` to keep a cold template build outside
the file's 30 s hook budget. The runner hashes sources once and forwards that
identity to its children; file hooks only acquire a lease and clone the database.
A direct file run without that runner may need to build the template first.
No timeout extension is needed. The fixture regression in
`tests/integration/test-database-template.integration.test.ts` checks that a
migrated private database is ready within three seconds, builders serialize,
and a migration source edit produces a new template.

Each integration file must declare the settings its requests and assertions
need. For example, call `useTestSettings({ "app.url": "http://localhost:3000" })`
from `@k2b/cloud/services/settings/settings.test-fixture` inside the gated
suite. It restores stored values and removes previously absent rows after the
suite, invalidating the Valkey and identity configuration caches. A suite that
chooses values during setup, such as a temporary server's URL, calls
`preserveTestSettings(keys)` before registering its setup hooks. Include every
shared setting the suite changes; a fresh process does not reset the database
or Valkey between files.

The same rule holds for NATS. The development broker keeps the application
streams in the `DEV` account, which accepts connections without credentials,
and bounds tests in the `TEST` account
([Configure local NATS accounts](/en/docs/operations/monorepo-development#configure-local-nats-accounts)).
`CLOUD_TEST_NATS_CREDS_FILE` names the `.creds` file of the test identity,
`.local/nats/test.creds` in the checkout that runs the stack, also when the
tests run from a worktree. It becomes the runtime `NATS_CREDS_FILE`; tests
never use one from the environment or `.env`.
Tests that open their own connection use `connectTestNats()` from
`scripts/fixtures/test-infra`; `bun run check` fails when test code connects
without credentials. Both `connectTestNats()` and the fixture's NATS check
refuse a connection that lands in `DEV`. A broker without accounts, like the
one in CI, needs no credentials file.

Valkey separates tests from the stack by instance. Cache keys such as
`settings:<key>` carry no namespace, so a shared Valkey would hand the running
stack's cached settings to the tests and the tests' values to the stack. The development
stack therefore runs a second Valkey only for tests on port `6380`; the one on
`6379` belongs to the applications. A database index is no way out, because
the fixture refuses one. In CI, the gate's Valkey serves only the tests, so it
stays on `6379`. Within the test Valkey, `scripts/fixtures/test-valkey.ts` leases
each test process a numbered database of its own for as long as it lives and
empties it only right after the lease; when all are leased, the process shares
database 0 without emptying it. The platform's clients and `requireInfraUrl("valkey")` use it, and a
process a test starts inherits it, so test files never share cache keys (#4629).

```bash
CLOUD_TEST_DATABASE_URL='postgres://postgres:postgres@127.0.0.1:5432/cloud_{checkout}_test' \
CLOUD_TEST_NATS_SERVERS=nats://127.0.0.1:4222 \
CLOUD_TEST_NATS_CREDS_FILE=/path/to/cloud/.local/nats/test.creds \
CLOUD_TEST_VALKEY_URL=redis://127.0.0.1:6380 \
bun run test --integration
```

`--integration` first prepares the test database by running Core setup and every application migration (idempotent, a few seconds), then runs only the integration files, one fresh global per file. `--shard <n>/<total>` splits
the suites across parallel jobs, balanced by measured suite time, which is how
the gate runs them. `--max-minutes <m>` fails a run that takes longer than m
minutes. `--exclude <name>` leaves out suites whose name or path matches, and
`--filter <name>` keeps only those. Repeat `--filter` to run suites matching
any of the given names or workspace paths, each suite once. A filter that
matches no suite of the selected kind fails the run before the first test, and
the message names it and the closest names that exist. Without `--integration`
or `--browser`, a filter names a package or folder, not a test file:

```bash
bun run test --filter apps/cloud/services/core --filter packages/cloud
```

`--exclude` removes matches from that union before sharding. Run
`bun run test --help` for all runner options.

Suites that exercise sessions, tokens, or access against a real Core identity
authority additionally import `scripts/fixtures/authorization-preload` right
after the gate; it starts the authority only when database and NATS targets are
configured. Bun runs file-level `afterAll` hooks in the order they were
registered, so the preload's teardown, which stops the authority and the process
Sync, runs before the file's own file-level `afterAll`. Put teardown that still
needs either, such as stopping a live outbox, in an `afterAll` inside the
suite's `describe`; Bun runs it when the suite ends.

A new integration test needs no configuration of its own: import the appropriate
suite gate from `scripts/fixtures/test-infra.ts`, use the resolved runtime
variables, and conventionally name the file `*.integration.test.ts`. The shared
gate import makes the file discoverable; the filename alone does not.

bun:test does not stop a timed-out test body. An integration test ends the
work it starts: teardown cancels and awaits every sync, job, or loop the test
started before it restores shared stand-ins. A stand-in shared by several
tests routes calls to the test that owns them and rejects calls from an ended
test; see `apps/cloud/services/mail/src/service/remote-changes-fixture.ts`.

Keep a test that needs one of these targets out of the Playwright suites
(`*.browser.test.ts`): the nightly browser job sets no `CLOUD_TEST_*`
variables, so the test would only ever be skipped there.

When a package has a `test:integration` script, `bun run test --integration`
runs that script instead of the package's integration files, so the script
must run every one of them through discovery rather than a hand-written file
list. The `integration-discovery` check rejects package scripts that name
individual `*.integration.test.*` files and substring filters such as
`health.integration` or `health.integration.test`. Packages that need no
special setup, including Gateway Ops, use the root runner directly with
`bun run test --integration --filter apps/cloud/services/gateway-ops`.

A package whose script also accepts one of its files can add a
`test:integration:list` script that prints the files without starting
infrastructure. The root runner then runs each listed file as a suite of its
own, `bun run test:integration <file>`, so CI shards balance the package by
measured file times instead of carrying it as one block.

Mail's entry point reuses the root runner's infrastructure-gate discovery,
including gated files without an `.integration` suffix. It also retains the
explicitly opted-in large-mailbox performance and IMAP connector suites. All
selected files run with `--isolate`, so the Mail preload gives each file its own
database clone and Sync runtime;
unit and browser files run through the normal test jobs instead. Inspect the
selection without starting infrastructure with
`bun run --cwd apps/cloud/services/mail test:integration:list`; run one file with
`bun run --cwd apps/cloud/services/mail test:integration src/service/sent-projection.integration.test.ts`.
The root runner runs Mail this way, one file per suite.

Mail's `jmap-stalwart.integration.test.ts` runs in the gate against the CI
Stalwart server to verify Session handling and folder discovery.
The opt-in suite remains available for other real JMAP servers.

Mail also has a read-only JMAP conformance suite at
`apps/cloud/services/mail/src/service/connectors/jmap-conformance.integration.test.ts`.
It is skipped unless `MAIL_JMAP_CONFORMANCE_CONFIG` points to a private JSON
file with `origin` (a public HTTPS origin), `username` and `password`.
It verifies the primary Mail account and reads all folders, including their
roles and rights. It does not create, change or send messages. Keep the file
outside Git and restrict its permissions. Run the suite explicitly against a
test account; normal tests use an in-process server and no real credentials.

```bash
MAIL_JMAP_CONFORMANCE_CONFIG=/path/to/private-jmap-config.json \
  bun run --cwd apps/cloud/services/mail test:integration src/service/connectors/jmap-conformance.integration.test.ts
```


### Sync namespaces on the test broker

Integration tests share one NATS JetStream account, locally the `TEST`
account of the development broker, and @k2b/sync keeps them apart only by
namespace. JetStream reserves the full size of every stream against the
account, 1 GiB per topic, job, and dead-letter stream by default, so each
namespace a test leaves behind blocks 1.5 to 2 GiB of the account's limit. The
fixture therefore cleans up after every test process:

- Each test process gets its own namespace, `test-<8 hex digits>`, as
  `SYNC_NAMESPACE`. It replaces any value from the environment or `.env`.
- A test that creates its own Sync instance takes its namespace from
  `testSyncNamespace("<label>")`, exported by `scripts/fixtures/test-infra`.
  The name is derived from the process namespace, so the test needs no
  cleanup code of its own. `bun run check` fails when test code passes
  `createSync` any other namespace.
- When the process's tests are done, passed or failed, the fixture deletes
  the streams of the process namespace and of every namespace derived from it.
  A delete that the broker answers too late does not fail the file, as long as
  the broker still answers: the log names the stream, and one that stayed waits
  for the sweep below. A refused delete and a silent broker fail.
- A killed or timed-out process never reaches that cleanup. `bun run test`
  therefore first deletes every test namespace whose streams were all created
  more than an hour ago, longer than any test process runs.

The cleanup waits for all test files of a process only when Bun loads the
fixture as a preload: under `bun run test`, and under a direct `bun test`
started from the repository root or from a package whose `bunfig.toml`
preloads the fixture, like Grids. A direct `bun test` from another package
directory loads the fixture inside its first test file. The cleanup then runs
before that file's own `afterAll` hooks and misses every later file, so what
those files leave waits for the sweep of a later `bun run test`.

The cleanup selects streams only by their `sync.namespace` metadata and never
touches a namespace that does not start with `test-`, such as `dev`. Do not
give an installation that uses the test broker a `test-` namespace.

Before a test updates, purges, or deletes a stream, it takes the name of the
stream from `resources()` of its own Sync instance, or compares
`sync.namespace` as well as `sync.id`. The `sync.id` is the same in every test
process, so a search for it alone can find the stream of a suite that runs at
the same time.

A preload that keeps a Sync instance running until its own `afterAll`, like
Mail's, uses a separate `test-` namespace and deletes it after draining: the
fixture's cleanup runs first, while that instance is still live.

### Caller addresses and rate limits

Per-IP rate limits count in the shared test Valkey, across every test file,
test process, and concurrent run. A fixed address or a small pool lets
unrelated tests spend each other's budget, so a route that allows one request
per minute answers 429 at random. `rateLimit()` counts a request by user only
when it carries a Cloud session. Every other request, whether anonymous or
authenticated with an API key, an OAuth access token, or a test's stand-in
bearer token, counts by address. Without `x-forwarded-for`, that is the address
`unknown`, which every such request shares.

Give each caller its own address, for example from `uniqueCallerAddress()` in
`scripts/fixtures/caller-address`, a fresh address in the IPv6 documentation
range `2001:db8::/32`. Reuse one address only when the test exercises the
limit itself.

An address does not help a signed-in person. All tests of a suite that share one
person also share the limit of that person, 60 requests per second by default, so a
fast machine can answer 429 in the test after a busy one. Raise the limit for such a
suite with `useTestSettings({ "security.rate_limit_per_second": 1000 })`.

### Fixture short IDs

Raw fixture inserts bypass the service's collision retry. Take short IDs from
`testShortId()` in `scripts/fixtures/test-short-id`, passing the column's
length when it differs from the default six characters. Its counter is
deterministic per process; the `o` mark never appears in `readableId()` output,
so fixture IDs stay apart from service-generated IDs.

Never cut a random UUID or `Math.random()` to short-ID length: the small space
repeats and fails a unique index at random. Truncated SQL hashes such as
`substr(md5(seed || row_id), 1, 6)` have the same collision risk, even with
distinct inputs. The `test-short-ids` rule flags both forms, including SQL
hash inputs split across template interpolations.

### Statement budgets for hot paths

A path that runs per message, keystroke, delivery, or ordinary request gets
a test that pins its number of SQL statements (DATA-13). `meterSql()` from
`scripts/fixtures/sql-meter` puts a loopback proxy in front of the test
database and rebinds the platform's `sql` handle through it. `during(run)`
returns the statements the process ran while `run` was pending, as SQL text
without parameters:

```ts
const meter = await meterSql();
try {
  const statements = await meter.during(() => editTenTimes());
  expect({ perEdit: statements.length / 10, statements }).toEqual({ perEdit: 0, statements: expect.any(Array) });
} finally {
  await meter.close();
}
```

A test file can open and close any number of meters, also overlapping ones.
The proxy stays for the whole process, and the last `close()` binds the
handle to the database directly again. A pool that a module creates while a
meter is open keeps the proxy and still works after `close()`.

The meter drains earlier asynchronous logger writes before opening a window
or rebinding the pool. Logger writes started by the measured operation drain
before the window closes and count toward its SQL cost. It does not filter
logging statements or pause other background work.

Warm the caches with one event before the measured window. Keep the window to
the events under test, because timers that fire inside it count too. Settings
and other cache-aside reads live in the Valkey that every integration file of a
run shares, so another file's write can empty the cache inside your window:
count such cache fills separately (or leave them out of the pin) and prove in
their own test that a cold cache adds only those reads. Pin the
number you measured, and name the issue when it is above the target. For a batch,
also assert that every item was processed: a run that stops early needs few
statements too. Reads that run at the same time arrive in any order, so compare
them as a sorted list that keeps duplicates. A fix lowers the number in the
same pull request. Current budgets:
`packages/cloud/src/server/middleware/request-budget.integration.test.ts`
(2 per signed-in request) and
`apps/cloud/services/notebooks/src/ws-edit-budget.integration.test.ts` (8 per edit, target 0).

### Transactions and the connection pool

A transaction holds one connection. A query inside it that uses the global
`sql` asks the pool for a second one (DATA-03). When the pool is full, a
background job can wait for it forever, and a request fails after its time limit.
With free connections nobody notices.
`bindTransactionPoolGuard()` from `scripts/fixtures/transaction-pool-guard`
refuses such a query at once with `TRANSACTION_POOL_GUARD`, whatever the size of
the pool. Mail binds it in its integration preload, together with
`afterEach(expectNoSecondPoolConnection)`, which fails the test also when the
code catches the error.

Fix the code by passing `tx` to the helper. For a setting, use
`{ cacheMissDb: tx }`. A test that holds a transaction as one person and calls
the service as another one wraps that call in `asAnotherRequest()`.

The guard sees only the paths that a test runs. It does not cover a pool that
code creates with `createSql()`.

### Denied requests, shared rules, and upgrades

- **Denied requests:** send the denied request to a target that exists. A request
  for a missing target is refused as well, so it does not show that the permission
  check works.
- **Shared rules:** when you change a rule that several callers use, such as an
  access policy, test each caller: page, API, capability, background job, and CLI.
  Other workspaces can hold some of these tests.
- **Upgrades:** run a migration on a database that already holds rows, with work
  still in the queue. An empty database does not show whether existing data
  survives.
