---
title: NATS operations
navTitle: NATS operations
section: Operations
order: 1165
description: Inspect NATS infrastructure, investigate Sync failures, and configure independent outage monitoring.
tags: [nats, sync, observability, operations]
updated: 2026-12-29
---

# NATS operations

Use **Observability → Infrastructure → NATS** (`/admin/observability/infrastructure/nats`) to
inspect broker infrastructure; its system-account connection is set up under
**Diagnostics access** (`/admin/observability/infrastructure/nats-access`). Use
**Observability → Sync** (`/admin/observability/nats/sync`) to investigate
application work and perform supported recovery actions. These pages require
administrator access.

For cluster provisioning, persistence, payload limits, and coordinated
upgrades, follow [Deployment requirements](/en/docs/operations/deployment-requirements).
The NATS page is read-only: it does not change configuration, delete resources,
or acknowledge work.

## Find the affected work

Both pages show the snapshot time and a **Refresh** action. They do not
continuously monitor the installation. Reload after a recovery action or when
comparing whether a backlog is shrinking.

On NATS, filter by app owner, namespace, resource name, or problems. Filters
apply to a bounded account scan before pagination. An incomplete scan is marked
partial; its counts describe only the resources that were inspected. Metadata
replication is the cluster's state, while RAM and storage usage belong to each
node. Select a stream to inspect consumer backlog and acknowledgments.

On Sync, filter by app ID, resource ID, or problems. The overview samples failures
per store. Open a store to page through older retained failures without deleting
newer entries. Store pages are ordered by broker sequence, oldest first. Each
page is a new snapshot: concurrent processing or deletion can change the list.
Open **Details** to read the message ID, tenant, original topic consumer and event,
error, and a bounded payload preview. The stored message is unchanged.

For schedules, check handler availability and the last completed run. **Run now**
asks for confirmation, reports acceptance, and waits briefly for the outcome.
If the run is still pending, use **Check result**; this does not start another
run. An unavailable result is not reported as success. The UI reuses the request
ID when retrying an unconfirmed submission within the current page.

## Read diagnostics with the CLI

Use the same administrator identity as the UI. OAuth reads accept `read` or `admin` scope and check the person's current administrator role. Sync recovery actions still require `admin` scope;
[obtain a short-lived approved login](/en/docs/operations/cli-administration#approve-a-dangerous-action). JSON diagnostics use `/api/gateway/nats` and `/api/gateway/sync`;
the CLI handles authentication and URL encoding.

```bash
cld admin nats status --json
cld admin nats streams list --app mail --namespace dev --problems --limit 20 --json
cld admin nats consumers list <stream> --json
cld admin sync status --json
cld admin sync resources list --app mail --problems --json
cld admin sync dead-letters list <app> <queue|job|topic> <store> --limit 20 --json
cld admin sync dead-letters get <app> <queue|job|topic> <store> <message> --sequence <streamSequence> --json
cld admin sync schedules list --app mail --json
cld admin diagnose --include sync,nats --json
```

Pass the returned `nextOffset` as `--offset` for NATS, or `nextCursor` as
`--cursor` for a Sync store. Queue and job detail lookups require the entry's
`streamSequence`; topic details use the message ID. `--json` retains snapshot,
completeness, and pagination metadata. List commands also support `--jsonl`:
a typed `snapshot` record precedes the selected records. Do not treat incomplete
or unavailable results as an empty, healthy installation. Diagnostic bundles
omit Sync payload previews.

Recovery commands require `--yes`. Queue/job requeue creates a new idempotency
key; topic replay targets its original consumer. Check the failure first.

```bash
cld admin sync dead-letters requeue <app> <queue|job> <store> <message> --yes
cld admin sync dead-letters replay <app> <store> <message> --consumer <consumer> --tenant <tenant> --yes
cld admin sync dead-letters delete <app> <queue|job|topic> <store> <message> --yes
cld admin sync schedules run <app> <scheduler> <schedule> --request-id <stable-id> --yes
cld admin sync schedules runs get <app> <scheduler> <schedule> <run-id> --timeout-ms 5000 --json
```

Reuse the same schedule request ID after an uncertain response. A returned run
ID means accepted work; `completed: false` means it has not settled yet.

## Give Gateway Ops access to diagnostics

Gateway Ops uses the installation's application-account connection to inspect
JetStream streams and consumers. Cluster-wide server diagnostics use a
separate system-account connection:

Open **Administration → Observability → NATS → Diagnostics access** and configure:

| Setting | Value |
| --- | --- |
| `gateway.nats_admin_servers` | System-account server URLs; empty disables cluster diagnostics |
| `gateway.nats_admin_access_kind` | `creds` for .creds file content, or `nkey` for a user NKey seed |
| `gateway.nats_admin_access` | **System access**: paste the complete .creds content or seed, stored as an encrypted secret |
| `gateway.nats_admin_tls_ca` | Trusted CA certificate or certificate bundle as PEM text; empty uses the default trust store |

Changing the server list discards saved system access and keeps cluster diagnostics off until you enter access again (or explicitly clear it for an anonymous connection), including changes through the settings API, CLI, or environment import.
Re-enter existing access once after updating so it is bound to the current server list.

Changes apply to the next diagnostics connection, including **Refresh**, CLI
reads, metrics collection, and health checks. When changing the access format,
replace System access too; a mismatched format keeps cluster diagnostics off.
Use `tls://` server URLs when using TLS with the default trust store. A custom
CA enables TLS on the diagnostics connection.

If the saved settings cannot be read, cluster diagnostics report unavailable
and omit `cloud_nats_cluster_configured` until the configuration is known.
Application-account inventory and consumer metrics continue independently.

System credentials belong only to Gateway Ops. Do not distribute them to other
Cloud applications or replace application-account credentials with system
credentials. Never place their contents in Compose, Git, or support reports.
The secret is hidden in administration responses and cannot be read back there.

For this release, `NATS_ADMIN_SERVERS`, `NATS_ADMIN_CREDS_FILE`,
`NATS_ADMIN_NKEY_SEED_FILE`, and `NATS_ADMIN_TLS_CA_FILE` are deprecated startup
imports. Missing settings import server URLs and **file contents**, including
the access format. Stored rows always win, including empty or unreadable rows.
Unreadable files produce a warning naming the variable and path and prevent
an incomplete bootstrap from enabling diagnostics. Correct the mount and
restart Gateway Ops, or save the settings in Administration. Remove the old
environment values and mounts after checking the imported settings and
refreshing the NATS page. Resetting a setting while the old environment is
still present allows it to be imported again at the next startup.

The diagnostics identity needs permission to request
`$SYS.REQ.SERVER.PING.JSZ` and `$SYS.REQ.SERVER.PING.VARZ` and receive inbox replies.
Grant only these diagnostics permissions; do not use an unrestricted system identity.
The node table shows process RAM from VARZ, including buffers and caches.
JetStream memory-storage metrics measure memory-backed streams separately;
these can be zero when streams use file storage.
Storage columns combine usage, the configured limit, and percentage used.
Standalone JetStream nodes have no metadata Raft group. A complete standalone
snapshot is healthy and emits no metadata replication metrics.

Metadata replication status comes from the elected leader: followers omit the
replica list. Green means synchronized, orange means behind or unknown, and red
means a reported missing leader, missing replica, or offline replica. If the
leader snapshot is unavailable, replication is unknown and cluster snapshot
metrics report incomplete diagnostics. JetStream inspection uses
the application account's `$JS.API.STREAM.LIST` and
`$JS.API.CONSUMER.LIST.*` requests. The page does not display payloads,
subject filters, credentials, or raw broker errors.

See [Runtime configuration](/en/docs/operations/runtime-configuration) for
the complete environment contract. If cluster diagnostics are not configured,
the page distinguishes that state from an unavailable broker.

For development credentials and Compose setup, see
[Monorepo development](/en/docs/operations/monorepo-development#configure-local-nats-accounts).

When a shared-text document topic requires lifecycle storage that is absent or
smaller than its declared budget, Health and health webhooks show `Shared text lifecycle
<log-id> reservation is not ready`. Check the file-store and account reservation
limits. Mail retries preparation with backoff capped at 30 seconds; a successful
reservation clears the signal without restarting Mail. If the broker cannot be
queried, the existing incomplete inventory signal remains visible.

## Inspect a failing deployment

Start with the responding NATS nodes, then inspect the affected stream and its
consumers. Check storage usage and limits, stream leadership and replicas,
pending acknowledgments, redeliveries, and consumer backlog. A consumer with
pending work is not by itself evidence of failure; compare progress over time
and inspect the owning application's logs.

Stream and consumer lists are paginated; select a stream to inspect its
consumers. Unknown measurements remain unavailable rather than becoming zero.
An incomplete or unavailable
inventory does not prove that no resources or failures exist. The Sync page
reports the runtime of the responding application process, not every replica
of that application. Handles created on first use appear there only after
that use.

Keep streams and application data when investigating errors. Removing a
stream deletes retained work and can make unsnapshotted notebook edits
unrecoverable. For `ResourceDriftError`, follow the release's specific recovery
instructions rather than deleting a namespace to make readiness pass.

### Topics that keep events until the application prunes them

Some document logs, such as the shared Mail draft log, must keep every
accepted event until the application has stored a covering snapshot. Their
topic is declared to reject new events when full, and it has no age limit. An
older stream for the same topic may still discard its oldest events and
expire them after a few days. On the first use after the upgrade, Cloud
changes that event stream **in place**: it stops discarding the oldest events
and removes the age limit. The stream keeps its name, byte limit, events and
sequences, so cursors that applications store stay valid. The application
logs `Changed a Sync topic to keep its events until the application prunes
them`. Any other difference still fails with `ResourceDriftError` and changes
nothing. That includes a dead-letter stream that would still differ
afterwards, for example one that holds more than its new byte limit.

This is a runtime contract change. After the change, a process of an older
release that still declares the old policy reports `ResourceDriftError` for
that topic. Deploy the release to every instance of the application, and do
not roll back to an older release, without first following that release's
recovery notes. Events that the old policy already removed stay gone. Each
application decides what that means for its documents; for Mail, see
[Outgoing mail operations](/en/docs/operations/outgoing-mail). A log that is
full rejects new writes until the application prunes covered events. Never
purge or delete such a stream by hand to free space.

## Restart NATS and applications together

Applications and the gateway do not need to start after NATS. They wait for
NATS and JetStream when they start: after a host restart, a process that
comes up before NATS logs `NATS or JetStream is not ready; retrying` with the
reason, such as a refused connection, an unknown host, or
`JetStream system temporarily unavailable`, and continues once JetStream
answers. It reports readiness only after that. Rejected credentials and a
missing credentials or CA file are retried the same way, because an
authorization service or a mounted secret can still be starting; check the
logged reason when the wait does not end.

A process that gets no answer within five minutes exits with status 1. Give
every service a restart policy, such as `restart: unless-stopped` in Compose
or the default `Always` in Kubernetes. Repeated restarts with this error mean
that NATS or its JetStream cluster is not recovering; inspect the NATS nodes
before the application.

### When NATS stops answering during a start

An application that has reached NATS still needs the app registry several times
before it is ready: to read the registered apps, to register itself, and to
prepare its streams. When NATS does not answer one of these requests, the
application tries again after about 2 seconds, then after longer pauses of up to
15 seconds. The pauses are random, so applications that started together do not
ask again together. Each failed attempt logs
`The app registry did not answer; trying again` once, with the step and the
reason. When NATS answers but refuses the request, for example because
`SYNC_REPLICAS` is higher than the number of NATS nodes, the start ends at once.

All these steps together may wait for **120 seconds**. Then the process logs one
line, with the last error in its metadata, and exits with status 1:

```text
App "mail" stops: the app registry in NATS did not answer for 120 seconds while it waited to register the app
```

During the wait, nothing listens on the application's port. The health check
fails, Docker shows `starting`, and the gateway has no route to this instance.
The limit is shorter than the health check of the supplied Compose files, which
reports `unhealthy` after 90 failed checks, about 180 seconds. An application
that takes less than a minute for the rest of its start therefore ends, and
starts again, before Docker reports it as unhealthy. If you write your own
health check or a Kubernetes startup probe, allow at least 180 seconds.

The wait covers what the platform asks of the registry. An application's own
`lifecycle.start` hook runs once: when one of its requests to NATS gets no
answer and the hook does not handle that, the process exits with status 1. The
restart policy starts it again, and the new process waits for NATS as described
above.

### When NATS stops answering later

After a successful start, the NATS client keeps reconnecting for the life of
the process. When an outage keeps the application from renewing its
180-second registry lease, it exits shortly before the lease expires, about
165 seconds after its last successful renewal. Its next start waits for NATS
again. Until then, the application keeps running: it watches the registry again
after each timeout and logs `Registry watcher failed; restarting`.

A broker can also stall briefly without an outage, for example while a
snapshot backup freezes its file system. Requests then time out until the
broker answers again. Short-lived work that hits such a timeout fails and is
retried as its job or queue allows.
Mail's IMAP push listeners retry lease renewals that got no answer. They
stop only when the lease could run out before a renewal succeeds, or when
NATS answers that the lease could not be extended, for example because
another process holds it. Stalls that repeat at the times of a backup
schedule point to that schedule.

NATS holds data that is not in Postgres yet, so it belongs to every
[backup of Cloud](/en/docs/operations/back-up-and-restore). Restore both from the
same moment.

## Alert on dead letters and broker health

Configure health webhooks under **Observability → Alerts & webhooks**. The existing
`gateway.health_check_schedule` setting controls evaluation; its default is
every five minutes. The webhook's scope, minimum status, change behavior, and
repeat settings still apply.

A nonempty Sync dead-letter store raises an error for its owning application.
Failures without an identified application owner affect infrastructure health.
Missing stream leadership or an offline replica raises an error; lagging or
not-current replicas raise a warning. An incomplete or unavailable inventory
raises a warning instead of reporting zero failures. Broker infrastructure
signals also apply to webhooks scoped to particular applications. Shared-text
lifecycle streams raise a shared broker warning at 80% of their installed byte
limit. They also appear in the NATS **Problems only** filter, even without Sync
owner metadata. Increase their budget before lifecycle transitions fail; see
[Operate the lifecycle stream](/en/docs/data/shared-text-documents#operate-the-lifecycle-stream).
Leaving the optional system-account connection unconfigured is not itself an alert.

The checks and webhook delivery use NATS. During a complete broker outage,
Cloud cannot guarantee delivery until the broker recovers. Run an external
monitor on its own schedule and alert on failed scrapes, broker availability,
storage pressure, and replication health. Cloud's `/metrics` endpoint uses
the credentials managed under **Observability → Metrics**; monitor collection
failures as well as the returned measurements.

Useful scrape signals include:

| Metric | Meaning |
| --- | --- |
| `cloud_nats_cluster_configured` / `cloud_nats_cluster_up` | Whether system diagnostics are configured and complete |
| `cloud_nats_inventory_up` | Whether the account stream inventory is complete |
| `cloud_nats_consumer_inventory_up` | Whether consumer pagination completed within the scrape budget |
| `cloud_nats_node_storage_bytes` / `cloud_nats_node_storage_limit_bytes` | Physical node usage, including replicas and all accounts |
| `cloud_sync_dead_letters` | Retained transport failures, grouped by namespace, owner, and kind |
| `cloud_sync_streams_replication_unhealthy` | Streams with missing or lagging replicas |
| `cloud_sync_consumers_pending` / `cloud_sync_consumers_ack_pending` / `cloud_sync_consumers_redelivered` | Consumer delivery counters, grouped without per-note labels |

Incomplete inventories omit aggregate totals instead of presenting partial
counts as complete. Node storage and logical stream storage measure different
things and must not be added together.

## Recover failed application work

On **Sync**, inspect a dead letter and the owning application's error before
retrying. Fix the cause first. Transport recovery does not replace an
application's separate recovery process for failed workflows or database
outbox entries.

Queue and job recovery submits another attempt. Topic recovery invokes only
the original consumer's handler; it does not republish the event to every
subscriber. The original event identity is retained so the receiving handler
can deduplicate effects. Delivery remains at least once.

Topic replay requires retained original sequence and timestamp metadata and
an active consumer that supports recovery. Older entries without that metadata
remain available for inspection and deletion, but cannot be replayed through
Sync. Failed or timed-out recovery retains the dead letter. Inspect the result
and the application's durable state before trying again; deleting an entry
removes recovery evidence without repairing the failed effect.

## Upgrade to Sync 7.2.0

Before deploying Cloud with Sync 7.2.0, check any subject-restricted application
credentials supplied through `NATS_CREDS_FILE` or per-service overrides. In
addition to existing scheduler permissions, grant these publish requests for
each scheduler the application owns, with inbox replies allowed:

| Request | Resource |
| --- | --- |
| `$JS.API.STREAM.MSG.DELETE.<scheduler-stream>` | Scheduler stream, named `S6_S_<hash>` |
| `$JS.API.STREAM.MSG.GET.<scheduler-kv-stream>` | Scheduler KV stream, named `KV_S6_SK_<hash>` |

Scheduler deletion also rejects existing `STREAM.PURGE` and `CONSUMER.DELETE`
permission or cleanup failures that Sync 7.1.1 swallowed. Keep those existing grants
and repair any denial before retrying cleanup.

Keep existing `STREAM.MSG.GET` access on the scheduler stream too. Resolve exact
resource names from the account's Sync inventory; keep grants within the
application's resources. The repository's generated DEV and TEST users have no
subject restrictions and need no permission change. Their storage quotas are
separate from API permissions. Production Compose mounts operator-supplied
credentials; it does not define or update their grants. The separate system
diagnostics identity does not execute application schedulers and needs no new
grant.

During a rolling upgrade, older replicas can recreate a deleted consumer. Keep
the exact retired schedule IDs and repeat their deletion after all older
replicas stop, even if the definitions no longer appear in `list()`. Confirm the
consumer and old scheduled work are gone. A successful delete during the mixed
version period is insufficient. Coordinate deletion and same-ID recreation
across replicas when old handlers or history must not overlap new work; see
[scheduler lifecycle limits](/en/docs/automation/schedulers#delete-and-recreate-a-schedule).

Core's retired chat timers and Mail's retired rule broker now clean up in the
background on every replica. Failures are logged and retried without preventing
current application workers from starting. Mail reads at most one history page per
pass, preserves successful cancellation progress, and stops its cleanup interval
after both schedule and backfill retirement succeed; database retirement fences still
prevent old execution. Code reconciliation retains failed deletion IDs
for the next pass. A retained deletion can race another replica's same-ID recreation
and delete that new definition until reconciliation restores it. Coordinate these
operations when an interruption is unacceptable. Those pending IDs live in the process: if it exits before
cleanup succeeds, repeat deletion of the recorded exact IDs after fixing the
broker or its permissions. Do not rely on `list()` to discover partial cleanup.

Allow shutdown time for reserved broker work: worker drain may take its
`timeoutMs` plus a one-second settling period even with no active handler. A
process drain result of `timedOut: true` requires attention even when `aborted`
is zero; Cloud logs this as a shutdown-budget error. Keep NATS and handler dependencies available until drain settles.

## Upgrade to Sync 7.3.0

Deploy the updated Cloud images to every application instance before cleaning
up old ephemeral delete markers. Sync 7.3.0 keeps continuously live keys visible
while their leases are renewed. New explicit deletes expire after the bucket's
watch-resume window; stored delete markers from older versions do not change.
Those older markers need a one-time cleanup so snapshot cost does not grow
with every past restart, editor lease or presence session.

### Check access and listing limits

Subject-restricted application accounts need `$JS.API.STREAM.INFO.<kv-stream>`
and `$JS.API.STREAM.MSG.GET.<kv-stream>` publish permissions, with inbox replies,
for each KV stream they read. Use the exact `KV_<bucket>` names from inventory.
The cleanup identity additionally needs `$JS.API.STREAM.PURGE.<kv-stream>` for
its selected buckets. Use application-account access, not the separate system
identity used for server diagnostics. Generated DEV and TEST users have no
subject restrictions; operators manage production grants.

KV snapshots, key lists and scheduler `list()` now reject an index larger
than one server page with `SubjectIndexOverflowError`, before returning partial
data. The limit is NATS's `JSMaxSubjectDetails` (100,000 subjects in NATS 2.14),
including live keys and retained markers matching the tenant filter. A key
prefix does not reduce this index. An error is not an empty list. Remove eligible legacy
markers with the procedure below. If live keys and recent churn alone exceed
the limit, involve the application author to partition the resource rather
than deleting live state. Pump workers still start for retained wake-ups when
startup reconciliation hits this limit. Cloud records a `sync` error log
with `phase: startup_reconcile`, `code: SubjectIndexOverflowError`, bucket,
subject total and limit. Check this log even when the worker is running:
startup reconciliation did not complete. Explicit reconciliation still fails
until the index fits.

Scheduler inspection also retains stored definitions whose cron or time zone
cannot be evaluated. Cloud's Sync schedule API keeps valid definitions in
`schedules` with the unchanged `SyncScheduleView` contract (`nextRunAt` is a
string). The additional `invalidSchedules` array contains
`SyncScheduleProblemView` entries: the definition without a next-run date and
its `configurationError`. The operations screens and CLI show both. OAuth
credentials without `admin` scope, including delegated invocations, see a
redacted error and metadata. Correct invalid definitions through their owning
application. Older Gateway Ops instances continue reading valid schedules and
ignore the additional problems array during a rolling upgrade.

Before workers start, Core normalizes existing Gustav alarm weekday ranges such
as `5-1` to explicit lists (`5,6,0,1`) at each startup, preserving their next
occurrence and legacy step semantics. This includes the former Sunday-only
meaning of `0-7` and the extra Sunday in stepped ranges such as `2-7/2`.
The scan filters for stored weekday ranges, so later starts also cover values
written by older replicas during a rolling upgrade. Edits, ticks and API
reads also normalize those legacy values before using them, covering writes
that arrive after the startup scan. New alarms store
Sunday-ended ranges explicitly using the current cron semantics, so a later
startup does not reinterpret them.

Each application's settings startup normalization also
rewrites its registered encrypted cron values once and invalidates their cached
values. New cron settings use the shared validator and reject descending
ranges instead of silently falling back to defaults. Deploy the Core migration
before starting the updated alarm tick.

### Remove legacy ephemeral delete markers

Use the maintenance command from the
[Sync 7.3.0 source checkout](https://github.com/k2b-dev/sync/tree/sync-v7.3.0),
not the Cloud checkout or the published npm package. Install that checkout's
dependencies with `bun install --frozen-lockfile`. The command does not run
as part of deployment or application startup.

1. Confirm all writers use Sync 7.3.0 or later. In the NATS inventory, record
   each exact ephemeral stream name, namespace, owner and resource ID. Resolve
   actual names from metadata; do not guess the hashed bucket suffix. Cover
   these Cloud resources in each installation namespace:

   | Owner | Resource ID | State |
   | --- | --- | --- |
   | `cloud` | `cloud-apps` | Heartbeat registrations, including `instances/` keys |
   | `cloud` | `cloud-capabilities` | Capability registrations |
   | `cloud` | `gateway-route-snapshots` | Gateway registrations, including `instances/` keys |
   | `mail` | `mail.draft-leases` | Draft editor leases |
   | `mail` | `mail.conversation-presence` | Conversation presence |
   | `notebooks` | `notebooks.presence` | Notebook presence |
   | `cloud` | `cloud-ai-conversation-watchers` | AI conversation watchers |

   Also inspect `cloud-maintenance` and `cloud-quiesce` (owner `cloud`) when
   present. Inventory can be partial;
   finish discovering the affected streams before treating an absent row as
   an absent bucket. For a stream named `KV_<bucket>`, pass only `<bucket>`
   to the cleanup command.
2. In the Sync checkout, set the command's connection variables for that
   installation. Supply credentials through a file, keeping secret contents
   out of command arguments and reports:

   ```bash
   export SYNC_NATS_SERVERS='<application-account NATS URLs>'
   export NATS_CREDS='<path to application-account .creds file>'
   bun scripts/purge-ephemeral-deletes.ts --bucket <bucket> --max-subjects <visit-bound>
   ```

   This previews eligible markers. Choose a subject-visit bound for one
   maintenance invocation; it is not a bucket-size limit. The command handles
   indexes larger than a server page and checks Sync's ephemeral ownership
   metadata before changing anything.
3. Apply to one selected bucket, starting at offset zero:

   ```bash
   bun scripts/purge-ephemeral-deletes.ts --bucket <bucket> --max-subjects <visit-bound> --apply
   ```

   Repeat with `--offset` set to the returned `nextOffset` until `complete`
   is true. Purges shift the index, so `nextOffset` can remain zero while work
   remains. Only TTL-less DEL markers older than the bucket's resume window
   are removed. Live values, fresh markers and later concurrent writes remain.
4. Verify with a new preview traversal from offset zero, following its
   `nextOffset` until `complete`. Concurrent churn can cause omissions or
   revisits, so a completed traversal is not an atomic scan. If any invocation
   reports eligible `candidates`, repeat the bounded apply and verification
   passes. Then refresh application readiness and Sync/NATS diagnostics.

Keep the per-bucket results with the upgrade record. Do not delete a stream,
purge live subjects, or apply this command to scheduler, pump or mutex buckets
as a substitute for this cleanup.

## Upgrade to Sync 7.4.1

Sync 7.4.1 changes how a worker stops, and it needs one more permission when you
restrict the subjects of an application's NATS account. You migrate nothing, and
older and newer instances can run side by side.

### Check access of restricted accounts

If an application's account may publish to every subject, as the generated DEV
and TEST users may, you have nothing to do.

Otherwise grant this publish request, with inbox replies allowed, before you
deploy:

| Request | Bucket | Calls that fail without it |
| --- | --- | --- |
| `$JS.API.STREAM.MSG.GET.KV_<bucket>` | Every ephemeral bucket in which the account renews or deletes entries, `KV_S6_E_<hash>` | `touch()`, `delete()` |
| `$JS.API.STREAM.MSG.GET.KV_<bucket>` | Every pump bucket that the account uses, `KV_S6_P_<hash>` | `start()`, `get()`, `cancel()`, and the pump's workers |

These calls now ask the leader of the stream, because a replica that lags could
report a live entry as missing. An account that reads ephemeral snapshots or runs
pump workers already needs the same grant. An account that only renews or deletes
entries, or only starts a pump, needs it now. Keep
`$JS.API.STREAM.INFO.KV_<bucket>` for the same buckets, and take the exact names
from the Sync inventory of the account.

Every application renews its registration this way. Without the grant, the
renewal fails, and the application can disappear from the gateway.

### What changes when a worker stops

A worker that stops now finishes the work that it has received. Before, it
dropped work that it had received but not begun, and NATS delivered this work
again only after the acknowledgement wait: a mailbox could wait three minutes for
its next change. Now:

- A handler can begin shortly after `stop()`. `drain()` waits for it.
- A stop can take up to a quarter of a second longer when the worker has just
  asked NATS for work.
- Within one process, the next worker of the same job, queue, topic consumer,
  scheduler or pump starts only after the old one has finished.
- A worker that does not finish within its budget does not hold up the process.
  The error `Sync drain exceeded its shutdown budget` names it under `workers`,
  for example `job mail:execute-command`.

One case remains in a cluster: work that is published within about a millisecond
of the stop can still wait for the acknowledgement wait.

## Accept an updated installation

After the coordinated deployment, verify application readiness, NATS resource
health, normal domain operations, and restart recovery. Confirm that the
external monitor detects a broker outage and that configured health webhooks
reach their intended destination. Code checks and a healthy local development
stack do not constitute production acceptance.

Retain the recovery point and old broker resources until the deployment's
migration checks pass. See the
[notebook snapshot cutover](/en/docs/operations/notebooks-snapshot-cutover)
before removing historical notebook streams. Notebooks retires its per-note
document topics itself; the
[Notebook document log](/en/docs/operations/notebooks-document-log) describes
how to observe that migration and how to recover an exhausted account.
