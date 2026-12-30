# Mail scripts

- `browser-smoke.ts` — Playwright regression smoke against a running loopback stack (seeds a mailbox through the persistence boundary): `bun apps/cloud/services/mail/scripts/browser-smoke.ts --base-url http://localhost:3000`; use `--app-url` when the public origin differs.

Integration suites are gated by environment: `bun run --cwd apps/cloud/services/mail test:integration` runs them with the integration preload; the connector conformance suite runs with `bun test apps/cloud/services/mail/src/service/connectors/connector-conformance.integration.test.ts` from the repository root.

Run each large-mailbox measurement with the Mail integration preload so the fixture and its statistics leave with the private database. From the repository root, export the `CLOUD_TEST_*` targets for PostgreSQL, NATS, and Valkey and run the suites separately.

```sh
(
  set -e
  export MAIL_PERFORMANCE_TESTS=1 MAIL_PERFORMANCE_MESSAGE_COUNT=100000
  for suite in performance view-counts focus-performance view-count-cache-large; do
    bun run --cwd apps/cloud/services/mail test:integration "src/service/$suite.integration.test.ts" --timeout 600000
  done
)
```

Without `MAIL_PERFORMANCE_TESTS=1`, the performance suite is skipped, and the view counts and Focus suites run with 25,000 messages as part of the integration suites; the Focus suite spreads them over four mailboxes. At that size PostgreSQL would compile the counts and the Focus reads with JIT inlining and optimization, so both suites fail if a read stops turning JIT off; smaller values of `MAIL_PERFORMANCE_MESSAGE_COUNT` are raised to it.

To measure the transfer too, set the dedicated Garage test endpoint, bucket, region, and credentials (`CLOUD_TEST_S3_*` in [the test fixture](../../../../../scripts/fixtures/test-infra.ts)). The bucket name must end in `-test`. The performance suite then attaches 99 files to 990 messages, copies each file once, and verifies the stored bytes. It compares the first inbox and search pages before and after the transfer and reports the 95th percentile of 20 warm reads for each. Neither page may open an object.

## Measure Mail at mailbox scale

`perf-baseline.ts` seeds two deterministic large mailboxes (default per mailbox: 20,000 messages, 3,000 conversations, 30 folders; `--folders 350` for the folder scale from #1268) into a run-owned production stack and measures SSR and API scenarios with statement counts and explain plans:

```sh
bun --no-env-file apps/cloud/services/mail/scripts/perf-baseline.ts --runs 5
```

It needs Docker, takes the machine-wide heavy lock, never uses port 3000 or the development database, and writes `.local/mail-perf/<UTC timestamp>/result.json` and `summary.md`. `--browser chromium,webkit` adds page loads and nine interactions in the run-owned Playwright container; `--rank <result.json> --bottlenecks <candidates.json>` prints the top 5 bottlenecks backed by that result. `--compare <earlier result.json>` adds median deltas.

`--interactions mailbox-switch,folder-switch --loads none` selects only those browser interactions and skips standalone page-load measurements; both mailboxes and all server scenarios still run. `mailbox-switch-route` measures B's workspace route, and `ssr-mailbox-b` measures B's document. B uses seed + 1 (wrapping at 2^32) and records its seed duration separately.

`folder-switch-full` starts in A's medium folder and clicks A's Inbox (phone: in the app menu). Before each sample, it requires A's Inbox and B's default workspace-route page 1 to have the same row count (50 each); it ends with the Inbox heading, its first row visible, and the list not busy. Use `--interactions mailbox-switch,folder-switch,folder-switch-full --loads none` for the equal-row comparison alongside the original medium-folder switch. One extra traced Chromium sample per profile for mailbox and both folder switches reports JS, parse/compile, island render, style/layout, and other task time, separately from timing samples.

The fixture lives in `apps/cloud/services/mail/test/fixtures/large-mailbox.ts`; an integration test keeps it in step with real ingest. Flags, scenarios, fixture shape and limitations: `--help` and [Measure production page performance](../../../docs/docs/en/contributing/performance-baseline.md#measure-mail-at-mailbox-scale).

## Measure Mail memory under hydration load

With `CLOUD_TEST_DATABASE_URL`, `CLOUD_TEST_NATS_SERVERS`, and `CLOUD_TEST_VALKEY_URL` exported (plus `CLOUD_TEST_NATS_CREDS_FILE` when needed), run:

```sh
bun --no-env-file apps/cloud/services/mail/scripts/memory-load.ts --profile guard --json
```

The script takes the heavy lock, creates a disposable `mail_*_test` database and private Sync namespace, and runs real hydration, extraction, API reads and folder sync against simulated IMAP. `incident` (default) uses four mailboxes, each with 40 small folders and an INBOX with three 10–40 MiB messages and 20 small messages. `guard` keeps four mailboxes with fewer messages and targets a run under 90 seconds; host load can extend it. `--only`, `--html-mib` and `--csv-mib` isolate load paths; `--help` lists all overrides without connecting.

Results go to `.local/mail-memory/<UTC timestamp>/`: `samples.ndjson`, `summary.json` and `summary.md`. RSS is sampled by a worker every 20 ms; heap and database state samples pause during main-thread stalls. API traffic stays in process; there is no browser or real IMAP/network latency. See [measurement details and limits](../../../docs/docs/en/contributing/performance-baseline.md#measure-mail-memory-under-hydration-load).

## Measure the compact form of messages

`measure-compact-source.ts` takes 1,000 generated office messages and 1,000 newsletters apart, puts them together again, compares every byte and adds up the sizes. It then does the same with messages of 128 MiB, each step in a process of its own, and reports the time and the highest memory. It needs no services:

```sh
bun apps/cloud/services/mail/scripts/measure-compact-source.ts
```

The texts decide how well a message compresses. Give a large collection with `--german <file>` and `--english <file>`, one sentence in each line; the few built-in sentences only show that the messages come back. `--help` lists the options.

## Measure external shared-draft body edits

`measure-draft-body-diff.ts` compares five warmed CPU/wall samples of the previous
time-limited diff and the bounded external-edit compiler at 4 Ki, 64 Ki and 2 Mi
UTF-16 units. It covers signature insertion, disjoint small edits and refused
adversarial replacements, without services or writes:

```sh
bun apps/cloud/services/mail/scripts/measure-draft-body-diff.ts
```

CPU includes the whole process, including GC/JIT threads. Results and limits:
[External body edits](../../../docs/docs/en/operations/mail-collaborative-drafts.md#external-body-edits).
