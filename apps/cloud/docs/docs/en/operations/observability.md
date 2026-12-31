---
title: Observability
navTitle: Observability
section: Operations
order: 1160
description: Use logs, traces, metrics, and health data to operate Cloud applications.
tags: [observability, health, logs]
updated: 2026-12-30
---

# Observability

Start with gateway health. Then narrow the problem to an application, route,
background source, or dependency.

## Check the deployment

```bash
cld admin status
cld admin apps list
```

Gateway health shows registered applications, route count, and healthy,
degraded, or offline instances.

Use `cld admin diagnose` for a bounded snapshot of health, logs,
telemetry, jobs, Postgres, Valkey, and metrics.

See [CLI modules](/en/docs/platform/cli-modules) for authentication and output
formats.

The operations overview (`/admin/observability`) checks Postgres, Valkey and
NATS in parallel and shares their states for 30 seconds. Each check has one
second to answer. With NATS system access configured, the overview can finish
the cluster check as soon as both process and JetStream reports match for the
standalone server or every node in the reported cluster. The account inventory
still runs separately. A check that misses the deadline appears as unavailable.
Open [NATS diagnostics](/en/docs/operations/nats-operations) for the full
reply window.

## Read logs

In Logs and Runs, search the list next to its filters. Enter applies the text
and Escape clears it while keeping the filters. An active filter moves below
the search field. On a phone, open the funnel to edit the same filters.

Use structured fields to filter by:

- application source;
- level;
- request ID;
- trace ID;
- route;
- actor or resource identifier when safe.

Do not log secrets, session tokens, authorization headers, prompts, or model
output.

See [Logging](/en/docs/platform/logging) for application APIs.

### Find the cause of a database error

A log entry, a trace, and a failed job name the SQLSTATE of a database error with
the table, column, and constraint, when PostgreSQL supplies them. They do not
show the values of the row when the application passes the error itself. To find
the row, use the IDs in the same entry. The trace of a failed
[backfill](#inspect-backfills) is an exception: it holds the message of
PostgreSQL as it is, which can quote a value.

For a code such as `22P02`, the entry holds the name of the condition, because
the message of PostgreSQL would quote the value. See
[Log an error](/en/docs/platform/logging#log-an-error) for all fields.

The output of a container can still hold the values of a row. The runtime prints
some errors by itself, such as one that ends a streamed answer in development mode
or one that ends the process from a timer. Do not pass on container output as free
of personal data. See
[what the process still prints](/en/docs/platform/logging#know-what-the-process-still-prints).

PostgreSQL writes a log of its own, which can hold the whole statement and the
refused row. Cloud does not change it. Decide with `log_min_error_statement` and
`log_error_verbosity` what it keeps, and limit who can read it.

### Diagnose Mail send attempts

Filter source `mail:commands` for **Mail send attempt finished** and the
`outboxId` or `commandId`. Each claimed attempt records `outcomeState` and
millisecond durations for `prepareMs`, `preSendLookupMs`, `smtpMs`,
`sentCopyMs`, and `totalMs`. Preparation excludes the separately timed Sent
lookup. A step that did not run is `null`; reconciliation attempts can finish
without SMTP. `totalMs` also includes pacing, persistence, and lease release.

`leaseAcquireMs` measures this call's lease acquisition. Time spent waiting
across earlier job retries is unknown and is excluded.
These entries contain IDs, attempt number, durations, and state, without
addresses, subjects, or message content. Compare production measurements for
the same provider and outcome before drawing conclusions about send speed.

## Background success counts and trace retention

**Runtime change:** deploy Core's updated logging migration before starting
updated applications or Gateway Ops. It creates `logging.run_minutes`.
Upgrade Mail before the first size cleanup if its existing backfill history
must be preserved: Mail imports the last 30 days of its retained backfill
traces into its own activity journal. Traces already deleted cannot be imported.
The backfill activity index builds concurrently in the background; journal
writes and imports remain idempotent before it finishes. Size cleanup runs at
minute 17 of every hour: deploy soon after it, so that Mail's import is complete
before the next one.

Automatic Sync background runs now keep individual traces for failures,
retries, and runs of at least 30 seconds. That threshold is Sync 7's default
acknowledgement budget, rather than a new performance limit. An in-flight run
materializes its start at the threshold. Fast first-attempt successes use
minute counts with duration sum, maximum, and a bounded histogram in the
existing logging database. Slow successes and recovered retries also enter
these success counters; do not add them to detailed trace totals. A process flushes a batch within a minute, replacing
the former two trace writes per run with one upsert per static source/minute.

Gateway Ops shows these successes in **Jobs → Successful runs per minute**,
both in the overview and when a source is selected. The counts and weighted
mean cover the complete selected window; the table is paginated independently
of detailed traces. P95 is a histogram bucket upper bound. Existing trace
statistics and timeline describe the retained diagnostic spans. The in-place
notice explains this distinction. The last successful completion also updates
source health, even when it has no individual span. Source, type, search, and window selections
apply to counters; individual duration filters apply only to detailed traces.
Jobs no longer displays an error percentage, and its overview and `/stats`
API responses omit `errorRate`: retained diagnostic spans are not a complete
population of executions. Use the separate failure and successful-run counts.

Counters may lag by one minute. A process crash, observer overload, or failed
aggregate write can lose counts; failures are logged and subsequent minutes
recover normally. These counters are not accounting records. Explicit domain
traces and diagnostic events are unchanged. See [Tracing](/en/docs/platform/tracing#automatic-background-diagnostics).

Core owns trace and minute retention, even without Gateway Ops. Two jobs do it:

| Job | Runs | Does |
| --- | --- | --- |
| `app:logs:cleanup` | Every five minutes | Removes log entries, traces, and minute rows that are older than their retention time (`logs.trace_retention_days`, default 30, for the last two) |
| `app:traces:size` | Once an hour | Adds up the stored size and removes completed records until it fits `logs.trace_max_bytes` (default 1 GiB) |

The size limit is only checked once an hour, so the tables can be larger in
between. The default is meant for 1 GiB of new traces per day, of which an hour
adds about 4 %. A size check that Core missed while it was stopped runs once
when Core is back; a restart alone does not start one.

Size cleanup first removes
completed successes below 30 seconds that have no diagnostic events and no
retry attempt. Only after those are gone does it remove the oldest remaining
completed spans and minute counts. Failed, retried, and slow runs can therefore
be removed before their day limit when their combined payload exceeds the budget.
Operators can raise the limit explicitly for their diagnostic history. Trace events
count toward the budget and are deleted with their parent span. Minute rows
share the same day and byte budget. The size of a row is what PostgreSQL stores
for its columns, compressed values included. The check does not load values that
PostgreSQL stores outside the row. Rows that expire within the next hour are left
to `app:logs:cleanup`: they do not count, so that both jobs never remove the same
size twice. Payload accounting visits adjacent physical
heap-block ranges sized from the 10,000-row batch budget (34 blocks with 8-KiB
Postgres pages), with a cancellation check per range. Deletion batches remain at
most 10,000 rows. A check ends after an hour at the latest, and the next one goes on.

Both jobs renew their claim in NATS every 24 seconds while they work, however
large the tables are. If no renewal succeeds for 90 seconds, the run stops before
another worker could take it over, and it is retried. Each failed renewal is
logged as `Job claim renewal failed`.

**First cleanup after upgrade:** an existing success history can greatly
exceed 1 GiB. The cleanup discards routine success spans before spending the
remaining budget on diagnostic history, even if those successes are newer
than failures. The byte budget is not a promise to retain every problem for
30 days; raise it before the first cleanup if more diagnostic history is needed.
The routine-success rule applies to each span independently. A fast successful
parent span may disappear while a failed or slow child remains; retaining a
problem span does not retain its entire trace.

An invalid byte setting (zero, fractional, or non-finite) logs a warning and
still runs age-based cleanup; size cleanup resumes after the setting is corrected.

The byte budget measures live row payload, not index size, WAL, or allocated
relation files. Postgres reuses deleted pages; this cleanup does not shrink
files. Open spans are preserved: elapsed time alone is not evidence of an
expired worker lease. If open spans alone exceed the budget, Core warns and
leaves them intact. Inspect worker state before removing orphaned diagnostics.
Retention applies on the schedules above, not synchronously on
each insert; concurrent writes can exceed the budget until the next size check.

## Trace a request or operation

Request middleware publishes route templates to gateway telemetry.
`middleware.logger()` records 5xx, 429, 401, and 403 responses. Notifications
and structured AI create trace spans. Add explicit spans around other
application work when you need end-to-end tracing.

Use one trace to answer:

- where time was spent;
- which dependency failed;
- whether a retry ran;
- whether the operation finished or was abandoned.

See [Tracing](/en/docs/platform/tracing) for span APIs.

## Diagnose page speed

SSR responses expose `Server-Timing` durations in milliseconds for `auth`,
`settings`, `runtime`, `ssr_data`, `ssr_finalize`, and `ssr_render`. Each phase
measures its own work; `ssr_render` includes HTML serialization and the
template, and for a page with the Cloud shell also reading the shell's data
(rail, announcements), which a page without the shell skips. Phases absent from a request remain absent. These timings exclude
network transfer and browser work.

Browser collection is **off by default**. Enable the Core setting
`observability.web_vitals.enabled` temporarily to diagnose page performance.
Authenticated SSR pages then report LCP, INP, and CLS to `/api/me/web-vitals`.
Core builds and serves one shared, versioned `web-vitals` bundle. Applications
use the same asset URL and browser cache entry. SSR reads the existing request
settings snapshot; it adds no settings lookup for this decision.

Each report creates an entry in the existing logs; collection is intended for
controlled measurement windows, not permanent full-traffic analytics. Disabling
the setting suppresses the script on subsequent pages and discards reports
from already-open pages after the normal shared settings cache invalidation.
Server-Timing remains available independently of browser collection.

Open **Observability → Telemetry → Browser**
(`/admin/observability/telemetry?view=browser`) to view these measurements and
switch collection on or off. The switch changes the same global Core setting;
both reading and changing it require an administrator. Existing pages need a
reload to start collection. Turning collection off leaves retained history
visible. The Server view continues to show gateway telemetry separately.

The Browser view offers app, exact route-template, and time-window filters
(1 hour to 30 days). It shows p75 and sample counts for each metric, time
buckets in side-by-side ChartExplorers, and an integrated paginated route table.
The charts share a time axis and inspection cursor for comparison. Lines connect
only adjacent buckets; isolated measurements remain visible. ChartExplorer supports
point selection and a table view of the same aggregate data. LCP and INP use
milliseconds; CLS has no unit. Missing metrics display a dash, and gaps are
not interpolated. A loading failure is reported separately from an empty
selection. Counts describe metric measurements, not unique users or visits.

Server telemetry also offers synchronized charts for request counts, HTTP error
percentage (status 400 or higher), and response duration. Duration shows the
request-weighted mean and maximum from existing minute rollups, not a percentile.
The overview aligns server-error counts to the log chart's coarser intervals
before synchronizing inspection. Missing telemetry buckets remain gaps.

Logs and notification delivery views include a separate chart for uncommon
warning or failure outcomes alongside their volume chart. Existing filters apply
to both charts. ChartExplorer provides exact counts, formatted units, local table
sorting, and copying without loading more data. Postgres and Redis rankings use
horizontal bars with a shared scale within each chart; full names remain in
inspection and the table view. Redis sampling and Postgres row-estimate notices
still apply to these charts.

Aggregation keeps the last valid report per app, route, metric name, and
metric ID **within the selected window**. Buckets use the last report's
receipt time in UTC, not navigation start. Overall p75 is calculated from
those reports, not from bucket percentiles. Standard log retention can remove
older measurements before a query runs; a 30-day selection does not guarantee
30 days of retained history. These self-reported, signed-in samples are
operational diagnostics, not a representative public-user benchmark.

The view reads existing logs without another data store or rollup job. Core's
normal logging migration installs the metadata decoder used by aggregation;
run the updated Core migration before serving the updated Browser view. This
supports both object metadata and the JSON-string metadata written by the
existing logger. Query cost grows with retained reports in the selected window,
so prefer a short window when investigating a high-volume installation.

Find the underlying client-reported diagnostics in logs with source
**web-vitals**. Reports contain
the application ID, route template, metric ID, value, navigation type, and
server timings. They contain no concrete URL, query string, DOM attribution,
page text, or user ID. The endpoint shares the authenticated self-service
API's rate limit and accepts at most 4096 bytes per report.

LCP and INP use milliseconds; CLS is unitless. Missing INP means no supported
interaction measurement, not zero latency. Reports may arrive when the page
is hidden. Keep the latest value per metric ID before aggregating; returning
from the back-forward cache produces a new measurement. These are document
navigation metrics, not separate measurements for every in-page tab change.
In an application with `pageSwap`, INP and CLS also cover the pages swapped
into that document and keep the route template of its first page.

Compare cold and warm visits to the same production build, including its
precompressed assets, on a machine without competing builds. Keep browser
metrics separate from gateway duration and development-server timings.

## Page swap fallbacks

In an application with `pageSwap`, a page change that cannot swap loads the
whole page instead. Each such fallback of a signed-in person is one warning
with source **page-swap** in Core's logs. It carries the application ID, a
stable reason, and for `status` the HTTP status. It carries no URL, page
content, or user ID, and its Referer names only the origin. Reporting is always on and shares the authenticated
self-service API's rate limit.

A few fallbacks are expected: a new release (`assets`, `module`), an expired
session (`status` 401 or 403, `redirect`), a changed language or profile
(`shell`). Look at an application whose rate keeps rising, or at `timeout`,
`network`, `commit`, `history`, `history-limit`, and `error`, which point to slow
pages, failing modules, or page code that fights the swap; `history-limit`
means the page wrote browser history too often, for example an island that
replaces the URL on every keystroke. See
[Swap stability](/en/docs/frontend/url-state-and-navigation#swap-stability).

## Inspect routes and background work

Route telemetry uses the route template, not the concrete URL. This keeps one
series for `/api/inventory/items/:id`.

When no application reported a template (unmatched route, upstream failure,
or an app without the platform middleware), the gateway derives one with the
[shared path redaction](/en/docs/platform/logging). It also replaces numbers
with `:n`, keeps at most eight segments, and reports `(other)` after 200
distinct derived templates per app.

The gateway logs `Upstream unavailable` for unreachable apps,
`Upstream connection closed` for peer closes, `Upstream timed out` for its
request deadline or Bun's socket timer, and `Gateway resources exhausted` for local port or file
descriptor exhaustion. These logs carry the same redacted template without
the 200-template limit, the error type, and a transport error code where
available, such as `ECONNREFUSED` or `ENOTFOUND`. They never include the error
message or the query. A close or failed request alone does not mean the app
is unavailable; see [Silent HTTP requests](/en/docs/operations/scaling-and-shutdown#diagnose-silent-http-requests)
for status and telemetry codes.

When a client disconnects before the application answers, the gateway cancels
the upstream request and records status 499 with the derived template. Such a
request counts toward the HTTP error percentage (status 400 or higher), but not
as a server error or an upstream failure, and it writes no log.

Sort by error rate to find unhealthy routes. Sort by requests to find the
highest traffic.

For background work, inspect the latest run and then its history. A stuck run is
an abandoned span, not proof that a worker is still active. The Sync page lists
queue, job, and topic-consumer dead letters. Topic recovery targets the original
consumer; historical entries without the original replay metadata remain
inspectable but cannot be replayed. Use the separate NATS page for broker nodes,
storage, stream replication, and consumer backlog. Follow
[NATS operations](/en/docs/operations/nats-operations) for diagnostics access,
recovery, health webhooks, and independent outage monitoring.

Use the dedicated pages for:

- [jobs and queues](/en/docs/automation/jobs-and-queues);
- [workflow observability](/en/docs/automation/workflow-observability-and-testing);
- [notifications](/en/docs/platform/notifications).

## Inspect backfills

Open **Admin > Observability > Jobs** and select the **Backfills** type to find
recorded runs over existing data. Narrow by source, inspect the latest outcome,
then open its run history. The same read-only checks are available in the CLI:

```bash
cld admin jobs list --type backfill --window 7d --json
cld admin jobs runs --source auth:ipa:backfill --window 7d --json
cld admin jobs show <traceId>:<spanId> --json
```

The source example is Core's FreeIPA expiry backfill. Use the source returned
by `jobs list` for another operation and the run ID returned by `jobs runs`
for `jobs show`. These commands show retained diagnostic spans. Fast successful
backfills may appear only in Gateway Ops minute counts; an empty trace list
does not mean no producer ran. Mail's **Automations → Activity** reads its
mailbox activity journal and durable pump state, so successful backfills remain
visible for its 30-day activity window even when trace retention removes diagnostics.

Pump summaries include dispatched and failed counts. A completed producer can
still have unfinished or failed downstream jobs; for FreeIPA, also inspect
source `auth:ipa:backfill:account` and its dead letters. Use the owning app's
recovery controls rather than treating a trace as a resumable work item.
See [Tracing](/en/docs/platform/tracing#trace-backfills) for category selection
and automatic pump tracing.

## Read capability calls

Use **Observability > Capabilities** for the single history of dispatched
capability calls. The assistant, MCP, HTTP callers, and app-to-app mandates all
appear in the same list, so "what did an agent do, on whose behalf, and did it
work" is one question rather than one per surface.

The summary reports executions, failures, denials, destructive actions, and
average and 95th-percentile duration for the selected range, with per-app and
per-capability breakdowns limited to the 50 busiest entries. Filter by app,
capability, origin, status, user, destructive-only, and time range; every filter
and the keyset cursor stay in the URL. Opening a row shows its request ID,
actor, access subject, timing, error code, idempotency key, and the shape of the
input and result.

Rows carry correlation and shape, never payloads, and are pruned after 90 days.
Correlate an entry with application audit events and request logs through its
request ID, and follow an assistant call to **Admin > AI > AI Usage** for that
user. See [Capabilities](/en/docs/platform/capabilities) for the recorded fields
and status meanings. The same data is available at
`/api/gateway/capabilities`.

## Operate AI workloads

Use **Admin > AI > AI Usage** for bounded 24-hour, 7-day, 30-day, or 90-day
product and cost analysis. This is an AI administration surface rather than a
general observability page. It reports interactive turns, token and configured
credit usage, pricing coverage, model use, generation speed, per-user usage,
application capability calls and failures, mid-chat model switches,
application-launched chats, message ratings, and background AI failures.

Headline metrics and user/model comparisons combine chat and background inference.
Tool calls have separate counts and do not add inference charges. Missing token
or price measurements remain unavailable; reported zero values remain zero.
Credits follow configured model prices and are not a provider invoice.

Use the four views to inspect totals, compare users and models, read feedback,
and read fixed Cloud error diagnostics, without provider messages or response
bodies. User, model, provider-model and application
filters apply across views. Filter chips apply selections immediately; data
notes are expandable.
Lists have bounded pagination; range, filters and snapshot time remain in the URL.
Charts use UTC buckets with localized dates and zero for inactive intervals.
The same reports, filters and run details are available through the admin CLI.
See [AI usage and feedback](../ai/usage-and-feedback.md) for metric definitions,
attribution limits, API access and CLI examples.

Retrying or editing a message preserves previously recorded chat token and
credit usage. Workflow inference is counted once through structured accounting;
workflow task status and retries remain available in the workflow views.
Compaction appears as `chat-compaction` in **Background AI**.

Historical totals depend on retained source records and may omit unavailable
usage. They are an operational cost signal, not an immutable billing ledger.

The report uses durable AI facts and does not expose prompts or private message
content. Background records contain task, application, model, usage, duration,
repair information, and bounded error metadata. Feedback reasons and comments
are visible to administrators.

Monitor:

- queued, running, failed, and attention-needed turns;
- provider latency and errors;
- token usage;
- tool duration, approval, timeout, and failure;
- worker lease recovery;
- conversation file size;
- structured-task repair and failure counts.

Cloud tracing records model and tool metadata. It does not record prompt or
output content by default.

Set provider, tool, output, file, and worker limits before production. Test
provider failure, stream reconnect, abort, approval denial, and worker restart.

See [Chat interface](/en/docs/ai/chat-interface) for browser state and
shared chat components.

## Scrape platform metrics

An administrator reads the metrics in the browser, and a monitoring system reads
`/metrics` with the API key of a service account of the metrics. Give each monitoring
system an account of its own, so that you can stop one without the others.

1. Open **Admin > Observability > Metrics** and create an account under
   **Service accounts**. Only administrators can do this. You can also use the CLI,
   which writes the key to a new file that only you can read:

   ```bash
   cld plugins install service-accounts
   cld service-accounts add gateway-ops.metrics cloud --name "Prometheus" --out ./metrics.key
   ```

   The key ends after 90 days. `--expires never` creates one without an end.

2. Send the key as a Bearer token to `/metrics`, from Pulse or from a
   Prometheus-compatible collector:

   ```yaml
   scrape_configs:
     - job_name: cloud
       scheme: https
       metrics_path: /metrics
       authorization:
         credentials_file: /etc/prometheus/metrics.key
       static_configs:
         - targets: ["cloud.example.org"]
   ```

The account needs no further access. It can read the metrics and what is public in Cloud,
and it opens no page of the administration. Only its API key works: an OAuth client that
signs in as this account gets `403`.

To replace a key, open its account and choose **Replace**, or run
`cld service-accounts replace-key`. The old key stops at once. Accounts of metrics tokens from
before stand in the same list, see
[Metrics tokens go on by themselves](/en/docs/operations/deployment-upgrades#metrics-tokens-go-on-by-themselves).

If Pulse reaches `/metrics` through an internal address, a Cloud admin releases
the host or `host:port` for that base under **Administration → Pulse → Internal
targets**. For example, release the gateway service name and port used by the
metrics source. When you withdraw the release, the next scrape is blocked.

Gateway Ops caches each snapshot for 15 seconds and shares concurrent refreshes.
Collectors have bounded response times. A timed-out collector keeps its execution
slot until its underlying work finishes; later scrapes report it unavailable
instead of starting overlapping work. This limit applies per Gateway Ops process.
Other collectors continue to report their results. Check
`cloud_metrics_collector_success` to distinguish a partial scrape from a healthy
one, even when the HTTP response succeeds.

Redis metrics contain aggregate keyspace, expiry, and sampling counts. Raw keys
and dynamic key-prefix labels are not exported; inspect prefix samples on the
administrator-only Redis diagnostics page. The former
`cloud_redis_prefix_sample_keys` series is removed; use `cloud_redis_keys_total`
for total key counts by database.

## Alert on user impact

Useful alerts include:

- gateway cannot reach a required application;
- a required application disappears from the registry;
- the orchestrator reports too few healthy replicas;
- route error rate or latency exceeds its threshold;
- background work is failed or stuck;
- Postgres or Valkey is unavailable;
- delivery queues grow without progress.

Alert on sustained conditions. A single failed request is not deployment
health.

## Recover unreadable log retention

Gateway Ops log settings show a warning if `logs.retention_days` cannot be
read. Select **Replace stored value: Retention (days)** before saving a new
period, or ask the operator to restore access. A failed save keeps the dialog
and entered period open. The log-retention GET returns `unreadable`; its PUT
requires `replaceUnreadable: true` to replace an unreadable saved period and
otherwise returns HTTP 409 `setting_unreadable`. After this response, the
dialog refreshes the warning and replacement choice while keeping the entered
period.

## Retention and disk space

Core's log-cleanup job runs every five minutes. `logs.retention_days` defaults
to 30 days. Log deletes commit at most 10,000 rows per batch and yield after 30
seconds; the next tick resumes from the remaining rows. The same job then removes
expired traces and minute rows. The size limit of traces has a job of its own that
runs once an hour, see
[trace retention](#background-success-counts-and-trace-retention). Gateway Ops cleans request telemetry in
batches of the same size, with a 15-second pass budget per table.
Telemetry statements have a 10-second server timeout and a one-second lock
timeout; conflicting rows are skipped and retried on a later tick. No table
rewrite runs automatically.

In **Observability > Jobs**, inspect source `app:logs:cleanup` for logs and
expired traces, `app:traces:size` for the size limit of traces, and `gateway:telemetry:cleanup` for request telemetry. Log progress is
recorded under source `logging`; `complete: false` means the pass yielded with
work remaining. Check that successive passes reduce the backlog; failed runs
retain their error. Actual drain rate depends on storage, row size and
competing traffic.

Normal deletes and autovacuum make freed space reusable inside PostgreSQL; they
do not usually shrink table files on disk. After clearing a large historical
backlog, an operator can plan `VACUUM FULL logging.trace_spans` (and the affected
event/log tables) during a maintenance window. It rewrites the table, needs
additional disk space and takes an exclusive table lock that blocks reads and
writes. `pg_repack` is an optional online alternative with its own prerequisites,
extra space requirements and brief exclusive-lock phases. Verify those limits,
backups and the available disk budget before either operation. Cloud never
starts either operation automatically.

## Query budgets on large installations

Retained log and trace totals are PostgreSQL row estimates, refreshed by
`ANALYZE`/autovacuum; they can lag behind inserts and deletes. Activity summaries,
source selectors and default lists cover the last 24 hours. A selected time
range bounds duration percentiles. Abandoned-span counts use at least a
24-hour lookback so short activity windows still show stuck runs. Choose a
longer supported range when investigating an older incident.

Gateway Ops shares a five-second query budget across each read request,
including pool acquisition. Logs, traces, browser metrics and route-rollup
reads also have server statement and lock timeouts. A client disconnect cancels
active PostgreSQL work through a separate control connection, so cancellation
can proceed even when the application pool is busy. If the control path fails,
the server statement timeout still stops the query. The overview reports an
unavailable section when a read fails; retry or select a shorter range.
