---
title: Live updates
navTitle: Live updates
section: Automation
order: 645
description: Write an application's live updates in the transaction that makes the change and serve them to its open tabs over one socket.
tags: [live, realtime, outbox, transactions, websocket]
updated: 2026-12-08
---

# Live updates

A live update tells an application's own open tabs that something changed.
Write it with `defineLive()` in the Postgres transaction that makes the
change. A rollback writes nothing. A commit publishes the update at least
once, in order per key, even when NATS is briefly unavailable or the process
stops right after the commit.

The same definition serves the updates to browsers: one socket per
application at `/api/<application ID>/live`, with named channels. Cloud checks
each reader's access when it delivers an update, not only when the socket
opens.

Live updates are internal to the application and may change with its UI.
Facts that other applications, workflows, or scripts observe are not live
updates.

## Define the updates

```ts
import { defineLive } from "@k2b/cloud/events";
import { z } from "zod";

export const inventoryLive = defineLive({
  appId: "inventory",
  event: z.discriminatedUnion("type", [
    z.object({ type: z.literal("item.changed"), itemId: z.string() }),
    z.object({ type: z.literal("item.deleted"), itemId: z.string() }),
  ]),
});
```

`appId` is required and is the ID from the application's declaration. Cloud
does not derive it from the process. Define the updates once, at module
scope, in a module that the application imports before `app.start()`.
`app.start()` then publishes the pending updates from every replica. Writing
an update needs no started application, so tests can call the code that
writes it directly.

Another application may import the definition to read its `cursor()` or to
write updates; only the application with that ID publishes and serves them.
`app.start()` refuses to start a process that mounts `routes()` of another
application. Assistant, for example, reads the cursor of Core's AI live
updates for its server-rendered page.

Core keeps its existing socket at `/api/ai/live`. Its `user` channel follows
the viewer's AI data; its `draft` channel opens only for a person who acts
themselves; its `code` channel takes the strict scope `{ codeId }`
and follows that Code ID as its key. Both use the topic `cloud:live:core`.
The `code` channel sends `{ type: "code.run", runId, state, at, entrypoint,
createdAt }`, where `runId` is a UUID, `state` is `queued`, `running`,
`succeeded`, `failed`, `cancelled`, or `skipped`, `at` is a UTC ISO timestamp
of the change, `entrypoint` names the run's automation as the automation list
shows it to readers, and `createdAt` is when the run was created. A page can
therefore place a run it did not load, such as a scheduled run that starts
while the page is open. `entrypoint` and `createdAt` are optional for hints
written before they existed. Run creation and state changes produce hints;
cancellation matches the server snapshot. Hints contain no titles, call
arguments, or results. Read the
authorized snapshot for details. Effects are counted at run completion:
the transition to `succeeded` or `failed` tells the page to refresh them.
Individual calls do not write live outbox rows (DATA-13). Editor-only call
hints use committed transient publication on the separate `codeDetails` key.
Sanitized output uses only the selected run's `codeRun` key;
see [Code live details](/en/docs/platform/code-runs#follow-calls-and-console-output).

Code live admission uses the same read permissions as Code's HTTP service:
the personal owner, administrators of the owning resource or application,
Cloud administrators, and explicit Code readers or editors. If the owner
provider is unavailable, existing reader grants remain usable; it grants no
new access. Code share changes and deletion publish `access: true`; identity
and group changes use Core's Identity-Access events. The channel retains the
ten-second reauthorization sweep to detect revocation of owner administration.
Owner checks run only during admission and reauthorization. Ordinary delivery
and progress run no SQL.

Use [`followCodeRuns`](/en/docs/platform/code-page#follow-run-updates) from a
page served by any application; it shares the Core socket with AI subscriptions.

## Publish in the transaction

```ts
await sql.begin(async (tx) => {
  await tx`UPDATE inventory.items SET quantity = ${quantity} WHERE id = ${itemId}::uuid`;
  await inventoryLive.publish(tx, {
    key: warehouseId,
    data: { type: "item.changed", itemId: publicItemId },
  });
});
inventoryLive.wake();
```

- `key` routes the update to the subscriptions that follow it, usually the
  container whose readers may see it, such as a warehouse or a book. It has 1
  to 600 characters, and it is the unit that `authorize` decides.
- One update has one key. A change that concerns two containers publishes
  twice. Publish a move as a removal keyed by the source and an addition keyed
  by the target, so a reader of one container does not learn the other.
- `data` travels as JSON. `publish()` validates its JSON form against `event`.
  A violation throws and rolls back the transaction, like any other failed
  statement. A value that JSON cannot carry, such as a `Date` for `z.date()`,
  is a violation: send an ISO string. The browser validates the data again
  when it receives it.
- `data` must not contain anything that a reader of `key` may not see. There
  is no per-reader projection.
- Data larger than 32 KiB never fails the write. Subscribers of `key` receive
  a resync instead and load their state again.
- `wake()` after the commit publishes now. Without it, the update is
  published within about a second.

Publish only when the transaction changed something. A write that is refused
or finds no row should return before `publish()`.

### Announce access changes

When a change decides who may read a key, for example a new member of a
warehouse, publish it with `access: true`:

```ts
await inventoryLive.publish(tx, { key: warehouseId, access: true });
```

Every replica checks the key's subscribers again before it delivers anything after the update, so a viewer
who lost the key loses it at once. Right after, without holding up delivery,
it runs `keys()` for its collections; a collection that gained a key loads its
state again. Access updates that arrive while that runs share one more run.

An access update checks only the subscribers of the key it names. When one
change decides who may read several keys, for example a grant on a Base whose
readers also follow its tables, publish an access update for each of those
keys in the same transaction.

`data` is optional; with it, viewers who keep access receive the update too.
`publish()` writes the access change as a row of its own before the data, so
data above 32 KiB, which becomes a resync, does not lose it.

Other server transports can follow the same hints with
`inventoryLive.accessChanges({ after, signal })`. Capture `after` with
`cursor()` before authorizing the connection, then subscribe from it. The
iterator yields `{ key, cursor }` for access changes only; hints require a
fresh permission check and never grant access. Abort `signal` on disconnect.
Replicas share their existing process hub, so this adds no per-socket broker
follower. A failed iterator must close the affected transport rather than
leave its cached authorization active. See [Collaboration rooms](/en/docs/data/shared-text-documents#connect-a-collaboration-room).

### Write from a database trigger

A trigger writes an update with Core's `events.enqueue()`, in the transaction
of the statement that fired it. Build the same row that `publish()` writes: an
update ID, the application ID, `live`, the key, and an envelope with `v` set
to `1`, the key as `k`, and the data as `d`.

```sql
CREATE FUNCTION inventory.publish_item_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM events.enqueue(
    gen_random_uuid(),
    'inventory',
    'live',
    NEW.warehouse_id::text,
    jsonb_build_object(
      'v', 1,
      'k', NEW.warehouse_id::text,
      'd', jsonb_build_object('type', 'item.changed', 'itemId', NEW.short_id)
    ),
    NEW.warehouse_id::text || ':' || NEW.short_id
  );
  RETURN NEW;
END;
$$;
```

- The last argument, the coalesce key, joins the updates of one transaction:
  updates of the application with the same coalesce key are written once, at
  the position of the first, with the data of the last. A bulk change that
  fires the trigger for many rows of one item then writes one update. Pass
  `NULL` to write every update. Keep coalesce keys under 600 characters.
- Nothing checks the data against `event` when it is written. The browser
  validates it and loads its state again when it cannot read an update.
- Data above 32 KiB becomes a resync, as with `publish()`.
- Call `wake()` after the commit, or the update is published within about a
  second.

Mail writes its updates this way, from a trigger on its activity log, with
one update per conversation and transaction. Changes without an activity row,
such as sender identities and their verification, provider connections, and
folder changes found by provider discovery, write a mailbox-wide update in their
own transaction. These updates reach both mailbox-wide and assigned-only
readers. The AI tables write Core's AI live updates this way, one for each user
who reads the changed data, without
a coalesce key, because each update names its own changed views. Grids writes the updates of
a base's record changes when it delivers them from the base's change log,
one update per change, in the same transaction as their app events.

## Serve the channels

A channel is what a tab subscribes to. Declare the channels next to the
services that decide access, and mount them once at
`/api/<application ID>/live`:

```ts
import type { LiveViewer } from "@k2b/cloud/events";

const inventoryChannels = {
  warehouse: {
    scope: z.object({ warehouse: z.string() }).strict(),
    keys: async ({ warehouse }: { warehouse: string }) => {
      const id = await warehouseIdFromPublicId(warehouse);
      return id ? [id] : null;
    },
    authorize: (warehouseId: string, viewers: readonly LiveViewer[]) => readersOfWarehouse(warehouseId, viewers),
  },
};

const api = new Hono<AuthContext>().route("/live", inventoryLive.routes(inventoryChannels));
```

- `scope` validates the subscription the tab sends, for example one
  warehouse. An invalid scope ends the socket.
- `viewer.inPerson` is `true` for a person who acts themselves, with a browser session or in the
  Cloud app. It is absent for an API key, an OAuth program such as `cld`, an agent, and a service
  account, also when they act for this person. Ask for it when an update is meant for the person
  and not for their programs.
- `keys(scope, viewer)` returns the keys that the subscription follows, or
  `null` when the resource does not exist or the viewer may not read it. Cloud
  follows the first 1,000 keys and logs a warning about the rest.
- `authorize(key, viewers, context)` returns the IDs of the viewers who may read `key`.
  Cloud calls it with up to 500 viewers at once, so check them together
  instead of one by one: `getEffectivePermissions()` from `@k2b/cloud/server`
  decides every viewer's `accessSubject` with one query, by the same rules as
  `getEffectivePermission()`. Apply the same role and credential rules as the
  API. `context.identityChanged` is true during an Identity-Access recheck;
  discard any cached authority from before that change. These recheck results
  do not populate the delivery cache; periodic channels check the next frame,
  including replay, against current authority. Pass an array of access IDs or a Bun `SQLQuery` selecting one uuid
  column to keep large grant sets in the database.
- `collection: true` marks a channel whose key set can change, such as
  "every book I can read". Cloud runs `keys()` again after domain and identity
  access events and, by default, every 60 seconds. Publish `access: true` when a domain change adds or removes
  keys. A collection may start with no keys.
- `collection: { accessPrefix: "team:" }` is a collection whose keys only change
  with access updates that start with this prefix. Use it when the topic carries
  many other access updates, such as one for each archived document. They no
  longer run `keys()`, and after a reconnect they no longer cause a `resync`.
  Publish an access update with the prefix for every change that adds or removes
  a key. Cloud still runs `keys()` every 60 seconds, also with `eventOnly: true`,
  so a grant that ends without an update is gone within a minute.
- `eventOnly: true` opts this channel out of the delivery cache and periodic
  checks. Declare it only when every input to `keys()` and `authorize()` has
  an access event from its owner, or use `reauthorize: true` for authorization
  inputs without those events. Credential and account expiry use local
  timers. Subscription admission still checks credentials and access.
- `reauthorize: true` retains the ten-second credential and authorization sweep
  with `eventOnly: true`, for example when access depends on an external owner.
  Delivery still uses admitted keys without calling `authorize()`. Collection
  keys still refresh through access events.
- `accessKey(key)` maps a delivery key to its canonical domain access key.
  For example, Mail maps both `mailbox:principal` and `mailbox:assigned` to
  `mailbox`. An access update of that root rechecks every mapped delivery key.
  Without this option, access updates name the delivery key itself.

The channels are passed to `routes()`, not to `defineLive()`: the services that
decide access usually also publish updates, so the definition must not import
them.

A viewer carries `id`, `actor` and `accessSubject` as on an API request, and
the credential's `scopes`. Keep the viewer on the server. Use
`accessSubject` for grants and `actor` for roles. `id` starts with `user:<id>` or `service_account:<id>` and adds
everything of the credential that can change a decision: `:app` for a phone's
app session, which never holds the `admin` role, and the scopes of an API key
or OAuth token. Viewers with the same `id` share decisions, so a person's web
tabs are checked together, but an API key without `read` never inherits the
decision of another key of the same account.

The socket authenticates like any API request: a session cookie, an API key,
or an OAuth token. A socket that may not be served opens, receives `error`,
and closes with `1008`, so the browser client stops instead of retrying. The
gateway accepts the browser's socket before the application sees it, so a
refused handshake would only reach the browser as a retryable `1012`.

| Code | Cause |
| --- | --- |
| `login_required` | No credential, or the session or token has ended |
| `forbidden_origin` | A cookie session with a missing, null or foreign `Origin`, or `Sec-Fetch-Site: same-site` or `cross-site`; a session Bearer with a foreign Origin |
| `missing_scope` | An OAuth token without `read` (or `admin`), as on other read routes |

Browsers send `Origin` with every socket, and the gateway forwards it. A
cookie-authenticated socket without `Origin` is refused too. Non-browser clients
must send the canonical public Origin or use an explicit Bearer credential.

An API key reads what the application's `authorize` allows for its scopes,
as on the API.

One viewer can open 16 sockets per replica. Opening sockets is limited to 5
per second for each signed-in person, and for each client address for API
keys, OAuth tokens, and requests without a credential.

[Realtime UI](/en/docs/frontend/realtime-ui) subscribes from the browser.

### Read the cursor before the snapshot

```ts
const cursor = await inventoryLive.cursor();      // first
const snapshot = await loadAuthorizedSnapshot();  // then
return render(<Warehouse cursor={cursor} snapshot={snapshot} />);
```

Reading the cursor first means that a change made while the snapshot loads is
delivered afterwards. An island without a cursor subscribes at the current
position and should load its data after it subscribed.

## Know what a subscription receives

The tab sends only `sub` and `unsub`. Writes, read state, typing, and focus go
over HTTP or `sync.ephemeral`.

| Message | Meaning |
| --- | --- |
| `ready` | The subscription is active; the events it missed since its cursor were replayed before it. |
| `event` | One update of a followed key, in topic order. |
| `progress` | Every update up to this cursor was sent on the socket; quiet subscriptions move their cursor along. |
| `resync` | Load the state again; updates after this cursor follow. |
| `revoked` | The subscription ended: `not_found` when it starts, `access_denied` when the viewer loses access. |
| `error` | The socket closes right after it. |

Each replica keeps the latest 5,000 updates of the application (at most
32 MiB). A tab that comes back within that window receives what it missed and
loads nothing. An older cursor, a cursor from another topic, or a cursor
beyond the topic's head receives `resync`.

`resync` is a normal path: an oversized update, a collection whose keys
changed, and a cursor outside the window all end there.

### Access changes

Cloud checks access when a subscription starts. By default, delivery decisions
have a two-second cache, credentials and channel access are checked every ten
seconds, and collection keys refresh every sixty seconds. These bounds remain
available for channels whose decision inputs do not all publish events.

A channel declaring `eventOnly: true` retains its admitted keys until an access
event or an opted-in `reauthorize` sweep. Its ordinary deliveries and progress
frames run no SQL, regardless of how long the subscription has been open; the
app entry guard separately performs its periodic check:

- Domain changes publish `access: true` in the transaction that changes access.
  Every replica rechecks the affected key and its `accessKey` mappings before
  delivering later updates.
- Identity-Access events recheck credentials, viewer roles, and subscriptions
  of affected connections on every replica. Events without a subject recheck
  every connection. Group changes, ended sessions, and account changes use
  Core's existing outbox and NATS follower. Core also writes a heartbeat to
  that topic when it starts and every 20 seconds. When a process hears nothing
  on it for 45 to 50 seconds (a random limit in that range, within the app
  entry guard's 50-second recheck interval), its follower starts again from
  the topic's current position, and every listener checks its connections
  once: the live engine checks the credential, roles and subscriptions, and
  the app entry guard checks the credential and app access. Sockets whose
  session ended close with `1008` (`session_expired` from the live engine,
  `SESSION_EXPIRED` from the guard); the others stay open. While the topic
  stays silent, this repeats once per limit: per connection one live engine
  check and one guard check every 45 to 50 seconds, beside the guard's own
  check every 50 seconds.
- Known account and credential expiry times close sockets with local timers.
  Unless `reauthorize: true` retains the credential and access sweep, channel
  polling is disabled only for explicitly opted-in channels. Every protected
  socket retains the app entry guard's periodic check, including sockets whose
  channels all declare `eventOnly: true`. Its 50-second interval and ten-second
  check deadline provide a nominal maximum of 60 seconds under normal runtime
  scheduling.

Every mutable input of an event-only decision needs an access event from its
owner. A time-to-live cache cannot supply that guarantee. Keep a channel
periodic until that coverage exists.

When an Identity-Access hint arrives during revalidation, further checks share
a ten-second catch-up deadline. A delayed hint from before the handshake can
request another check without ending a valid session. The first check keeps
its per-step deadlines; waiting for an authorization slot alone does not start
the catch-up deadline.

Delivery and replay wait for these checks; a failed check or a burst that
outlasts the deadline closes the socket with `1011` so it can reconnect.
Updates are processed in order, so a viewer's pending check can delay later
updates for other viewers until the in-flight checks finish.

Subscription admission allows one catch-up when an Identity-Access event
affects the connection or a domain event affects one of its returned keys or
canonical `accessKey` roots while the scope is being authorized. Unrelated
events do not restart admission. Repeated changes to those inputs close that
connection with `1013` (`access_changing`).

Collection discovery retries once per subscription. Domain events can add
unknown collection keys, so they also invalidate collection reads in progress.
If a burst outlasts the bounded catch-up, Cloud schedules another collection
refresh at the ten-second sweep cadence and keeps the connection open.
Per-key reauthorization still processes the access events before later updates.
Periodic delivery prefetches decisions with up to eight checks in flight;
a viewer subscribing during prefetch receives its own decision before delivery.

Updates that were already sent can still arrive after a revocation: what
waits in the application's send buffer (256 KiB) and in the gateway, which
holds up to 4 MiB for each browser socket.

A viewer who loses access to a single-key subscription receives `revoked`
with `access_denied`; a replay in progress stops. A collection drops the key
and receives `resync`. When `authorize`, `keys()`, or the credential check
throws or does not answer within 10 seconds, the socket closes with `1011`
and nothing is skipped: the tab reconnects and resumes from its cursor.

A collection that comes back from its cursor receives `resync` when its
replica has already read an access update published after that cursor, even
one of a key it does not follow now: Cloud does not know which keys the tab
had, and only loading the state again removes a key it lost. An access update
the replica reads after the tab subscribed refreshes its collections. Group
changes refresh them through the Identity-Access follower.

A replay uses the same subscription decisions as live delivery. A subscription that comes back from its cursor while its
replica reads an access update receives `resync` instead of a replay, so an
answer from before that update releases nothing published after it.

### Close codes

| Code | Meaning | The browser client |
| --- | --- | --- |
| `1008` | Refused socket, session ended, protocol violation | stops |
| `1011` | A check failed | reconnects with backoff |
| `1012` | The replica stops | reconnects with backoff |
| `1013` | The client reads too slowly (256 KiB waiting), or too many sockets or messages | reconnects with backoff |

The `1013` close for a slow reader waits behind the frames already buffered.
A client that does not read it within about 12 seconds loses the connection
without a close code (`1006`); the browser client reconnects with backoff as
for `1013`.

A message from the tab is at most 16 KiB, and a socket holds at most 16
subscriptions. At most 24 messages may wait, so a reconnect can send every
subscription at once. A replay waits at most 10 seconds in total for a full
send buffer, and the updates that arrive meanwhile wait in a second buffer of
at most 256 KiB.

## Know the guarantees

- **At least once.** Retries, reconnects, and the SSR cursor can repeat an
  update. Apply updates idempotently, and guard them with a revision where
  order matters.
- **Order per key.** Updates of one key arrive in publication order. Within a
  transaction, that is the call order. Across transactions, it is the commit
  order when the writers lock the same row, which is normal for one resource.
  A subscription receives its updates in topic order.
- **No dead state.** A failed publish retries with a backoff of up to 256
  seconds and does not block other keys. Updates that wait longer than 60
  seconds are logged once a minute as `Live updates wait to be published`.
- **Batches.** A replica publishes up to 100 pending updates at a time:
  different keys in parallel, the updates of one key in order. Updates wait
  behind the ones committed before them, so a burst on one key, such as a
  bulk change of 10,000 items, delays later updates by the few seconds it
  takes to publish. Replicas take turns to claim a batch and publish their
  batches at the same time; a backlog, such as after a NATS outage, does not
  slow down a claim.
- **Nothing kept after delivery.** Published updates are deleted from the
  outbox, which holds only pending updates.

The application's topic, `cloud:live:<application ID>`, retains updates for
24 hours or 64 MiB. Its configuration is fixed for every installation.

## Keep the database out of the live path

An open socket receives every keystroke, cursor move, and delivery. Work per
message multiplies with the typing speed and with every reader of the same
document, so do it in memory and on NATS:

- Check access and load state when the socket opens. After that, react to
  access events and known expiry deadlines. With complete event coverage,
  declare `eventOnly: true` on the channel to retain subscription decisions
  until those events and run delivery and progress with no SQL. Pin setup,
  delivery, progress, and targeted Identity-Access costs with `meterSql()`
  from `scripts/fixtures/sql-meter.ts` (DATA-13).
- Fan out over NATS: `defineLive()` for updates,
  [`@k2b/cloud/shared-text`](/en/docs/data/shared-text-documents) for
  collaborative text, and a Sync `ephemeral` registry for presence.
- Save state lazily, in batches: on a timer, or when the last reader leaves.
- Never run SQL, take a row lock, or load a stored document for each message,
  keystroke, or delivery.

Look in the [public exports](/en/docs/reference/api-surface) before you build
a socket, presence, retry, rate-limit, or cache mechanism of your own. A
second live socket beside `defineLive()` and `shared-text` is a parallel
mechanism, and it does not get the platform's limits and access checks.

## Test channels

`@k2b/cloud/events/testing` runs an application's channels on the real engine
without NATS. `createMemoryLiveTopic()` stands in for the topic: `publish()`
appends an update, and `trim(count)` drops the oldest ones, so a cursor falls
outside the window and receives `resync`.

```ts
import { createLiveEngine, createMemoryLiveTopic } from "@k2b/cloud/events/testing";

const topic = createMemoryLiveTopic();
const engine = createLiveEngine({ appId: "inventory", topic: () => topic, channels: inventoryChannels });
const frames: string[] = [];
const socket = { send: (frame: string) => frames.push(frame), close: () => {}, getBufferedAmount: () => 0 };
const connection = engine.open(socket, viewer, async () => viewer);
connection.message(JSON.stringify({ t: "sub", id: "one", channel: "warehouse", scope: { warehouse: "one" }, after: await topic.head() }));
topic.publish({ v: 1, k: "one", d: { type: "item.changed", itemId: "item" } });
// … assert on `frames`, then
engine.stop();
```

### Prepare an app test database

Before running app migrations or writing through restored app triggers, call
`installLiveOutbox(db)` from `@k2b/cloud/events/testing` with your owned Bun
`SQL` pool. It installs only `events.outbox`, its indexes and
`events.enqueue()`, using the same DDL as Core. It creates no identity or
other platform schemas.

```ts
import { SQL } from "bun";
import { installLiveOutbox } from "@k2b/cloud/events/testing";

const db = new SQL(testDatabaseUrl); // Your isolated app database, named *_test.
try {
  await installLiveOutbox(db);
  // Run your app migrations, then exercise writes and database triggers.
} finally {
  await db.close();
}
```

The helper checks `current_database()` on the transaction's connection before
any DDL and rejects names without the literal `_test` suffix. Installation is
transactional, repeatable, and uses Core's migration lock. Pass a pool, outside
an existing transaction. The caller owns database cleanup and pool shutdown.

Replace copied test outbox SQL with this setup call. Recreate test databases
that used an incomplete copy: the installer follows Core's migration and does
not repair arbitrary application-owned schema differences. Keep production
startup on Core's migration; this helper is only for tests.

A test may shorten the intervals and bounds in `LIVE_LIMITS`, such as the
window size, and must restore them afterwards. An integration test that
publishes through the real outbox and topic starts the dispatcher with
`startLiveOutbox(appId)`, which `app.start()` otherwise does, and calls the
returned stop function in its teardown.

## Deploy

Core creates the platform outbox, the `events.outbox` table and the
`events.enqueue()` function, in its migration. Every application uses the same
table in the shared platform database. An application that defines live
updates does not start before Core has created it:

```text
"inventory" writes live updates to events.outbox, which does not exist.
Update Cloud Core first: its migration creates the outbox.
```

Update Core before the applications that define live updates. Contacts,
Spaces, Mail, Grids, and Chat are the built-in applications that do. Core defines
the AI live updates itself and starts publishing them after its migration.

A replica that stops closes its sockets with `1012`, also those that open
while it stops; the tabs reconnect to another replica and resume from their
cursors. Each replica reads the topic once to fill its window, not once per
socket. Plan the send buffers for each socket that reads too slowly: 256 KiB
in the application, twice that during a replay, and up to 4 MiB in the
gateway, which closes the browser socket with `1013` above it.

Live sockets have no metrics of their own. Each replica logs under
`events:live`, with the application ID:

| Log | Meaning |
| --- | --- |
| `Live sockets closed: <check> failed` | `authorize`, `keys()`, or the credential check threw or took longer than 10 seconds; the sockets reconnect |
| `Live socket closed because the client reads too slowly` | A socket exceeded its send buffer |
| `A live subscription follows only the first keys of its scope` | `keys()` returned more than 1,000 keys |
| `Live follower failed; it resumes` | Reading the topic failed; the replica retries every second |
| `Live updates wait to be published` | Updates older than 60 seconds are still in the outbox |

Continue with [Realtime UI](/en/docs/frontend/realtime-ui) for the browser,
with [Topics and live events](/en/docs/automation/topics-and-live-events) for
topics that other consumers read, or with
[Migrations and transactions](/en/docs/data/migrations-and-transactions) for
transaction boundaries.


## Publish a committed observation without SQL

`defineLive({ appId, event }).publishTransient({ key, data, idempotencyKey? })`
publishes directly to the application's existing NATS live topic, with zero
SQL and no transactional outbox row. Use it for bounded progress observations
whose authoritative snapshot already exists. Call it only after committing
that state. Publication can fail after the commit: catch that failure without
undoing the effect, and let admission, reconnect or sequence gaps request a
covering authorized snapshot. Use transactional `publish(tx, ...)` for durable
notifications and access invalidations.

The event schema validates the JSON transport form. A transient key must have
the same read policy as its contents: use a separate channel and key for
editor-only progress. Code's `codeDetails` channel illustrates this split;
the reader channel keeps only run state. `LIVE_LIMITS` from
`@k2b/cloud/events/limits` (also exported by `@k2b/cloud/events`) supplies the live frame budget for producers of bounded
messages.
