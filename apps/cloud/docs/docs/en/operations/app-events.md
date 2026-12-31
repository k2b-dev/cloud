---
title: Operate app events
navTitle: App events
section: Operations
order: 585
description: Inspect event subscriptions and deliveries, diagnose blocked handlers, and redeliver retained work.
tags: [events, operations, retries, retention]
updated: 2026-12-30
---

# Operate app events

Use `cld events` with an administrator profile to inspect the declared event
catalog, subscription readiness, and retained deliveries. The corresponding
Core endpoints under `/api/app-events` require administrator access.

## Roll out the next release

Deploy the updated Core first and let its migrations finish before deploying
event producers or subscribers. Check `cld events status` and the catalog before
enabling automatic provisioning. Producers require the Postgres event outbox and the updated platform
app-ID publisher binding;
Core needs the existing NATS JetStream service and storage for the budget below.

For Files, configure its Filegate URL, token and provider-specific roots before
enabling automatic homes. The Filegate integration was verified with version
7.1.0. Local users require the existing Linux identity configuration; IPA users
require FreeIPA availability and complete POSIX data. Enable `cloud.autoCreate`
and `freeipa.autoCreate` independently for the intended areas.

During rollback, stop event producers before rolling Core back. Keep the event
tables and stream: older code does not process the new event deliveries, and
stream retention continues to expire. Restore the compatible Core and producers
within the retained window, then inspect backlog and failures. If status reports
`gap_detected`, run the subscriber's domain reconcile; redelivery cannot restore
events that have expired. Rolling back code does not remove homes already
created or reverse completed handler effects.

Core also migrates `events.app_subscriptions.resource_binding` for
mandate-bound workload subscriptions. Roll out Core before enabling such
workloads. They use the existing delivery queue and retention budget. Ordinary
app subscriptions to resource events remain blocked. A resource delivery
cancelled with `resource_access_revoked` means its mandate or current read
access no longer permits delivery; redelivery never bypasses those checks.
Workload pause or revision replacement cancels pending deliveries with
`workload_changed`. Resuming starts a fresh subscription cutoff.

### Events that name a group

An application can say which larger thing an event belongs to, its
[group](/en/docs/platform/app-events#say-what-belongs-together). Releases from
before this field do not know it. Update Core first, as always. An application
may then be ahead of Core or behind it:

- **The application is newer than Core.** An older Core would drop the group. The
  application therefore keeps its events with a group in its outbox and sends
  them after Core is updated. The log says "App events wait to be published",
  and `last_error` of the row in `events.outbox` names the reason. Later events
  about the same subject wait too, so their order stays. Other events
  leave at once.
- **A subscriber is older than Core.** It refuses a field that it does not know
  before its handler runs. Core then sends the event once more without the group,
  in the same attempt.
- **The application adds or removes a group while events wait.** Each event keeps
  what it was published with. Core accepts it with or without a group, whatever
  the declaration says by now. Core refuses only a group of another application, with
  `reference_mismatch`, and `cld events status` lists that.

Mail names the conversation of every new message this way. If Mail is newer than
Core, new messages appear in Mail as usual. Their events wait in the outbox and
leave once Core is updated, so Code handles each message later, and once. Until
then, **Preview without effects** and **Catch up** for existing mail fail, because
the older Core refuses the field.

### Roll Core back while applications name groups

A Core from before this field cannot read an event that is already stored with a
group. After a rollback, it depends on where the event waits:

| Where the event waits | What happens |
| --- | --- |
| For delivery to an application | An application that knows the field gets the event with its group. One from an earlier release refuses it, and the delivery fails at once with `schema_mismatch`. |
| For delivery to Code | The older Core cannot start a run. After eight attempts, in just under two hours, the delivery fails with `attempts_exhausted`. |
| In a Code run that has not started | The run fails with `code_event_undeclared`. |
| In the outbox of its application | The application sends it, because the database stays as the newer Core left it. The event arrives without its group. If you roll the application back too, its older copy cannot read the event. The event then waits until a newer copy runs, and later events about the same subject wait behind it. |
| Not yet accepted by Core | The older Core accepts it, and it arrives without its group. This also holds for every event published after the rollback. |

Later events about the same subject wait behind a failed delivery. The same can
happen while an older and a newer copy of Core run side by side.

Before the rollback:

1. Stop the event producers.
2. Deliver failed deliveries again or accept that they stay, because events
   behind them stay `pending`.
3. Keep Core running until no Code run waits and both of these commands list
   nothing else:

   ```sh
   cld events deliveries --state pending
   cld events deliveries --state retrying
   ```

After the next update of Core:

1. List the failed deliveries with `cld events deliveries --state failed`. The
   newest comes first.
2. Deliver each one again with `cld events redeliver <delivery-id> --yes`, and
   start with the oldest. It then arrives as it was published: with its group, or without
   it at an application that does not know the field. The events that waited
   behind it follow. The limits in [Recover a delivery](#recover-a-delivery)
   apply.
3. Open each Code run that failed with `code_event_undeclared` and choose
   **Run again**.

An event that already arrived without its group stays without it.

## Inspect readiness and failures

Open **Administration → Apps** (`/admin/apps`), select an app and open **Events**
(`/admin/apps?app=<id>&view=events`) to inspect sent events, subscriptions and active
notification definitions; the app page itself shows the requested platform permissions. Deploying an app approves its declared
subscriptions; the detail view makes them visible rather than asking for a
second approval. Subscriptions first observed in the last seven days are marked
**New**. Blocked subscriptions show their reason and failed deliveries offer
**Deliver again** after the underlying problem is fixed. A sent event names its
group behind its subscribers if the application declares one.

The same administrator read is available from the CLI:

```sh
cld apps show filesv2
cld apps show filesv2 --json
```

`GET /api/app-events/apps/:appId` returns `{ app, access, sends, hears,
notifications, totals }`. It requires the administrator role and, for OAuth,
`read` or `admin` scope, checked against the person’s current role. Mutations
retain the explicit `admin` scope. Unknown app IDs return 404. Offline apps remain inspectable
while Core has declarations, subscriptions, notification definitions or access
records for them. Their saved, non-retired declarations remain visible; metadata
Core does not hold is unknown, with the app ID used as its name. An offline app's unknown
access rule is `null`; a live app without an access declaration is `legacy`.

Each detail list contains at most **100 entries**; `totals` shows each full
count so a truncated list is visible. `cld apps show` reports how many entries
each list omits; use `cld events subscriptions --app <app-id>` for the full
subscription list. Subscriptions appear newest first, sent events by type and
version, and notifications by ID. Each subscription includes
delivery counts for every state and at most **five** recent failed deliveries,
ordered by last attempt. Error text is limited to **1000 characters**. Their
delivery IDs work with `cld events redeliver <id> --yes` and the existing
redelivery endpoint. Subscriber counts include active and blocked subscriptions,
excluding cancelled ones. Notification labels and event titles use the request
locale where translations are available.

```sh
cld events ls
cld events subscriptions --app filesv2
cld events status
cld events deliveries --app filesv2 --state failed --limit 50 --offset 0
```

`ls` returns `{ events: [...] }`. Each event includes its full `type`, version,
title, description, full subject Type ID, place Type ID or `null`, group Type ID or `null`, automation
metadata, `dataSchema`, and subscribers, including their persisted state and
`firstSeenAt`. Offline applications remain in this administrative catalog. `--app` selects the publisher.

`subscriptions` shows subscription readiness and blocked reasons; `--app`
selects the subscriber. Applications receive service events only. An application's
subscription to a resource event stays blocked with `resource_events_unsupported`
by design; retrying or redelivering does not change that. Resource events go only
to subscriptions a person stands behind with a mandate, and each delivery checks
that this person may read the place.

`deliveries` accepts `--app`, `--state`, and `--event-type`.
Use `--offset` and `--limit` to page through retained work. Structured output
preserves `{ items, pagination: { offset, limit, total } }`, including in
`--jsonl` mode, where each page is one JSON line. Text output shows delivery
IDs, subscription IDs, states, attempt counts, and `heldBy`. A non-null `heldBy`
is the earlier unresolved delivery holding this subscription. Normal app
subscriptions order by subject and retain failed predecessors. Resource-bound
workloads order all subjects at their place while delivery is pending or
retrying. After bounded exhaustion, the visible failure still holds successors
of the same subject; different subjects can proceed. Explicitly replay the
failed predecessor successfully to release its subject successors.

These commands call the matching administrative endpoints:

| Command | Endpoint |
| --- | --- |
| `ls` | `GET /api/app-events/catalog` |
| `subscriptions` | `GET /api/app-events/subscriptions` |
| `deliveries` | `GET /api/app-events/deliveries` |
| `status` | `GET /api/app-events/status` |
| `acknowledge-gap --yes` | `POST /api/app-events/status/acknowledge` |
| `redeliver <id>` | `POST /api/app-events/deliveries/:id/redeliver` |
| `record <type> --shape-only` | `GET /api/app-events/record/:eventType` |

Spaces publishes `spaces.item.created`, `spaces.item.completed`,
`spaces.comment.created`, `spaces.item.updated`, and `spaces.item.due`.
Notebooks publishes `notebooks.notebook.created`, `notebooks.notebook.updated`,
`notebooks.note.created`, `notebooks.note.updated`, and `notebooks.comment.created`.
All are version 1 resource events with public refs. Only `spaces.item.updated`
carries data: `changed` lists `assignees`, `due`, or `status`, with no old or new
values. They are retained through the
normal event pipeline, but **are not delivered to app subscribers**. Retrying,
redelivering, or restarting does not remove the authorization block.

Spaces due events use the existing maintenance scheduler, once per minute, with
at most **524 tasks** across all replicas per UTC minute. The durable tick claim and
per-item, per-due-value receipt commit with the outbox. Retrying a failed batch
is safe; restarting does not forget receipts or pending deadlines. All-day
deadlines use midnight in `app.timezone` (UTC if empty or invalid); timed
deadlines use their instant.
Completed tasks, done columns, and calendar events are excluded. The first
successful sweep persists a start watermark: due events fire only for due times
reached after it. There are no events for tasks that were already overdue when
the first sweep ran, or due exactly at that watermark. Restarts retain the watermark and catch up later
deadlines. A burst of 500 tasks fits in one tick; larger backlogs need further
ticks. Moving a deadline into the future can emit again when that new due time
is reached; reverting to an announced value cannot. A new or changed due time
after the watermark fires once, on the next tick if it has already passed. Receipts are removed with their item. The scheduler's existing job
status and retry handling expose failures.

Contacts publishes `contacts.contact.created` and `contacts.contact.updated`,
with a public contact subject and book place. Creation data is empty; update
data contains only the changed field-group names. Content stays behind the
permission-aware capability readers. Normalized no-op writes emit no update.
Imports publish once for every committed entry, including when the import stops
early; idempotent replays add none. Moves publish only in the destination book.
See [Contacts event groups](/en/docs/platform/app-events#built-in-resource-events).

Note updates are trailing, bounded batches: Q = **30 seconds** quiet time,
W = **five minutes** until eligibility despite continuous edits, T = **one minute**
between sweeps, M = **four notes** per sweep across all replicas. A durable
Postgres tick claim prevents concurrent ticks and retries from spending a
second batch. Pending rows have a partial index; the sweep selects oldest
pending rows with `FOR UPDATE SKIP LOCKED` and atomically publishes and clears
each marker. Locked notes remain eligible. An outbox failure rolls back the
batch and tick claim, leaving markers for retry. Backlog and skipped row locks
can delay delivery beyond W; W bounds coalescing, not queueing time.

Creates, comments, item changes and completions are discrete facts retained in their domain
transactions. Their rates follow domain writes; one completion can emit both
`item.updated` and `item.completed`. Both APIs install the
shared `rateLimit()` middleware: by default 60 requests/s per session user or
client IP, configurable through `security.rate_limit_per_second`. That is not
an installation-wide event bound, and direct services and capability Actions
do not acquire that API throttle. Ordinary creates/completions affect one
item; notebook creation can also seed a welcome note, and missing note paths
can create up to 64 missing parents plus the requested note in one call
(2,000-character parent-path limit). Repeated
agent calls and multiple callers remain unbounded in aggregate. Notebook
metadata updates affect one notebook without note fan-out, so they remain
transactional too. Operators must budget all these writes together with Core
and other producers; the note sweep does not enforce the overall stream budget.

Chat also publishes `chat.message.posted` version 1 at an ordinary
`chat.conversation` place. It emits one transactional event per new text
message, including replies and capability posts. System lines and system
conversations, edits, deletes and retries are excluded; imports do not replay
old messages. Its readers and author/mention predicates are documented in
[Chat posted messages](/en/docs/platform/app-events#chat-posted-messages).
There is no aggregate publisher throttle. The existing limits of ten sends per
principal per conversation per ten seconds and 60 per principal per minute
bound individual writers, not installation throughput. Include Chat in the
same shared outage allocation as other producers.

## Recover a delivery

First fix the handler or its dependency and verify that the subscription is
ready. Inspect the retained delivery before redelivering it:

```sh
cld events deliveries --app filesv2 --event-type core.user.created --state failed --json
cld events redeliver <delivery-id> --yes
```

`--yes` is required because the handler can repeat effects. Redelivery is
bounded by retained state and the current subscription contract; it does not
repair an unsupported subscription. After the request, inspect the delivery
again to see whether it completed or failed. A successful redelivery request
starts a fresh 30-day retention window for unresolved work. Its event remains
available while the delivery still references it; completion uses the normal
seven-day cleanup window.

The worker makes at most **8 attempts**, with delays of **1 second, 5 seconds,
30 seconds, 120 seconds, 600 seconds, 1800 seconds, and 3600 seconds** between
attempts. The worker reads batches of **32** and runs at most **4** deliveries
concurrently. Handlers must be idempotent: delivery acknowledgement and a
subscriber's domain effect are not one transaction.

An offline subscriber keeps its active subscription and pending deliveries.
Core also creates deliveries for it while it is offline. Unreachable checks
wait 30 seconds, then double up to one hour without spending one of the eight
handler attempts. Only absence from the registry or a failure before connecting
counts as unreachable. A request timeout or a lost connection spends an attempt
and ends in `failed` after eight attempts (`handler_timeout` or `connection_lost`).
A stale subscriber answering HTTP 410 retries within the same eight-attempt
budget as `subscription_unavailable`. The subscriber answers after a 30-second
handler deadline; Core waits up to 45 seconds. A successful delivery wakes that
application's other unreachable deliveries immediately.

Only a live manifest that removes or replaces a subscription
cancels its backlog with `subscription_removed`.

Core persists event declarations after observing a live publisher. Publisher
restarts therefore do not block ingestion or subscribers. A declaration never
seen by Core gets two registration retries (1 and 5 seconds), then the event
is stored as `rejected` with `event_not_declared`. A live publisher removing an
event declaration retires it: existing subscriptions become blocked with
`event_not_declared`, and new events of that type are rejected. Offline
publishers keep their declarations. Reintroducing the declaration makes eligible
subscriptions active again.

`status` includes `rejectedCount` for retained rejected events and `rejections`
with the latest ten rejections (`rejectionLimit: 10`). Each entry contains only
`type`, `source`, `code`, and receipt `time`; no payload is returned. Use the code
to diagnose `invalid_envelope`, `event_too_large`, `invalid_declaration_schema`,
`schema_mismatch`, `reference_mismatch`, or `event_not_declared`. Malformed input
without a usable event ID is logged and acknowledged. Unknown fields at the top
level of an otherwise valid envelope are stripped for publisher compatibility.
Deterministic rejection does not hold up later ingestion; registry refresh
failures use persisted declarations. Gap checks run periodically, outside event
acceptance.

Status reports `gap_detected` when stream retention passes an unseen ingestion
sequence. `lastSequence` is the highest observed sequence; persisted holes can
predate it. Replayed and dead-lettered sequences count as seen.
After reconciling affected subscribers, clear the signal with:

```sh
cld events acknowledge-gap --yes
```

This administrator action records the acknowledged sequence range in the
audit trail and returns the broker to `ready`. It does not restore expired
events. Core ingests serially under normal operation; deliveries are ordered
by acceptance within each subscription and subject. Replaying ingestion dead
letters can accept older events later, so handlers must tolerate that order.

New page discussion posts publish one transactional event per post, without
comment text. Edits and deletions publish none. This discrete write rate shares
the aggregate capacity below; it does not use the coalesced note-update quota.

## Plan retention and outage capacity

The stream budget is shared by **all producers**. The producer fixture tests
measure compact JSON envelopes at **241 bytes** for `spaces.item.created`,
**243 bytes** for `spaces.item.completed`, **247 bytes** for
`spaces.comment.created`, **237 bytes** for `spaces.item.due`, **279 bytes** for
`spaces.item.updated` with all three change categories, **256 bytes** for either
note event, **254 bytes** for `contacts.contact.created`, **362 bytes** for
`contacts.contact.updated` with all ten groups, **262 bytes** for
`notebooks.comment.created`, and **264 bytes** for either notebook event
(six-character public IDs, a UUID event ID, fixed ISO timestamp, empty data
except the Spaces and Contacts changed-group lists, no cause). Mail's
`mail.message.received` fixture is **343 bytes** (**370** as `jsonb::text`), including
its UUID receipt reference and the conversation as its group. PostgreSQL
`jsonb::text` adds whitespace: **258–393 bytes** across these fixtures. Longer refs or an optional cause increase the size; the platform maximum remains
**4096 bytes** in PostgreSQL `jsonb::text`.

Chat's `chat.message.posted` fixture is **374 compact / 405 jsonb-text bytes**
with a service-account author and no mentions, root or cause. A reply with 20
service-account mentions is **1829 compact / 1942 jsonb-text bytes**, before
an optional cause. The maximum-mention fixture stays below the 4096-byte limit
even with a 256-character request ID requiring JSON escapes. Longer PostgreSQL
publication timestamps also consume a few extra bytes. Budget these larger
payloads explicitly: with the same 1024-byte transport allowance, seven days
of maximum-mention replies fit at only
`268435456 / ((1942 + 1024) × 604800) = 0.150 events/s` before other producers.
The 0.3 events/s thin-envelope planning rate below does not provide seven days
of outage capacity for a mention-heavy Chat workload.

The shared JetStream has a **256 MiB** byte limit and a **7-day** maximum age.
Before transport overhead, 362-byte thin envelopes fit at
`268435456 / (362 × 604800) = 1.23 events/s` for seven days. This is an
upper bound, not an operating rate: Sync wrapping, subjects, headers, and NATS
storage consume bytes too. The fixture test also publishes through Sync:
notebook events occupy **692 retained bytes/message**, note events **684**,
including broker accounting in that test namespace (64-character ordering key
and UUID deduplication key). These values vary with namespace and headers;
692 bytes would allow only `268435456 / (692 × 604800) = 0.64 events/s`.
Retaining the conservative **1024-byte transport
allowance** and using the largest measured database representation gives
`268435456 / ((393 + 1024) × 604800) = 0.313 events/s`.
Use **0.3 events/s aggregate** (25,920/day) as the thin-envelope planning rate,
with roughly 4% of stream space left beyond that allowance. At the full
4096-byte envelope limit plus the allowance, only 52,428 events fit: about
two days at 0.3 events/s. Byte pressure can shorten history before seven days.

When a service account caused the event, Cloud keeps its ID beside the event. In
the stream this takes at most **58 bytes** more: `,"serviceAccountId":"<UUID>"`.
It does not count toward the 4096 bytes, so the largest message has 4154 bytes.
The measured notebook message has 692 retained bytes, of which 428 bytes are
transport. With the account these become 486 bytes, less than half of the
1024-byte allowance. All numbers on this page that use the allowance stay valid:
52,428 events at the limit, 0.3 events/s, and 524 due tasks in one tick. In
PostgreSQL the account has a UUID column of 16 bytes in `events.app_events`.
While the event waits in the outbox, the account has a row in
`events.outbox_accounts`, which goes away together with the row of the event.

You can update Core and the applications in any order. An application that keeps
running while Core is updated sends its events without a pause. An application
that is newer than Core publishes its events without the account and logs one
warning. So does an application with a database role of its own until you
[grant it access](/en/docs/operations/deployment-upgrades#grant-access-to-separate-database-roles)
to `events.outbox_accounts`. No event waits or fails for this right.

JetStream reserves the byte limit on every replica; replication multiplies
physical storage. The stream buffers events until Core stores them, so this
outage budget matters when Core cannot ingest.

Allocate at most 25% of the 0.3 events/s planning rate to coalesced note updates.
The existing Sync scheduler has minute resolution, so T = 60 s and
`M = floor(0.25 × 0.3 × 60) = 4`. Thus sustained `note.updated` throughput is
at most `M/T = 4/60 = 0.0667 events/s`, **22.2%** of the shared planning rate
(with an initial burst of at most four). Q = 30 s merges short editing bursts;
W = 300 s lets continuous editing become eligible within five minutes.

Spaces due events use a **burst byte budget** rather than dividing the sustained
planning rate into minute quotas. Allocate **1% of the 256 MiB stream per tick**
(about one quarter of the roughly 4% retention headroom), using the maximum 4096-byte
envelope plus the conservative 1024-byte transport allowance:
`M = floor(0.01 × 268435456 / (4096 + 1024)) = 524 tasks`.
That bounds a tick to **2,682,880 bytes** under this allowance, even at the
maximum envelope size; 500 simultaneously due tasks fit in one minute tick.
The actual thin due envelopes consume less. The allowance covers transport
planning, not a hard upper bound on broker accounting.

The 524-task limit is a burst bound, not a sustainable per-minute operating
rate. Repeated full batches during an ingestion outage can exhaust the shared
stream and shorten history. The **0.3 events/s aggregate** seven-day planning
rate still includes due events and all other producers. After sustained note
updates, the remaining **0.2333 events/s** is shared by due events, discrete Mail
receipts, Chat posts at the new-message rate, and other events. This allowance
is a planning rate, not a publisher limit. Sustained writes above it require more
capacity or a shorter outage target. Subscriber fan-out and handler duration
can delay delivery after publication. A missed or expired event requires domain
reconciliation.

Contacts bulk operations are bounded discrete writes, outside the coalesced
note-update quota. An import commits at most **1,000 contacts** one at a time,
with one event in each domain transaction. At the maximum 4096-byte envelope
plus 1024-byte transport allowance, one import plans for at most **5,120,000
bytes**, less than **2% of the 256 MiB stream**; the measured creation fixtures
need 1,299,000 bytes with that allowance. Bulk tag and move operations select
at most **500 contacts**, so even a changed event for each uses at most
**2,560,000 bytes** under the maximum-envelope allowance, less than **1%**.
No event is emitted for unchanged assignments. These are burst bounds; repeated
imports and bulk edits still share the **0.3 events/s aggregate** seven-day
outage planning rate. Higher sustained volume needs more capacity or a shorter
outage target. The normal outbox and subscriber retries can add delivery delay.

Grids publishes one record event per logged record write, with small data
that holds no field values, and one event per whole-base restore or trash
change. Grids publishes a base's pending changes in batches of 100. There is
no summary event and no throttle, so include bulk record edits when
planning peak ingestion, delivery fan-out and outage retention. See
[Grids events](/en/docs/reference/grids-events) for the delivery contract.
This producer uses the existing platform outbox and broker; it needs no
additional service or configuration.

Core retains unresolved deliveries for **30 days** from creation or the latest
administrator redelivery, then marks them
`cancelled` with `retention_expired`. That cancellation remains visible for
**7 days** for service deliveries, or **30 days** for resource workloads.
Completed and cancelled service deliveries are retained for **7 days**;
resource workload deliveries remain for **30 days** to support explicit recovery
across workload revisions within the event's 30-day recovery window;
failures are not silently discarded. Events are retained for at least
**30 days**, and longer while deliveries still reference them. After cleanup
removes the retained records, `redeliver` cannot recover them.

## Files upload volume

Files now publishes `filesv2.entry.created` and `filesv2.entry.replaced`
(version 1). Both carry public file and containing-folder refs, with strict empty
data. Inspect them with `cld events ls --app filesv2`. The
[Files upload contract](/en/docs/platform/app-events#files-uploads) defines
completion, retries, exact folder matching, and exclusions.

Each completed upload records one event in the same transaction as its Files
receipt. A folder upload or sync of N files therefore contributes at most N new
outbox events, one per successfully completed reservation. There is no recursive
scan, event for a folder, or event per historical revision. Failed and aborted
files contribute zero. The existing platform outbox drains committed events in
bounded batches. Repeated receipts do not create extra events; delivery retries
can repeat an existing event ID.

This bounds work per completion, not the installation's total arrival rate.
There is no new aggregate event throttle or independent Files stream allocation.
Plan uploads together with Mail receipts, Spaces, Notebooks, and Core against
the shared **256 MiB / seven-day** stream. The **0.3 events/s** planning figure
assumes thin envelopes; it is not a guaranteed Files upload rate. A 500-file
upload contributes 500 events even when the client calls it one operation.

The Files fixture with two maximum-length 512-character path refs is **1260
bytes** of compact JSON, or **1281 bytes** with PostgreSQL JSONB spacing (fixed
UUID and timestamp, no cause). With the documented 1024-byte transport allowance,
a stream of those envelopes alone fits at most
`268435456 / ((1281 + 1024) × 604800) = 0.193 events/s` for seven days,
before operational headroom or other producers. Stable and shorter path refs
use less space; the full platform envelope limit remains 4096 bytes. Sustained
bulk traffic needs a lower aggregate rate, more capacity, or a shorter outage
target. Use the existing gap and delivery diagnostics after an outage, and
reconcile current folder contents through Files readers when history has expired.

## Check Files home provisioning

Files consumes `core.user.created` for home provisioning and also reconciles
users through its existing `directory-maintenance` job. Startup and
configuration changes request `runNow`; periodic reconciliation processes at
most **50 users per run**, with a persisted cursor and configuration revision.
It starts no next user after a 30-second soft budget, finishes any in-flight
provisioning operation, and persists partial results. A running indicator
expires after 120 seconds without renewal, so a crashed worker does not
remain displayed as running.
This lets a changed configuration or a missed event converge through the same
provisioning service.

Local accounts provision the Cloud area under the existing
`cloud.autoCreate` setting. IPA accounts provision the FreeIPA area only when
the independent **`freeipa.autoCreate`** setting is enabled and the user's
POSIX identity is complete and agrees with the live FreeIPA identity check. `freeipa.autoCreate` defaults to **off** and uses
the same Files settings mechanism beside `cloud.autoCreate`. It does not
change the meaning of the Cloud-area option. Enabling it lets reconciliation
pick up eligible IPA users.

Administrators can inspect the result at:

```text
GET /api/filesv2/admin/provisioning?area=freeipa&after=<uuid>&state=failed
```

The success response contains `{ items, nextCursor, counts, reconcile }` inside the normal
`ok` result. Each item has `userId`, `username`, `area`, `state`, `operationId`,
`eventId`, `errorCode`, and `updatedAt`. Pass `nextCursor` as `after` for the
next page. `counts` groups all recorded users by area and state, independently
of the page filters. `reconcile` contains `lastRunAt`, `running`, and
`lastResult: { processed, done, pending, failed }` (or `null` before the first run).
The storages of the Files administration also include this selected-area
summary (their exception line) and the first page of non-done users in their
initial SSR snapshot. Paging uses the endpoint
above. The optional `area` filter accepts `cloud` and `freeipa`. The state filter accepts `not_configured`,
`auto_create_off`, `posix_incomplete`, `done`, `failed`, and `inactive`.

Check both the state and area before retrying. `auto_create_off` with
`area: "freeipa"` means the independent FreeIPA option is off; enable
`freeipa.autoCreate` when that provisioning is intended. Configure the storage
area for `not_configured`, complete the user's POSIX identity for
`posix_incomplete` (including an absent or mismatched live FreeIPA identity), and inspect `errorCode` for `failed`. The next maintenance
reconciliation uses the current configuration and recorded provisioning state.

The server-side user projection is
`accountIdentities.provisioningUsers({ provider?, id?, after? })`; omitting
provider scans both areas with one global user-ID cursor. It selects active accounts with profile
`user`, returns at most 50, and
exposes only their ID, provider, username, POSIX fields, and availability.
It is a trusted server-only projection for provisioning, not a general
user-directory API. `accountIdentities.provisioningIdentity({ kind: "users",
provider, name, identityId, signal? })` performs the same live identity check
as administrator provisioning, using the service's identity. Files requires
that the live FreeIPA name, UID and GID agree with the stored projection
before creating a home. An absent, incomplete or mismatched result remains
visible as `posix_incomplete`. A user's completed Cloud-area home does not
prevent provisioning after migration to FreeIPA.

## Create fixtures without exporting payloads

```sh
cld events record core.user.created --shape-only --limit 10 --out ./fixtures.jsonl
cld events replay ./fixtures.jsonl --handler ./local-handler.ts
```

Core samples the last `--limit` accepted stored events of the selected type
(at most 100) and writes one synthetic JSONL fixture per distinct shape.
Shapes contain version, present object keys, and array length buckets (0, 1,
2–4, 5–16, 17 or more); scalar values never determine the shape. Fixture IDs
are deterministic and distinct per shape. Values are synthesized from the
persisted declaration. Recording requires `--shape-only`. `--out` refuses to
overwrite an existing file. Replay validates against the current catalog and
calls only a local handler; it does not send fixtures to a server delivery
endpoint.

See [App events](/en/docs/platform/app-events) for the declaration, envelope,
and handler testing contract.

The status endpoint also lists up to 100 ingestion dead letters, with message
and event IDs, consumer, attempts, failure time, and reason. Inspect and recover
these through Core's existing Sync administration for `cloud:app-events` and
the durable consumer `core-app-events-v1`. Recovery uses the same idempotent
broker handler. No event payload is included in the status response. The raw
data of such a message in the Sync administration can contain the
[service account](/en/docs/platform/app-events#name-the-request-of-a-change)
that caused the event. Only administrators see it.

At four matching subscribers and handlers averaging at most 500 ms, four
worker slots provide about eight attempts/s against 1.2 new deliveries/s at
the aggregate planning rate. This leaves retry and burst headroom. Slower
handlers or greater fan-out require a capacity review; backlog and failures
remain visible. There is no global publisher rate limiter for app events.

At 0.3 events/s, 30 days of Core history contain 777,600 envelopes: about
0.21 GiB at 285 bytes or up to 2.97 GiB at the 4096-byte limit, before table
and index overhead. The accounts add 16 bytes to an event, at most 13 MB. At four subscribers and a conservative 4 KiB per delivery,
allow 2.77 GiB for seven days of completed rows, or 11.87 GiB for 30 days of
unresolved deliveries. Provision indexes and operational headroom separately.
The bounded cleanup removes at most 1000 rows from each retention class per
minute, above the planning rate of 72 new deliveries per minute.

## Mail Code catch-up and recovery

Mailbox Code uses the generic resource-event admission and ordinary Code run
outbox. Mail’s old workflow emission remains independent. A single resource
registration admits and runs messages in receipt order. Each message is its
own subject, so an exhausted admission failure remains visible while different
messages can proceed. The broker still holds successors of the failed subject
until explicit replay succeeds. Attempted event runs
can be rerun deliberately with their original envelope through the existing
Code run service. Inspect effects first.

Historical operations use the existing Sync pump primitive
`core:code-event-catchup`: at most 100 reference envelopes and 64 KiB per saved
snapshot, pages of 20, sequential dispatch, three bounded dispatch attempts and
30 days of terminal progress. Version changes and revoked approval stop further
admission. Cancellation allows in-flight admission and queued runs to finish.
Permanent per-version/message receipts prevent a pump retry or resumed snapshot
from re-admitting historical work. No events enter the global stream. Failed
execution stays in Code’s normal Runs view. AI versions cannot catch up.

The browser stores only reference snapshots and operation receipts for response
recovery. Preview uses ordinary Mail read permission followed by Code’s
checker and fake-only Runner jobs; real-message bodies never enter event
payloads. See [Mail automations](/en/docs/platform/mail-code-automations).

Historical Code admission reserves half of its event backlog for live delivery.
When that share fills, the existing catch-up pump waits without consuming its
three failure attempts. Its total capacity wait is bounded by selected message
count times the run wall-clock budget. Editors see waiting progress, can cancel,
and can resume a stopped snapshot. Each dispatch rechecks the current resource
binding, service account and mandate as well as version approval.
