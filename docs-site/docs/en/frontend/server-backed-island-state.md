---
title: Keep server-backed island state current
navTitle: Server-backed state
section: Frontend
order: 855
description: Keep an authorized SSR snapshot current with owner-local Solid queries, pagination, mutations, and live invalidation.
tags: [frontend, solidjs, queries, state]
updated: 2026-12-12
---

# Keep server-backed island state current

Start an interactive result set with the authorized snapshot rendered by the
server. Use an owner-local `query.create()` inside the island to load the same
view again when its URL source changes, a user refreshes it, a mutation
completes, or a live event invalidates it.

This keeps one canonical read path:

1. the SSR handler loads and authorizes the initial snapshot;
2. the island receives that snapshot and its exact source as serializable
   props;
3. a typed browser loader reloads the same view;
4. mutations and live events invalidate that query instead of maintaining a
   second client-side domain model.

`query` is an owner-local state controller, not a global cache or a replacement
for application APIs. The application still owns authorization, loaders, URL
semantics, live transport, and how pages are projected into the UI.

## The one pattern for v2 islands

Every v2 island that reads or writes server data follows these rules. The
repository rule `v2-data-pattern` flags a hand-made busy signal beside a raw
`fetch` or typed client call, and a query without `initial` or `enabled`.
It also flags a first load that the browser starts: an `onMount` or a
`createEffect` that reaches a raw transport, and a `createResource` without
`initialValue`. An effect that waits for a change (`on(…, { defer: true })`)
passes, and so does a function handed to `setInterval` or
`addEventListener`: polling and listeners run after the server's first
picture. A first load in the browser is accepted in three cases, each with a
`client-only: <reason>` comment above the call:

- data that exists only in the browser, such as a sign-in this tab started and
  kept in session storage;
- a slow optional source that the first picture does without;
- a component that mounts on an interaction, such as a chooser that opens on
  demand.

The rule sees `fetch` and the typed client's calls only. A load behind an
application's own wrapper, such as `api.items()` or a loader imported from
another module, is not seen, so review such a first load by hand.

1. **The server renders the first picture.**
   - The SSR handler loads every table, list, record and figure the page
     shows when it opens. It passes that data to `query.create()` or
     `query.createInfinite()` as `initial`.
   - The island never starts with a client fetch, and first paint never shows
     a loading state.
   - A query that waits for an interaction, such as a dialog opening, uses
     `enabled`.
   - A server read that failed reaches the island as failed. The island shows
     the failure with a retry and does not fetch by itself: `enabled` keeps the
     query off until the retry. An infinite query with
     `initial: { source: props.requestUrl, pages: [] }` loads its first page
     when that source matches the query's current source.
2. **A later load shows placeholders in the shape of its result.**
   - When the result for the current request is not on screen yet, `Table`,
     `Facts` and `Loading` stand in with the same rows, lines and bands, so
     nothing moves when the data arrives. Such loads are another filter,
     source or page, a refresh the person asked for, a retry of data that
     never loaded, and a detail opening.
   - A refresh that only confirms what is on screen keeps the content
     mounted. That covers a refresh after the person's own save, a timer, and
     a live invalidation.
   - "Load more" adds placeholders after the loaded rows.
   - A list that pages has no "load more" button. It draws only the rows in
     view with `VirtualList` or `Table virtual`, which take the infinite
     query as `paging` and load the next page before the end. The
     repository rule `v2-windowed-lists` flags such a button in a v2 screen.
   - An empty result keeps its empty state until the next result arrives.
     Take its text from the source of the pages on screen, not from the
     requested one: a search that is still loading cannot say that nothing
     matches.
3. **A failed load shows one recovery path.**
   - `Failed` stands only where the data never loaded. That includes a
     failed read for another filter, search, range or page: rows of the old
     one are not its result and must not stay under it.
   - Beside content of the same source that stays on screen, a compact
     `Notice` strip with a retry reports an application-owned failed refresh
     or confirming read.
     It stays until a read works, also while its retry runs, so nothing
     moves.
   - `VirtualList` and `Table virtual` own failed continuation loads. Their
     `Failed` tail offers retry and keeps the loaded rows. Do not add a second
     notice for that paging failure; its retry appends placeholders.
4. **A change is a mutation bound to its button.**
   - Create it with `mutation.create()` and bind it with
     `<Button mutation={save} action={() => save.mutate(vars)}>`. The button
     is busy while the call runs, takes no second press, and reports each
     failure once in a toast with a retry.
   - A form calls `save.mutate()` in `onSubmit` and binds
     `<Button type="submit" mutation={save}>`.
   - The UI catalog's v2 topic "Actions and menus" explains `failed` and
     rows that share one mutation.
   - A mutation can end by leaving the page, for example with
     `location.assign()` or a reload. It then returns a promise that never
     settles once the navigation has started, so the form stays busy until
     the page is gone.

## Create the canonical read

Call `query.create()` inside a Solid component or reactive owner:

```tsx
import { query } from "@k2b/stdlib/solid";
import { createSignal, Show } from "solid-js";
import { inventoryApi } from "./api.client";

type Item = { id: string; name: string };

export default function ItemWorkspace(props: {
  item: Item;
}) {
  const [itemId, setItemId] = createSignal(props.item.id);

  const item = query.create<string, Item>({
    source: itemId,
    initial: { source: props.item.id, data: props.item },
    load: async (id, { abortSignal }) => {
      const response = await inventoryApi.items[":id"].$get(
        { param: { id } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error("Item could not be loaded.");
      return response.json();
    },
  });

  const currentItem = () =>
    item.data()?.id === itemId() ? item.data() : undefined;

  return (
    <Show when={currentItem()} fallback={<p>Loading item…</p>}>
      {(current) => <h1>{current().name}</h1>}
    </Show>
  );
}
```

Use the typed Hono client described in
[Browser clients and mutations](/en/docs/frontend/browser-clients-and-mutations)
instead of raw `fetch()` when the application exposes a typed JSON route.

The `initial` source must match the query's current source according to its
source comparator. A matching snapshot suppresses the hydration request.
Without one, the first load starts after the island mounts. Loads and
subscriptions never start during server rendering.

Each query belongs to the Solid owner that creates it. Equal sources in two
owners do not share data, requests, persistence, or invalidation.

## Render only data for the current source

When a source changes, the query aborts the old request and preserves the
last-good data until the new source commits. This avoids blanking a useful view,
but the old data must not be presented as the new resource.

For resource identity or search results, include the source in the loaded
result and guard the rendered projection:

```tsx
type SearchResult = {
  source: string;
  items: Item[];
};

const results = query.create<string, SearchResult>({
  source: searchUrl,
  initial: {
    source: props.searchUrl,
    data: { source: props.searchUrl, items: props.items },
  },
  load: async (source, { abortSignal }) => ({
    source,
    items: await loadItems(source, abortSignal),
  }),
});

const currentItems = () =>
  results.data()?.source === searchUrl() ? results.data()!.items : [];
```

Use the query states deliberately:

- `loading()` means no snapshot is available for the request;
- `refreshing()` means last-good data remains visible while a canonical load
  runs;
- `stale()` means visible data is not yet confirmed for the current source or
  invalidation;
- `error()` reports the latest failed load.

`error()` belongs to the load. When a component throws while it renders the
committed data, the query stays committed and `error()` stays empty; the
error reaches the island's boundary instead. See
[When an island fails](/en/docs/frontend/islands-and-hydration#when-an-island-fails).

Existing data does not make a refresh error irrelevant. Show a visible retry
or warning when stale data remains, especially before a revision-sensitive
write.

## Refresh and invalidate for different reasons

Use `refresh()` for an explicit reload. It resolves when that attempt settles;
read failure details from `error()`.

Use `invalidate(meta)` when an external action requires a snapshot that began
after that action. Its Promise resolves only after a covering snapshot commits.
If an invalidation arrives during request A, the query starts a follow-up
request B before resolving it.

The invalidation Promise rejects when its covering load fails, the source
changes, the query is aborted, or its owner is disposed. This stronger contract
makes it suitable for live cursor acknowledgement.

## Reconcile writes without changing their outcome

Use `mutation.create()` for user-initiated writes and commands. Capture the
complete intent in mutation variables or one-time context: selected resources,
destination, payload, idempotency key, and correlation ID. `retry()` reuses the
same variables and context and does not run `onBefore` again.

After a successful write, update from the returned canonical resource or
invalidate the affected query. Mutation lifecycle hooks are synchronous and
are not awaited. Do not put required asynchronous reconciliation in an async
`onSuccess` hook.

A durable write and its follow-up read are separate outcomes. If the write
succeeds but invalidation fails, report that the change was saved and the view
could not be refreshed. Do not present the write as failed or retry a completed
non-idempotent command.

See [Forms, prompts, and feedback](/en/docs/frontend/forms-prompts-and-feedback)
for presenting these states.

## Load additional pages

Use `query.createInfinite()` when the island owns an incrementally loaded
result set:

```tsx
type Page = { items: Item[]; nextCursor: string | null };

const items = query.createInfinite<string, Page, string>({
  source: requestUrl,
  initial: { source: props.requestUrl, pages: [props.firstPage] },
  loadPage: (source, { cursor, abortSignal }) =>
    loadPage(source, cursor, abortSignal),
  getNextCursor: (page) => page.nextCursor,
});
```

The query keeps pages intact. The island flattens and deduplicates items and
renders the load-more control or viewport observer. A page that returns the
cursor it was loaded with fails with `error()` and keeps the loaded pages, so
that repeat cannot cause a pagination loop. Longer cycles such as A → B → A
are not detected; the server owns cursors that always advance. Empty pages
are fine as long as their cursor advances.

Concurrent `loadMore()` calls share one request. Refresh and invalidation
supersede load-more and atomically rebuild the number of pages already loaded.
`loadMore()` exposes failures through `error()`; it does not provide the
coverage guarantee of `invalidate()`.

Keep pagination cursors separate from opaque live-event cursors. The server
owns cursor validation and result limits; see
[Pagination and filtering](/en/docs/server/pagination-and-filtering).

## Connect live invalidation

A live event tells the query that its authorized snapshot is stale. In an
island, name the query in `refresh` of `live.create`; it invalidates the query
after each batch and moves the cursor only after the read resolved:

```tsx
import { live } from "@k2b/cloud/browser/live";

live.create({
  url: "/api/inventory/live",
  channel: "warehouse",
  scope: () => ({ warehouse: warehouseId }),
  cursor: initialCursor,
  parse: (data) => InventoryEventSchema.parse(data),
  refresh: [warehouse],
});
```

To pass event data to the invalidation, subscribe inside the query instead.
For an event that does not contain a complete authoritative projection,
invalidate the affected query and let `apply` resolve only after coverage:

```tsx
import { liveConnection } from "@k2b/cloud/browser/live";

subscribe: ({ invalidate }) => {
  const live = liveConnection("/api/inventory/live").subscribe("warehouse", { warehouse: warehouseId }, {
    cursor: initialCursor,
    parse: (data) => InventoryEventSchema.parse(data),
    // Resolves once a snapshot that covers the events is shown.
    apply: async (events) => {
      for (const { data } of events) await invalidate(data);
    },
    resync: () => invalidate({ type: "reload" }),
    unavailable: () => replacePage(),
  });
  return () => live.close();
},
```

When one event affects several queries, wait for all matching invalidations
before `apply` resolves. Directly applying an event is appropriate only when
the event itself is the complete authoritative projection.

`query.subscribe` is owner-scoped and cleanup-aware, but transport-neutral.
The live client owns reconnects, replay, and cursors; the server owns
authentication and access. See [Realtime UI](/en/docs/frontend/realtime-ui).

## Keep navigation reloadable

Use the URL as the query source for reloadable filters, selection, and views.
For enhanced navigation, change the query source, wait until a matching
snapshot commits, and only then call `push()` or `replaceWith()`. Restore the
last committed source when loading the target fails.

Keep the anchor `href` as the document-navigation fallback and handle Back and
Forward through `popstate`. See
[URL state and navigation](/en/docs/frontend/url-state-and-navigation).
