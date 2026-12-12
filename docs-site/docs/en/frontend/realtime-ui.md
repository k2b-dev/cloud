---
title: Realtime UI
navTitle: Realtime UI
section: Frontend
order: 870
description: Update an open page from its application's live channels while preserving reload and recovery behavior.
tags: [realtime, websocket, cursors]
updated: 2026-12-08
---

# Realtime UI

Realtime updates enhance a server-rendered page. They do not replace its
reload path.

Start with an authorized snapshot and the cursor read before it. Subscribe to
the application's live channel from that cursor. Apply each event, or load the
state again when the server asks for it.

The server side, channels, and access rules are described in
[Live updates](/en/docs/automation/live-updates).

## Follow a channel from an island

In a Solid island, follow a channel with `live.create`. It subscribes through
`liveConnection` below, ends with its owner, and keeps the cursor behind the
reads that cover each event:

```tsx
import { live } from "@k2b/cloud/browser/live";
import { query } from "@k2b/stdlib/solid";

const warehouse = query.create({ source: () => props.warehouseId, load: readWarehouse });

const updates = live.create({
  url: "/api/inventory/live",
  channel: "warehouse",
  scope: () => ({ warehouse: props.warehouseId }),
  cursor: props.cursor,
  parse: (data) => InventoryEventSchema.parse(data),
  refresh: [warehouse],
  revoked: () => replacePage(),
});

<Show when={updates.status() === "failed"}>
  <Notice tone="warn" actions={[{ label: t.retry, onClick: updates.retry }]}>{t.notCurrent}</Notice>
</Show>;
```

- `refresh` lists the reads that follow the channel, such as `query.create()`
  results. After every batch and every `resync`, each one is invalidated, and
  the cursor moves only when all of them resolved. A read that fails is
  retried like a failed `apply`. A read the query aborts (`AbortError`), such
  as when its source changed or its owner was disposed, counts as covered:
  a newer read started after the events arrived, or nothing shows the old
  data. A paused query (`enabled` false) holds the batch until it reads again.
- `apply(events, signal)` and `resync(signal)` add own work, awaited before
  `refresh`. Give at least one of `refresh` or both of `apply` and `resync`.
  `apply` must be idempotent. `signal` aborts when the subscription ends.
- `scope` is reactive. Another scope (compared as JSON) subscribes again and
  then closes the previous subscription, so the page's socket stays open.
- `cursor` is the cursor the server-rendered state belongs to, or an accessor
  of it; a new value subscribes again from there. With `null`, the
  subscription starts at the current position and runs `resync` once the
  server confirmed it, so nothing between the page's read and the
  subscription is lost. Events and a server `resync` wait for that read, and
  it is retried like `apply`.
- `enabled` subscribes only while it is `true`. Enabled again for the same
  scope and cursor, it resumes after the last applied batch.
- `status()` is `"off"` while disabled, `"connecting"` until the server
  confirmed the subscription (also after a disconnect or while a hidden tab
  pauses it), `"catching-up"` while events or a covering read run, and
  `"live"` when everything is applied. `"revoked"` ends the subscription and
  calls `revoked`. `"failed"` ends it when the session ended, the socket was
  refused, or `apply`, `resync` or the read after a `null` cursor kept
  failing.
- `retry()` subscribes again after `"failed"`, from the cursor of the last
  applied batch, and does nothing in another status. Events after that batch
  arrive again, also those a later `resync` already covered, so `apply` must
  stay idempotent; a cursor the server no longer has gets a `resync`.
- Disposal of the owner closes the subscription and aborts `signal`. No
  callback runs after it. `live.create` throws without an owner.

The page decides what `"failed"` shows: keep its content and offer a retry,
as in the example, or reload as described in
[Preserve reload behavior](#preserve-reload-behavior). `activity` is passed to
`liveConnection`.

## Subscribe to a channel

Use `liveConnection` directly for a store that lives outside a component, or
for state that needs every callback of the subscription.

```tsx
import { liveConnection } from "@k2b/cloud/browser/live";
import { onCleanup, onMount } from "solid-js";

onMount(() => {
  const subscription = liveConnection("/api/inventory/live").subscribe("warehouse", { warehouse: props.warehouseId }, {
    cursor: props.cursor,
    parse: (data) => InventoryEventSchema.parse(data),
    apply: async (events) => {
      for (const { data } of events) await inventory.invalidate(data);
    },
    resync: () => inventory.refresh(),
    revoked: () => replacePage(),
    unavailable: () => replacePage(),
  });
  onCleanup(() => subscription.close());
});
```

- `liveConnection(url)` opens one socket per URL and page. Every
  subscription on it shares that socket, and the socket closes when the last
  subscription closes.
- `cursor` is the cursor that the server read before the snapshot. With
  `null`, the subscription starts at the current position; load the data after
  that.
- `parse` validates each event. Data that does not parse loads the state again
  through `resync`.
- `apply` receives up to 100 events in order. It must be idempotent: a
  reconnect or a retry can repeat an event. When more than 1,000 events wait
  for it, they collapse into one `resync`.
- `resync` loads the canonical state again. Events that arrive meanwhile are
  applied after it. A reconnect while it runs resumes after its cursor.
- `connected` reports whether the server confirmed this subscription on an
  open socket, independently of pending `apply` or `resync` work. It starts
  `false` without an initial callback and reports only changes. Confirmation
  reports `true` even while work runs; a disconnect or hidden-tab pause reports
  `false` immediately. Reconnect reports `true` only after a new confirmation.
  Before `revoked` or `unavailable`, it reports a final `false` if needed;
  no connection callbacks follow that terminal notification.
  Calling `close()`, including during disposal, silences all later callbacks.
- `caughtUp` reports whether the subscription has applied every update the
  server sent. It starts `false` and is `true` while the socket is open, the
  server has confirmed the subscription, and no event or `resync` waits or
  runs. Keep state that only live updates refresh, such as counts, without
  loading it again only while it is `true`; otherwise load it.
- `revoked` ends the subscription: the resource is gone or no longer readable.
- `unavailable` reports that live updates stopped: the session ended, the
  socket was refused, or `apply` or `resync` failed four times (after 1, 3,
  and 9 seconds). A subscription that its owner closed reports nothing, even
  when an `apply` or a retry was still pending.

For a "Not current" indicator that should stay quiet during a long `apply`,
use `connected` and `unavailable`, rather than `caughtUp`. For example, add
these handlers to the subscription above, with `setNotCurrent` from a Solid
signal initialized to `false`:

```ts
connected: (connected) => setNotCurrent(!connected),
unavailable: () => setNotCurrent(true),
```

A recoverable disconnect clears the indicator after the server confirms the
subscription again. Handle a terminal `revoked` separately, as above.

The client owns the socket, visibility, reconnect backoff, connection
deadlines, recovery when the tab or network returns, cursors, retries, and
disposal. The application owns its channels, validation, and what an event
changes on the page.

## Advance only after coverage

A subscription moves its cursor only after `apply` or `resync` resolved, or at
a `ready` or `progress` mark that follows them. A reconnect resumes from that
cursor, so an event whose apply did not finish arrives again.

For a server-backed snapshot, resolve `apply` only after the matching query
invalidation has committed a covering snapshot. If one event affects several
queries, wait for all of them. Apply an event directly only when it contains
the complete authoritative projection.

A query whose owner is disposed while it refreshes rejects its invalidation,
for example a list column that the refreshed snapshot replaced. The disposed
query no longer shows data, so treat that rejection as covered, not as a
failure.

See [Server-backed state](/en/docs/frontend/server-backed-island-state) for the
query invalidation contract.

## Reload only on resync

A returning tab opens a new socket and subscribes again from its cursor. The
server replays what the tab missed and confirms with `ready`. A `ready` never
loads anything again; only a `resync` does. A tab that comes back after a
short while therefore shows the missed changes without reloading its data.

`progress` moves the cursor of a quiet subscription along, so it stays inside
the window the server can replay.

Replay covers only the channel's own events. Refresh on your own trigger when
the values a page shows change without an event: when a page shows values
relative to the current day, such as overdue or due-today lists, refresh when
the day changed since the snapshot, because no event announces a new day.

## Recover after interruptions

With the default `activity: "visible"`, a hidden tab closes its socket. Pass
`liveConnection(url, { activity: "always" })` to keep it open while the tab is
hidden.

A handshake that has not opened after 10 seconds is closed and retried with
backoff. When the tab becomes visible or the window regains focus, a stalled
handshake or a pending backoff is replaced by an immediate attempt. When the
browser reports `online`, a handshake still in progress is replaced too,
because it started on the network that was gone. An open socket is left
alone.

Close code `1008` stops live updates and calls `unavailable`. Every other
close reconnects with backoff, including `1011` (a check failed), `1012` (the
replica restarts; the gateway also sends it for a failed upstream connection),
and `1013` (try again later).

## Preserve reload behavior

The URL must still identify the visible resource and view. A reload asks the
server for a fresh authorized result. Do not keep the only copy of edits or
selected resources in the socket client.

Reload automatically, from `resync`, `revoked`, or `unavailable`, only through
`reloadOnce(key)` from `@k2b/cloud/browser/reload`. It reloads at most once
per key within 30 seconds in the tab, so a condition that persists after the
reload cannot reload the page in a loop. When it returns `false`, keep the
page usable and offer a reload action in a persistent toast. A banner above
the content would push the page down; a reconnect that succeeds shows nothing.

```ts
import { reloadOnce } from "@k2b/cloud/browser/reload";
import { toast } from "@k2b/ui";

const replacePage = () => {
  subscription.close();
  if (reloadOnce(`inventory:live:${location.pathname}`)) return;
  toast(t.liveUpdatesStopped, {
    duration: 0,
    action: { label: t.reload, onClick: () => window.location.reload() },
  });
};
```

`reloadOnce` never reloads under an open modal dialog. Once the last one
closes, it shows a notice with a Reload action instead, because the person
may have confirmed work in that dialog, and a reload would cancel its request.
A modeless window, such as global search moved aside, leaves the page usable
and does not hold the reload. While a dialog holds it, `reloadOnce` returns
`true`, so a dialog that shows live data says itself that its updates are
paused. Wait for open editors outside a dialog to close before you call
`reloadOnce`, so an automatic reload does not discard a draft.
`reloadOnce` also returns `false` when `sessionStorage` is unavailable. A
reload that follows an explicit user action does not need the guard.

An ended session reaches the page as `unavailable`. Reload, so the page's
route policy sends the person to sign-in with a return URL. Do not navigate to
the sign-in page yourself, and when `reloadOnce` returns `false`, offer the
reload button, not a sign-in link: a manual reload still reaches sign-in when
the session has expired.

## Sockets that are not live channels

`createLiveWebSocket` from the same entry point is the transport under
`liveConnection`. Use it only for a socket with its own protocol, such as a
collaborative editor, where the application authorizes the subscription and
every resource it streams. Its `subscribe` message is sent when the socket
opens, `markApplied()` records the cursor to resume from, and `1008` is
terminal by default.

For server event semantics, see
[Live updates](/en/docs/automation/live-updates).
