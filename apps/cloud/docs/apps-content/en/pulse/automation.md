---
title: Automate Pulse
navTitle: Automation
section: Operations
order: 422
description: Query a base, deliver telemetry safely, set alerts, and use Pulse data in Code.
tags: [pulse, automation, cli, sql, telemetry, capabilities]
updated: 2027-01-02
---

# Automate Pulse

Use the [Cloud CLI](/en/docs/operations/cli-administration) for a first read,
[HTTP ingest](#send-a-batch-with-http-ingest) for collectors, or
[capabilities](#capability-action-targets) for other Cloud applications.
See the [HTTP reference](/en/apps/pulse/api) for request and response schemas.

## Read what a base contains

Replace `work` with your CLI profile throughout this guide. Install the plugin
if needed, then find a base you can read. Replace `Ops001` with its
six-character ID. Use a separate query for each base.

```bash
cld --profile work plugins install pulse
cld --profile work pulse list --json
cld --profile work pulse schema Ops001
cld --profile work pulse sources list --base Ops001 --json
```

The schema lists metric names, types, units, and dimensions, event kinds and
fields, and state keys. Choose a kind from the output in place of `page_view`.

```bash
cld --profile work pulse schema Ops001 --kind page_view --json
cld --profile work pulse sql --base Ops001 \
  'SELECT ts, kind FROM events WHERE kind = :kind ORDER BY ts DESC, id LIMIT 5' \
  --param kind=page_view --format json
```

The schema command adds up to five recent entries for a metric, event kind,
or state key. Metric samples come from the hour ending at the latest sample.
The SQL command returns up to five matching events, newest first.
For a metric, use the [sample query](/en/apps/pulse/guide#read-recent-values).

`GET /api/pulse/bases/Ops001/schema` and `schema.read` expose the same
schema. Field types and fill rates come from up to 10,000 events per kind
in the seven days ending at the newest event. If `fields` is `null`, request
that kind by name to use its own newest event. Results stay cached for five
minutes. Only uncached single-kind schema reads use the hourly SQL quota.
Check `total` and `truncated`. The 240 KiB schema can show up to 500 metrics,
200 event kinds, 200 state keys, 40 fields per kind, and 32 dimensions per metric.

### Run SQL over HTTP

Use your Cloud client's authenticated session with base read access. OAuth
clients can use the `read` scope for this POST. The SQL route accepts a base
UUID or short ID. Use short IDs across clients.

```http
POST /api/pulse/bases/Ops001/sql HTTP/1.1
Content-Type: application/json

{"sql":"SELECT count() AS views FROM events WHERE kind = :kind AND ts >= now() - INTERVAL 1 DAY","params":{"kind":"page_view"}}
```

Expect one row, even when the count is zero. Match cells in `rows` to
`columns` by position. Check `rowCount`, `truncated`, statistics, and limits
before exporting. Use `--file report.sql` or `-` for standard input. The CLI
supports `--format table`, `json`, or `csv`. For exit codes, run
`cld --profile work pulse reference sql.md`.

Use one `SELECT` or `WITH` statement. Pulse strips a final semicolon and
rejects multiple statements, unbalanced SQL, top-level `FORMAT` or `SETTINGS`,
`INTO OUTFILE`, and raw ClickHouse parameters. Use quoted strings and
`--` or `/* */` comments. Pulse does not support `#` comments or `$` heredocs.

### Bind parameters

Use `:name` outside quoted text, identifiers, and comments. Names match
`[A-Za-z_][A-Za-z0-9_]*` and are case-sensitive. Pass values as strings in
`params` or repeat `--param name=value`. Pulse binds them as data and rejects
missing, unused, or reserved names. It supplies `:base_tz` from the base's
IANA time zone.

| Input | Bound value |
| --- | --- |
| ISO date or date-time | `DateTime64(3)` in the base time zone. An explicit offset identifies the instant. |
| `30s`, `5m`, `1h`, `1d`, `2w` | Seconds as `UInt32` |
| Finite number | `Float64` |
| Other text | `String`, including quotes and backslashes |

Each request allows 16 KiB of UTF-8 SQL, 32 parameters, and 2 KiB per value.
Pulse sends SQL in the body. Escaping and URL encoding can expand values
sixfold, up to 384 KiB of the ClickHouse client's 512 KiB URL budget.

### Use time buckets and metric helpers

For daily event counts, bind `bucket=1d`, `from=2026-10-19`, and
`to=2026-10-21`. Substitute dates within your retention period.

```sql
SELECT bucket(ts, :bucket) AS t, count() AS events
FROM events
WHERE ts >= :from AND ts < :to
GROUP BY t ORDER BY t
```

The interval must be a named parameter with a positive integer duration.
Seconds, minutes, and hours are fixed. Days and weeks follow the base
calendar, so a day can last 23 or 25 hours. Pulse compiles `bucket` to
ClickHouse SQL. Direct ClickHouse clients can use `toStartOfInterval`.

Use `increase` for counter totals and `rate` for change per observed second.
Substitute your counter name and bind the same date parameters.

```sql
SELECT metric, dimensions, increase, seconds, rate
FROM rate(metric='http_requests_total', from=:from, to=:to)
```

Both helpers return one row per series, including `series_id`, `source_id`,
and `resource_key`. Only `rate` adds the quotient, which is null without an
observed interval. A reset contributes the new value. The calculation spans
gaps using the previous observation or an older hourly value. Use complete
hours wherever the window extends beyond raw retention. Partial expired
hours produce an error.

For a histogram, use the family name without `_bucket`. This example converts
the 95th percentile from seconds to milliseconds.

```sql
SELECT dimensions, quantile * 1000 AS p95_ms
FROM histogram_quantile(
  metric='traefik_entrypoint_request_duration_seconds',
  from=:from, to=:to, quantile=0.95
)
```

Pulse sums counter increases for equal upper bounds and computes the quantile
for each source, resource, and label group excluding `le`. It never combines
quantiles. If the bucket set changed, the error identifies the observation
time or affected hour.

### Check limits and recover from errors

Read `GET /api/pulse/bases/Ops001/sql/limits` for the base profile, usage,
reset time, and queue. Cloud runs three reads at once, one per base. Up to
20 more wait for five seconds. Admission consumes one question even if
execution fails. Rejected inputs and admission refusals consume none.

| Response | Recovery |
| --- | --- |
| 400 · `INPUT_TOO_LARGE`, `PARAMETER_MISSING`, `SQL_ERROR` | Reduce input, supply the missing value, or check the reported line and column in your SQL. |
| 403 · `NO_READ_ACCESS` | Check the selected base, grant, and credential scope. |
| 422 · `TIME_LIMIT`, `MEMORY_LIMIT`, `RESULT_TOO_LARGE` | Shorten the range, aggregate, or select fewer columns. |
| 429 · `QUOTA` | Respect `Retry-After`. The quota resets at the next clock hour. |
| 503 · `BUSY`, `QUEUE_FULL` | Wait for `Retry-After` before resubmitting. |
| 503 · `STORE_UNAVAILABLE` | Ask the operator to check ClickHouse and Valkey. |
| 503 · `PULSE_STORE_NOT_CONFIGURED` | Ask a Cloud administrator to [connect ClickHouse](/en/apps/pulse#connect-the-data-store). |

At exactly 10,000 rows, `truncated: true` means there may be more rows.
Results above 4 MiB fail. To cancel, press **Ctrl+C** in the CLI or close
the request. For explicit cancellation, supply a UUID `runId` on the initial
run. The same actor can POST `{"runId":"<same UUID>"}` to
`/api/pulse/bases/Ops001/sql/cancel`. A canceled run returns `400 CANCELLED`.

### Link to a base or query

Use `/app/pulse/Ops001` for **Sources** and append `/sources/Src001` for one source or `/sql` for the console. Replace all IDs. `?alert=Rule01` highlights an alert on the base. On `/sql` it loads the rule without executing it.
Pulse remembers the last base in the `pulse_base` cookie for one year.
It is HttpOnly and scoped to `/app/pulse`.

## Capability action targets

Start with `base.list` or `base.search`. Use the returned `pulse.base` reference
as `target` for every Action except `base.create`, which acts at the application
level. Omit `baseId` from Action `input`. Chat tools and MCP use the flat field
`base`. Source and rule IDs stay in `input` and must belong to
that base at review and execution. Every Action requires an idempotency key.

Prefer targeted Queries in Code. For example, pass this target and input to
`base.sql.run` through [Core](/en/docs/platform/capabilities).

```json
{
  "target": { "type": "pulse.base", "id": "Ops001" },
  "input": { "sql": "SELECT count() AS views FROM events WHERE kind = :kind", "params": { "kind": "page_view" } }
}
```

`base.source.list`, `base.alert.list`, `base.alert.read`,
and `base.sql.run` also have app-wide forms. Drop the `base.` prefix and put
`baseId` in `input`. `schema.read` requires a target. Use `base.read` and
`source.read` with the respective resource IDs.

SQL Queries need no approval. Each page allows 100 whole rows, 500 numeric
cells, and 256 KiB (240 KiB for data). Use a stable `ORDER BY` and repeat
the SQL and parameters with the returned `cursor` while one exists. Each page
reruns SQL and costs one question. Check `truncated` even on the final page.
A single oversized row can be skipped.

## Let a program create and write telemetry

Credential scopes cap grants. By default, people and service accounts with write scope
can create bases. Cloud administrators can restrict creation to people or
Cloud administrators. A personal API key counts as a service account here.
Code, the service account of an object, and a service account of a person with
rights of its own cannot create bases.

A personal API key that acts with all rights of a person reaches what this person
reaches. Every other service account sees the public bases and those that were
shared with it, with two exceptions. A service account of a source sends data to its
source and reads nothing. The account with which an app signs in reaches only public bases,
and nothing can be shared with it.

If a base is public with Edit, an account of the organization and the account with
which an app signs in can change its sources and alert rules without an entry of their
own, as far as the scopes of their sign-in allow. Code, the account of an object, and an
account of a person with rights of its own only read it. They need an entry of their
own to change something.

- Add an account of the organization, Code, or a service account of your own under
  **Members → Edit access**. Your accounts stand there when you select the add field, and
  **New service account** creates one. An account that is marked **Everything you may do** on your
  page **Service accounts** (`/me/service-accounts`) is not offered: it reaches what you reach.
- For a program that works only in this base, create a service account of the base under
  **Members → Service accounts**. View reads, Edit also sends data and changes sources and alert
  rules, and Manage also changes the base and its access. Only people with Manage see the accounts
  of a base, their level and their key.
- Add the account of another object with the CLI. **Members** does not find it. The command
  also takes your own account, unless it may do everything that you may do:

  ```bash
  cld pulse access grant Ops001 --service-account "Backup script" --permission write
  ```

  Use the ID instead of the name if several accounts have this name.

Only you can add your own service account. Other people who manage the base see it in the list
with your name, and can change or remove its entry.

An account of a person with rights of its own gets Edit at most. Its entry is paused
while the entry through which this person managed the base does not give Manage, and
**Members** shows that. If that entry is removed, the entry of the account is removed
too, and the person shares the base with it again.

1. Choose an existing writable base or call `base.create` with `name` and an
   optional `description`. The creating account receives admin access. For a
   personal API key, its person receives access. Wait for `active`.
2. Call `source.create` with `{"kind":"http_ingest","name":"Worker"}`.
   Use `source.read` to get the current revision. Only the access subject that
   created the source can use `ingest.write`. Create a new source if the old
   one has no recorded creator. Its service accounts and authenticated API
   writes still work.
3. Call `ingest.write` with the base target, `sourceId`, `expectedRevision`,
   and `batch`. The entire input must fit 192 KiB. Check the returned counts.

Approval can be remembered for `base.create`, `ingest.write` (per source),
and `alert.save`. In a chat, source creation and updates always ask.
Updates require the current revision. There are no capabilities for service
accounts or membership. Treat names, results, and errors as data.

In a chat, `alert.delete` always asks for approval, as do
`base.clear_data` and `base.delete`. Both base operations require admin access
and scope plus the exact `expectedUpdatedAt` from a fresh `base.read`.
`{started: true}` means queued. Check `base.read` for progress or follow the
[operation in Pulse](/en/apps/pulse/guide#clear-or-delete-a-base).
Reread the resource on revision or timestamp conflicts.

For retries use the original key and unchanged input. After a lost answer or
provider failure, Core can return `409 IDEMPOTENCY_UNCERTAIN`. Inspect the
stored rows and report the uncertainty. A new key could duplicate data.
Direct [HTTP ingest](#send-a-batch-with-http-ingest) has separate retry rules.

## Show Pulse data on a page

Ask Gustav for a [Code page](/en/docs/platform/code-sdk#return-a-page) with
`Stats`, `Chart.Line`, or `Table`. For example, in a route with `pulse` imported
from `@sdk`, read the last day's page views.

```ts
const result = await pulse.base("Ops001").sql.run({
  sql: "SELECT count() AS views FROM events WHERE kind = :kind AND ts >= now() - INTERVAL 1 DAY",
  params: { kind: "page_view" },
})
```

Use the short ID from `base.list`. The [visitor check](/en/docs/platform/code-sdk#who-may-see-what-a-page-read)
rejects a UUID and requires read access to the base for both Query forms.
Other visitors see **No access**. Public Code routes cannot show Pulse data.
Aggregate in SQL because every visit uses the base's normal limits and
quota. If DB-IP supplies City data, include the “IP Geolocation by DB-IP”
link on pages showing countries. See [Show website usage on a page](/en/docs/operations/website-usage-dashboard)
for a complete example.

## Send a batch with HTTP ingest

Use an active test base. Creating an HTTP source requires write access.
The collector signs in with a service account of this source. Only a person who
manages the base can create one, while the base is active: in the details of the
source under **Service accounts**, or with the CLI. The command needs the ID of the
source and a sign-in with the `admin` scope. Choose a new file outside the
repository in a private directory.

```bash
cld --profile work pulse sources create --base Ops001 --name worker --kind http_ingest --json
cld login work --scope 'openid profile email offline_access read write admin'
cld --profile work plugins install service-accounts
cld --profile work service-accounts add pulse.source <source-id> \
  --name collector --level write --out ./pulse.token
```

The key ends after 90 days unless you pass `--expires never` or a date.
`--out` creates a file with mode `0600` and refuses an existing path. Move the
key into the collector's secret store. Keep it out of browsers, logs, chat, and
command arguments.

Use a separate service account per collector deployment. It can send to this
source and needs no other access. It reads nothing in the base. Its key selects the
source. The body cannot override it. Persist the exact body and a unique
`Idempotency-Key` per delivery **before the first attempt**. Have the collector
supply the API key and replace the example delivery key.

```http
POST /api/pulse/ingest HTTP/1.1
Authorization: Bearer <api-key>
Content-Type: application/json
Idempotency-Key: worker-007-delivery-0001

{"metrics":[{"name":"queue_depth","type":"gauge","value":7}],"events":[{"kind":"job_completed"}],"states":[{"key":"online","value":true}]}
```

Expect HTTP 200 and `{"metrics":1,"events":1,"states":1}`. Verify the reading
with `cld --profile work pulse schema Ops001 --kind queue_depth`. A batch
must contain at least one entry. Each array allows 500 entries, with a total
of 1,500 and 5 MiB of validated JSON. Metrics must be finite. A `gauge` is
the default. A `counter` must be nonnegative. The first accepted sample fixes
the metric's type and unit across the base, including an omitted unit.

Pulse reserves the key (up to 200 characters per source) and acceptance time
before writing. Within 24 hours, retry a lost or interrupted delivery with
the identical body and key. Pulse reuses the original time and row identities
and returns the same counts on success. After expiry the key starts a new
batch. Earlier events remain.

Without a key, a failed batch may already be partly stored. Resending it can
duplicate those entries. Adding a key later cannot undo that risk.
`cld --profile work pulse ingest` uses authenticated access and has no
idempotency flag. Use HTTP for collectors that retry.

### Collector error codes

Keep pending deliveries until confirmed. For 429 and 503, honor `Retry-After`
and stay within the key's lifetime. If it expires, reconcile stored data
before sending again.

| Response | What to do |
| --- | --- |
| 400 · `BAD_INPUT` | Fix the JSON, field types, timestamps, or registry limits. |
| 401, 403, 404 | Check whether the API key has ended, belongs to another object, or its source or base was deleted. Deletion ends the service accounts, so later calls get 401. |
| 409 · `CONFLICT` | A key may belong to another body. Retry only its original delivery. |
| 409 · `PULSE_SOURCE_DISABLED` | The key still identifies the source. Wait for it to resume. |
| 409 · `PULSE_BASE_NOT_WRITABLE` | Wait for provisioning or clearing to finish, or have an administrator retry the failed operation. |
| 409 · `PULSE_BASE_WRITE_BLOCKED` | Follow the [restore procedure](#recover-after-a-restore). |
| 409 · `PULSE_BASE_STORAGE_FULL` | Reads continue. Review retention or ask a Cloud administrator to raise the threshold. |
| 429 · `PULSE_BASE_THROTTLED` | Wait the indicated whole seconds. The source shows throttling for five minutes. |
| 503 · `PULSE_QUOTA_UNAVAILABLE` or `PULSE_STORE_UNAVAILABLE` | Retry after 30 seconds. |
| 503 · `PULSE_STORE_DISK_LOW` | Less than 10% of the disk is free. Reads continue. Retry after 300 seconds. |

## Check source status and credentials

Run `cld --profile work pulse sources list --base Ops001 --json`. Look for
`status.newestDataAt`, recent throttling, series count, today's count, and
the last error and time. The 24-hour refusal count and last failing field
can lag by five minutes. Invalid or unknown keys cannot be attributed to a
source. Only scrapes have an attempt history with duration and counts.

To rotate an API key without a gap, create a second service account at the source,
switch the collector, verify new input, then delete the old account.
`cld service-accounts replace-key pulse.source <source-id> <account-id> --yes` keeps the
account, but the old key ends at once. For a Prometheus bearer token, use
`--bearer-token-file` or `--bearer-token-stdin`. A scheme, host, or port change
deletes the stored token unless you replace it. A path change alone keeps it.

## Track a website from its backend

Send `page_view` after serving a page and `contact_form_sent` after storing
a request. Use canonical paths without query strings and an opaque,
pseudonymous `sessionId` from your own session handling. Omit IP addresses,
email addresses, form content, and authentication cookies. Pulse never
infers unique people. A static site needs a server function to keep the key
out of the browser.

The Cloud repository includes a Bun sender and a five-event fixture. Use
an empty test base with the `Europe/Berlin` time zone and the HTTP source
above. Run from the repository root. Replace the origin and token path.
Copy `apps/cloud/services/pulse/examples/website-delivery.json` to a new `delivery.json`.
Check that its dates fall within retention before sending. If you change
any dates, also choose a new delivery key.

```bash
bun apps/cloud/services/pulse/examples/website-tracking.ts \
  https://cloud.example/api/pulse/ingest /private/pulse.token ./delivery.json
cld --profile work pulse sql --base Ops001 \
  --file apps/cloud/services/pulse/examples/website.sql --param bucket=1d
```

Expect five accepted events. Replaying the same delivery within 24 hours
still leaves five. With the original dates, one view falls on October 19,
2026 and three on October 20. One session crosses midnight. `/services` has
two views from two sessions. `/contact` has one view and one submission.
The query groups by local day and path. Adding session counts across paths
would count some visitors more than once.

## Timestamps, corrections, and states

Omit `ts` to use batch acceptance time or send an ISO date-time in UTC.
Pulse rejects timestamps more than five minutes in the future. The error
identifies the item by array and index and includes its name or key and
timestamp. Metric samples must fall within raw retention. Extending retention
cannot reopen sealed hours.

- **Metrics.** A series combines metric, source, resource, and dimensions.
  For one series and timestamp the latest accepted value wins immediately.
  Corrections recompute the affected hour and the counter increase for the
  next observation's hour, even across gaps. Hourly values keep count, sum,
  minimum, maximum, last value and time, and counter increase.
- **States.** Each source, key, and resource or dimension variant has a
  current value. The newest timestamp wins, then later acceptance, then input
  order in one batch. Older states change nothing. History records the first
  value and actual changes. Equal values refresh the snapshot.
- **Interrupted writes.** A keyed retry completes the original state history
  without replacing newer states. An unkeyed resend can record the change once
  at its original time, but an intervening change can leave only the newer one.

## Scrape Prometheus metrics

With write access, substitute your endpoint and choose the families you need.
The second command shows recent attempts for this source.

```bash
cld --profile work pulse sources create --base Ops001 --name node --kind metrics \
  --endpoint-url https://metrics.example.com/metrics \
  --scrape-interval-seconds 60 --metric-filter 'node_*'
cld --profile work pulse sources scrapes --base Ops001 node --json
```

Use whole minutes from 60 to 86,400 seconds. One scrape runs per source.
Lookup, connection, headers, and body share a 15-second deadline. Responses
must use identity encoding and fit 10 MiB. Up to 50,000 selected sample lines
share one collection time. A failed or throttled scrape records the error
and waits for the next scheduled attempt.

Repeat `--metric-filter` for exact names or prefixes ending in `*`. Use the
histogram family name without `_bucket`, `_sum`, or `_count`. Filtering happens
before sample and series limits. Up to 100 filters of 128 characters fit the
16 KiB source configuration. On `sources update`, `--clear-metric-filters`
restores all families. The UI accepts commas or newlines.

Pulse accepts declared gauges, counters, and histograms. Buckets, sums, and
counts become counters. Buckets keep the normalized upper bound in `le`.
Each label group needs a `+Inf` bucket, nonnegative cumulative counts, a
matching `_count` if present, and a nonnegative `_sum`. One invalid group
rejects its family. Check source status for up to 20 refused families and
reasons, plus the number of skipped summary samples. Untyped, malformed,
and nonfinite samples are also skipped.

Public endpoints work by default. A Cloud administrator can allow an
internal target for one base under **Administration → App administration →
Pulse → Internal targets**. A host, IP, or CIDR covers all ports. Use
`host:port` or `[ipv6]:port` for one port. Pulse rejects `/0` and requires
exact host entries for reserved names. It checks the policy on save, every
scrape, and up to three redirects, resolves again, and pins the connection.
Removing an entry blocks the next scrape.

## Manage alert rules and source expectations

Use a source expectation to detect silence. For HTTP sources set
`expectEverySeconds`, `expectDailyBy` (`HH:MM` in the base time zone), or
neither. The CLI flags are `--expect-every`, `--expect-daily-by`, and
`--clear-expectation`. For example, expect an update from `worker` every hour.

```bash
cld --profile work pulse sources update --base Ops001 worker --expect-every 3600
```

Use a SQL alert for a threshold. Reading rules requires read access. Changes
require write access. Inspect the SQL in the console and use the CLI, HTTP,
or `alert.save` to save a rule.

Save this as `failures.sql`. Run it first to check that you get one row with
key `failed_jobs` and a count of failed jobs in the base over the last hour.

```sql
SELECT 'failed_jobs' AS key, count() AS value
FROM events
WHERE kind = 'job_failed' AND ts >= now() - INTERVAL 1 HOUR
```

```bash
cld --profile work pulse sql --base Ops001 --file failures.sql
```

The following example creates a live rule. It checks every five minutes and
warns after five continuous minutes above 10 failures. Above 25 is critical.
Use a fresh key for a new rule and reuse it only for identical retries.

```bash
cld --profile work pulse alerts save --base Ops001 --name 'Failed jobs' \
  --sql-file failures.sql --comparison above --warn 10 --critical 25 \
  --for 300 --every 300 --idempotency-key failed-jobs-001
cld --profile work pulse alerts list --base Ops001 --json
```

Each result needs up to 100 unique, nonempty string keys and finite numeric
values, in columns named `key` and `value`. Use `above` or `below` with a
warning threshold, a critical threshold, or both. The interval must be at
least 300 seconds. A base starts with a limit of 20 rules. Read the current
rule with `cld --profile work pulse alerts get Rule01 --base Ops001`. Replace
`Rule01` with the listed ID. For an update include `--rule` and
`--expected-revision`. Reread on conflict. An edit restarts the observation
window. Deletion also requires the current revision.

Pulse checks due rules and source freshness every minute, even with no open
tabs. Each pass handles up to 60 rules and 2,000 sources. Remaining work
continues on later passes. Rules use free slots with a ten-second deadline.
A missed check is an error. Errors and missing data interrupt a pending breach.

Each base gets 240 admitted alert checks per clock hour across replicas,
separate from interactive SQL. Twenty rules at five-minute intervals use the
whole budget. Edits can trigger extra checks without resetting it. Admitted
failures count, refused checks do not. Exhaustion produces errors until the
next hour.

Cloud notifies base administrators on firing, escalation, missing data,
errors, and recovery. Pending thresholds stay silent. Pulse commits the
event with the change, rechecks access at delivery, and honors notification
preferences. Browser and email delivery, including retries, use the installation
language (`app.locale`) captured with the event.

## Quotas, storage, and outages

Cloud administrators manage policy, limits, and profiles under
**Administration → App administration → Pulse → Bases**. The installation
starts with a maximum of 200 bases. Administration shows usage and status
without exposing measurements. Check the current limits before sizing a
collector.

```bash
cld --profile work pulse admin bases limits Ops001
```

| Per base | Default or fixed profile |
| --- | --- |
| Input per minute | 2,000 metrics, events, and states combined and 5 MiB |
| Storage threshold | 5 GB |
| Metric series | 50,000 total, at most 10,000 per metric |
| Event kinds and state keys | 2,000 each |
| Questions and SQL per clock hour | 600 |
| Small, normal (default), large | 1 GB for 10 seconds, 2 GB for 10 seconds, 4 GB for 30 seconds |
| Result per read | 10,000 rows and 4 MiB |

Each base shares continuously refilling value and byte quotas across replicas,
HTTP, CLI, and scrapes. Each bucket holds one minute's allowance. An oversized
batch can use a full bucket. Pulse charges the whole cost, delaying subsequent
batches. HTTP counts original request bytes. Other paths count serialized JSON.

A completed keyed retry costs no quota while the base's reset generation
and committed or pending checkpoint identity match its receipt. A changed
identity requires replay under normal quotas, possibly returning 429.
Replay preserves acceptance time and row identities. Success renews the receipt.

Pulse measures storage and free disk space every five minutes. Base storage
and disk notices go out once per threshold crossing. Store outages generate
one notice per outage. A successful disk measurement closes the outage.
`GET /api/pulse/bases/Ops001` reports `outage.unavailable` and `outage.since`.
Provisioning, clearing, and deletion are separate lifecycle states.
Check the [collector error codes](#collector-error-codes) for retry delays.

### Recover after a restore

Pulse compares hourly Postgres and ClickHouse checkpoints. A missing database
or mismatch blocks writes and prevents clearing. Restore matching backups,
then have a Cloud administrator choose **Check again**. A match cannot detect
every batch lost between checkpoints.

**Start empty** discards measurements and recreates the base store. Use it
only if you intend to lose the data. At startup Pulse restores missing read
users for matching databases. Check **Orphaned databases** against the backup
before removing any database without a base. Removal is permanent.

### Maintenance admission and health delivery in this release

A single 1 GB maintenance query can run alongside the three reader slots.
Reserve additional capacity for ingest and ClickHouse background work.
Maintenance waits up to five seconds for admission. Active ingestion can
delay it. Busy lifecycle and rollup jobs reschedule without consuming a
failure attempt. Ingestion uses separate limits.

A shared 40-second NATS lease covers execution and HTTP deadlines. After an
interruption, Pulse confirms cancellation or holds the slot until expiry.
The next owner cancels remaining maintenance queries and waits for them to
stop. ClickHouse limits the service user to one concurrent maintenance query
to guard against delayed requests from a stopped replica.

Storage and outage notices include base administrators with direct, group,
or general grants. Pulse reads recipients in groups of 500 and rechecks access
before sending. Cloud administrators receive outage and disk notices.
Overlapping grants produce one notification for the same outage.

## Retention and complete metric hours

Base administrators set separate periods under [Base settings](/en/apps/pulse/guide#base-settings).
Before shortening one, review the cutoff, affected rows, and estimated bytes.
Only nonempty sensitive fields count toward their preview.

| Data | Allowed period | Read boundary |
| --- | --- | --- |
| Raw samples, events, and state history | 1–730 days by default, up to 3,650 by Cloud policy | Events use the exact cutoff. Samples include the complete boundary hour. |
| Hourly values | 1–3,650 days | Includes the complete boundary hour |
| Sensitive event fields | 1–8,760 hours | Hidden from SQL. Expiry clears the fields and keeps the events. |
| Current states | No expiry | Readable until replaced or cleared |

A shorter period requires confirmation. On
`PULSE_RETENTION_CONFIRMATION_REQUIRED`, send `previewedFrom` back as
`expectedRetention` with `confirmShorterRetention: true`. On
`409 PULSE_BASE_CHANGED`, review a fresh preview. The CLI flag
`--confirm-shorter-retention` confirms against current settings.

Read boundaries apply to the console, CLI, Assistant, and alerts before
physical cleanup. Pulse reconciles read schema version 4 with storage TTLs.
ClickHouse merges expire events, state history, hourly values, and sensitive
fields. Counter and histogram helpers can use protected samples within the
longer of raw and hourly retention while rollups catch up. Direct reads
cannot expose those expired samples. Older helper windows still need complete
hours.

The hourly job resumes unfinished hours after downtime and retries failed
hours after one hour. Late samples and corrections mark hours for recalculation.
At 03:17 UTC the nightly job removes a daily raw partition only after the
whole day expires and every recorded hour is sealed. The job also removes
expired request keys, scrape history, unused series, metric definitions,
event kinds, and state keys without a current state.

**Hourly values are lagging** under **Bases** means unprocessed hours are more
than three hours old or sealing has delayed partition removal by more than
a day. Check the hourly and retention jobs before discarding data.
