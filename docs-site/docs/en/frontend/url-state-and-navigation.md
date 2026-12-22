---
title: URL state and navigation
navTitle: URL state and navigation
section: Frontend
order: 860
description: Keep durable view state in the URL and navigate without losing server authority.
tags: [url, navigation, filters]
updated: 2026-12-22
---

# URL state and navigation

Put reloadable view state in the URL.

Filters, sorting, pagination, selected resources, active tabs, and date ranges
must survive reload, sharing, and Back or Forward navigation.

## Parse server filters

```ts
import {
  createUrlFilter,
  oneOf,
  page,
  text,
} from "@k2b/cloud/ssr";

const inventoryFilter = createUrlFilter("/app/inventory", {
  search: text("search"),
  status: oneOf("status", ["all", "low", "out"] as const, "all"),
  page: page(),
});

const state = inventoryFilter.parse(new URL(c.req.url));
const nextHref = inventoryFilter.build(state, {
  status: "low",
  page: 1,
});
```

The filter defines parsing and link generation in one place. Build links from
the current state so one control does not erase unrelated filters.

Query state still needs service validation before it reaches SQL.

See [Pagination and filtering](/en/docs/server/pagination-and-filtering) for
the server-side query.

## Declare a v2 list query

A list built with `@k2b/ui/v2` declares its filters, sorts, and groups with
`defineListQuery` from `@k2b/ui/v2/list-query`. This entry is pure TypeScript
without DOM access or Solid, so the page loader and the island import the same
declaration. Every field, value, sort, and group is declared. Labels are the
application's final strings; keys and values are stable codes in the URL.

```ts
import { defineListQuery, field } from "@k2b/ui/v2/list-query";

export const articleQuery = defineListQuery({
  key: "articles",
  fields: {
    status: field.choice({ label: t("Status"), options: STATUS_OPTIONS, common: true }),
    price: field.numberRange({ label: t("Price"), unit: "€" }),
    supplier: field.lookup({ label: t("Supplier"), load: searchSuppliers, resolve: supplierNames }),
    received: field.dateRange({
      label: t("Received"),
      presets: [{ value: "last-30d", label: t("Last 30 days") }],
    }),
  },
  search: { label: t("Number or title") },
  sort: {
    options: { received: { label: t("Received") }, price: { label: t("Price") } },
    default: { field: "received", direction: "desc" },
  },
  group: { status: { label: t("Status") } },
  pageParams: ["selected"],
});

const { state, issues } = articleQuery.parse(new URL(c.req.url).searchParams);
// state.filters.status: readonly ("received" | "sold" | …)[] | undefined
// undefined when the URL cannot hold the follow-up state: show no link then.
const next = articleQuery.set(state, "price", { min: 500 });
const href = next && `?${articleQuery.serialize(next)}`;
```

The field kinds are `choice` (declared values, many or with `multiple: false`
one), `lookup` (values loaded with `load(query, { signal, limit })`, named
with `resolve(ids, { signal })` during server rendering), `numberRange`,
`dateRange` (calendar days), `timeRange` (UTC minutes), `bool`, and `text`.
Both date kinds take presets, and every range may leave one end open:
`price=500..`, `received=..2026-11-30`. `required: <value>` makes a field
mandatory, such as the time range of a log: it is always active and returns
to that value when cleared. A list with one fixed order declares
`sort: { fixed: { field, direction, label } }` and has no `sort` parameter.

- `parse` never throws for URL input. It drops invalid, unknown, duplicate,
  and too long parts and lists them in `issues` with a stable `code`
  (`invalid`, `unknown`, `duplicate`, `too_long`); the page words them.
  Parameters named in `pageParams` and those starting with `_` are not
  reported.
- `serialize` writes `view`, the fields in declaration order, `q`, `sort`,
  and `group`, and omits defaults, so equal states give equal URLs. Pass the
  current parameters as `base` to keep the page's own ones. Whatever it
  writes, `parse` reads back to the same state. Commas, colons, slashes, and
  `@` stay readable (`level=warn,error`); everything else is encoded.
- `set` is the one way to a follow-up state: it changes one filter, the
  search (`"q"`), the `"sort"`, or the `"group"`. It never throws and
  returns `undefined` when the value is not valid or the URL cannot hold the
  result, such as a query longer than `LIST_QUERY_MAX_LENGTH` (2,000
  characters). Offer no link or action then. `clear` and `reset` always fit.
- `serialize` throws a `RangeError` only for a state built by hand that the
  URL cannot hold; states from `parse`, `set`, `clear`, and `reset` always fit.

**The application filters and stores views itself.** `@k2b/ui` neither
filters nor stores. The page loader turns the parsed state into its own SQL
with its own access checks, counts what it shows, and resolves lookup names.
Saved views are `{ key, label, query }`, where `query` is the serialized
state. The `ViewStore` type describes a store; the application implements it
in a cookie, in its own table per person or for everyone, or not at all, and
its server checks every write.

## Keep search and filters together

In a v2 list, give `FilterBar` a search `Input` in its `search` slot.
Use the same parsed state for the field, filters, order and result count.
Submit the words with Enter. Pass the other query parameters to
`send.params` so filters survive a GET submission, omitting pagination.
Clearing the field removes only the words. Show `resultsState="loading"`
while counting and `resultsState="error"` if the count fails. Reserve zero
for a successful query with no matches.

Accounts and Notebooks navigate to server-rendered results. Spaces keeps
the selected task and adds a history entry when the matching list, table
or board arrives. Back and Forward restore both the query and its results.

For a compact host toolbar place the search and a `FilterBar variant="toolbar"`
in a wrapping flex row. Two filters wrap between statements when the column
is too narrow. Three filters move the whole bar below search.
Keep each suggestion in the search combobox tied to its field. Picking a
supplier calls `query.set(state, "supplier", [id])`. Keep the old state and
explain the error if the address cannot hold the change. Use `field.lookup`
for remote results with a second line (`meta`) and a result limit.
A number range with equal ends reads as an exact match, including zero.
On phones, long selections wrap in the filter sheet so the full value stays visible.

For a fixed category tree, supply parent codes on the choices. Each count
includes that category and its descendants. Pass counts to the bar with
the other filters applied. A search keeps the path to each result visible.

```ts
const category = field.choice({
  label: t("Category"),
  counts: true,
  options: [
    { value: "home", label: t("Home") },
    { value: "vases", parent: "home", label: t("Vases") },
  ],
})
```

Include this field in the query. A selection of Home saves only
`category=home` in the address. On the server, use
`category.tree?.selection(state.filters.category ?? []).included` to get
the matching codes, including `vases`. An empty selection adds no restriction.
Codes must be unique and each branch must lead to a root.

## Search server-rendered lists

Use the shared `SearchBar` for a list whose results come from its page loader:

```tsx
import { SearchBar } from "@k2b/cloud/ssr/islands";

<SearchBar
  action={inventoryFilter.build(state)}
  value={state.search}
  placeholder="Search inventory…"
  ariaLabel="Search inventory"
/>;
```

`action` is required. Include every query parameter the search should retain.
The component submits a native GET form and clears through a normal link, so
both actions work directly in server HTML and inside an existing island.
It needs no separate island wrapper. Inside a page swap scope, submitting
and clearing the search replace the current history entry. The server
receives a request when you submit. Back returns to the preceding page.

By default, the input replaces `search` and resets `page`. Use `param` and
`pageParam` for other names, including cursor pagination. Other parameters,
including repeated values and other searches on the page, become hidden form
fields. Clearing removes only this search and its pagination parameter.

`value` defaults to the search in `action`. Parse and trim submitted text on
the server, for example with `text()` above; an empty GET input is sent as an
empty string. Labels inherit the UI locale unless explicitly supplied.
Pass `disabled` when surrounding work must block both searching and clearing;
this also applies when placing the component inside a disabled `<fieldset>`.

## Use links first

Use anchors for navigation. Tables, pagination, range controls, and filter
chips should work without JavaScript.

An island can use `@k2b/ssr/nav` when it can update the visible state
without a full document render:

```tsx
import {
  Link,
  listenPopState,
} from "@k2b/ssr/nav";
import { onCleanup, onMount } from "solid-js";

onMount(() => {
  onCleanup(
    listenPopState(({ url }) => {
      setSelected(url.searchParams.get("item"));
    }),
  );
});
```

Call `push()` or `replaceWith()` only after the island has loaded or applied the
new state. Pass the link's `signal` to the request and check for abort before
applying the result. A newer navigation takes ownership of history.

Use `Link` for island links and `data-nav-replace` for a page search.
When an island listens to existing HTML, use the same decisions as the
page swap. A link or form inherits `<base target>` unless it has its own
target. An empty target and `_self` both select the current frame.

- `linkClick(event)` from `@k2b/ssr/nav` returns the anchor for a plain
  click in the current frame. Check its origin and path before taking
  the click. Leave the event alone on `undefined`. A leave guard can
  pass `{ includeDocument: true }` to also see document links.
- `getFormUrl(event, accepts?)` from the same module returns the URL
  for a plain same-origin GET. The optional predicate checks the action
  before the browser collects the fields. Leave other submissions to
  the browser, including those with a named button or a submit override.

Neither helper cancels the event. Call `event.preventDefault()` only
after deciding to handle the destination.

For a reactive query, bind its source, readiness and error directly. The
query keeps its existing loader and owns the rows.

```tsx
import { createNavigation } from "@k2b/ssr/nav";

const navigation = createNavigation({
  source: state,
  setSource: setState,
  href: (next) => path + "?" + list.serialize(next),
  ready: () => !rows.stale() && rows.data()?.source === sourceKey(state()),
  error: rows.error,
});
navigation.follow((url) => url.pathname === path ? list.parse(url.searchParams).state : undefined);
const change = (next: ListState) => navigation.navigate(next, { replace: true });

<FilterBar history="manual" query={list} state={state()} onChange={change}
  end={<ListOrder history="manual" query={list} state={state()} onChange={change} />} />
```

If the same URL can open from different places, use `state: (target) => …`
to store a plain object or `null` with that entry. For example, a search hit
can keep the previous list position instead of scrolling to its row. Read
the entry with `navigation.follow((url, state) => …)`. The address and this
data commit together.

On failure the source rolls back. Show `navigation.failed()?.error` with its
`retry` action. The failure includes the requested `target` so the island
can put the action in the correct pane. `navigation.cancel()` dismisses a
failure or cancels an outstanding request. If Back or Forward already moved
the address, a failure or
cancellation restores the visible result's address too. This holds even
when another control interrupts the read. A second Back or Forward always
keeps its own entry. A selection that Back should undo uses `navigate(next)`;
choosing the address that is already shown adds no entry. When you handle a
failed Back or Forward yourself, a retry replaces the arriving entry too: a
push would cut off Forward.
Search and filters replace the current entry. With `history="manual"` the
island alone handles history and traversal. By default the controls replace
the address immediately for local state. Use `history="push"` to keep distinct
entries for explicit changes.

For server-backed state, set the query source first and commit history only
after data for that source applies. If the target load fails, restore the last
committed source so a later refresh or live invalidation cannot apply data for
a URL the browser never entered. See
[Server-backed state](/en/docs/frontend/server-backed-island-state).

Use `listenPopState()` whenever an island changes history. Otherwise the URL
and visible state diverge after Back or Forward.

The navigation helper has no route matching and no client loaders. When the
server must produce the next result, use a normal link: a document load, or a
page swap where the host installed one.

## Swap server-rendered pages

A page swap keeps the document and replaces only the content column with the
next server page. A navigation rail or an open side panel stays as it is.
Every application can use the generic `@k2b/ssr/nav` contract. Cloud provides
the opt-in integration described below.

The server page declares the parts:

```html
<div
  data-nav-shell="inventory:user-42:en:standard:3f9a"
  data-nav-scope="/app/inventory"
  data-nav-attributes="data-mode"
>
  <nav><a href="/app/inventory/low">Low stock</a></nav>
  <main data-nav-root><h1>Inventory</h1></main>
</div>
```

- `data-nav-shell` is a signature that nav compares and does not read. Put
  everything into it that must be equal for a swap: the application, the
  user, the locale, the layout kind, and the build.
- `data-nav-scope` is the path prefix of links that swap. `/app/inventory`
  takes `/app/inventory/low`, not `/app/inventory-old`.
- `data-nav-root` is the column. The fetched page's column replaces it.
- `data-nav-attributes` names shell attributes that the fetched page sets or
  removes, for example a layout mode.
- `data-nav-replace` on a link or a plain GET search form updates the
  current history entry. Use hidden inputs for filters that should survive
  the search. Keep the submit button unnamed and give the form its action.
  Other targets, named submit buttons, form overrides, files and requests
  outside the swap scope keep the browser's native behavior.
- `data-nav-document` on a link keeps its document navigation, for example
  for a file download without `download`. Mark every in-scope link to a
  non-HTML resource this way or with `download`: otherwise the swap fetch
  learns the type first, and the server receives the request twice. Keep
  this in mind for single-use links.

An island outside the column installs the swap once:

```tsx
import { installPageSwap } from "@k2b/ssr/nav";
import { onCleanup, onMount } from "solid-js";

onMount(() => onCleanup(installPageSwap()));
```

In a swap host, the loader imports modules that are used only outside the
column first. Modules with an instance in the column load after them, also
for their instances outside it, because importing a module mounts every
instance. An installer outside the column therefore precedes column islands
that write history. Use the installer island only outside the column.
`listenPopState()` remains safe in either installation order.

A click that an island handler prevented is never swapped. Modifier keys,
`target`, `download`, `rel="external"`, other origins, links outside the
scope, and hash links on the same page stay native. `swapPage(href, {
replace })` starts a swap from code. A swap to the current address replaces
the current entry by default. Pass `replace: false` to make that visit a
separate entry. To show the current page again after a
change, pass `{ replace: true, scroll: "preserve" }`: the window and keyed
regions keep their scroll position instead of starting at the top.

`refreshCurrentPath()` shows the current page again in place. With an
installed swap and the page in its scope, it is a soft refresh: nav fetches
the page and updates the shown column node by node, without a history entry.
It keeps the following:

- the window and region scroll, and the focus;
- text typed into fields, within the record it was typed for;
- an open dialog, unless its own island renders again;
- the state of every island whose props did not change: that island stays as
  it is.

Give each element that shows one record, such as a row or a card,
`data-key` with the record's id. Siblings with `data-key` are matched by key:
a record that moved keeps its nodes, typed text, and focus. Other nodes are
matched by their place among unkeyed siblings.

An island whose props changed renders the new props in its wrapper, and the
focus moves to the same place. An island that holds work (typed text, a dirty
`protectUnsavedInput()` editor, or an input method composition) never renders
again, because its new markup could drop, rename, or disable the field. Inside
a keyed record it keeps its older data while the rest of the page updates.

Unsaved work never moves into another record. Before nav changes anything, it
checks every node it would remove, replace, move, or render again, and defers
the whole soft refresh when:

- a node with work would leave;
- an island with work and new props sits outside a keyed record;
- work outside a keyed record would move, or the server text around it
  changed, also when the field sits deeper in the row;
- siblings share a `data-key` and work sits among them: duplicate keys cannot
  tell records apart, so such siblings match only by place.

A deferred refresh leaves the column as it is. `window` receives
`ssr:nav-refresh-deferred` with `detail: { root }`, also when keyed islands kept
their older data. Nav then refreshes again by itself once the work no longer
stands in the way: it checks the fetched page once a second and right after the
person leaves a field, changes a value, or finishes a composition. It never
starts while a swap is pending. Any navigation the person starts ends the
wait: a swap, another refresh, a history push or a replace to another address,
a hash jump, or Back and Forward within the page. A navigation a leave check
vetoes keeps it waiting. The soft refresh asks nobody.

Inside an island with `protectUnsavedInput()`, its `dirty()` decides what is
unsaved: a saved draft that stays in its field is no work. Elsewhere a field
counts as work while its text differs from the server's markup, so guard every
editor whose saved text stays in place.

`refreshCurrentPath()` resolves with how it ended: `"refreshed"`,
`"deferred"`, or `"loaded"` (a document load, a swap after a redirect, or a
newer navigation that took over). A soft refresh drops the early request of a
pressed link. When the page redirects elsewhere, it swaps to that page; a
failure loads the document once. Without a swap, or outside its scope,
`refreshCurrentPath()` reloads the current history entry, preserving any
query and fragment. This also refreshes a page opened at an anchor.

The swap fetches the page and loads its island modules before it changes the
old column. Then it disposes the old islands, pushes history, replaces the
column, sets the title, mounts the new islands, focuses the first visible heading of
the column, and announces the title. A newer navigation cancels a pending
swap, also a native form submission, an island's `Link` click, or a
`navigate()` call. A swap that starts while a `Link` handler still loads
wins as well: that handler's `push`, `replaceWith`, and `fallback` then do
nothing. Island cleanups should not navigate: they run inside the swap.

On a direct visit, the browser shows the server HTML before the islands mount.
During a swap, a ready island renders from its props without first connecting
its server copy to the document. Static content outside the island stays intact.

Any failure loads the requested URL as a document, so the person sees what a
reload shows: a failed request, a status other than 200 such as an expired
session's 403, a response that is not HTML, a redirect out of the scope, a
different signature, another `<base>`, `lang` or `dir` on `<html>`, a new build
with another module prefix or other stylesheets, or a module that fails. The
old column stays untouched until then; there is no half-swapped page. Inline
scripts in the fetched page do not run; give page data to islands as props.

`installPageSwap({ timeout })` bounds the fetch and module loading in
milliseconds. Past it, the swap gives up and loads the document, so a hanging
request never leaves the old page pending. Without `timeout` there is no
limit.

`installPageSwap({ generationCookie, prefetch: true })` starts a link's request when a mouse,
pen, or finger presses it, instead of at the click that follows. The press
lasts about 100 ms with a mouse and longer with a finger, and the server works
during that time. Only the click of that press uses the answer, at most 2
seconds later. A newer press, a cancelled touch (a scroll), or a drag drops
it. The swap runs every check above on the answer.

Hover and keyboard focus fetch nothing. A page fetched on intent would show
what the server allowed seconds earlier, under the session that was current
then, without a check at the click.

Nav starts an early request only for links that it would swap: same-origin
pages inside the declared scope. Only the activation of the pressed link takes
the request: another link to the same page, or `swapPage()` from code, fetches
again. An unused request ends when its 2 seconds are up. Nav never starts an
early request:

- for a press with Ctrl, Cmd, Shift, or Alt, or with another button than the
  primary one, because a new tab or window follows, not a swap;
- for the page that is already shown;
- for links inside an element with `data-nav-prefetch="off"`, and `Link`s
  with an `onNavigate` handler at the time of the press, because the island
  owns their click;
- on data saver or 2G connections.

The server anchors the session. Each answer names the session generation it
was rendered under in its `Nav-Generation` header. The server gives the cookie
`generationCookie` a new value whenever the browser's session changes: sign-in,
sign-out, renewal, or an account switch. That covers every way to change the
session, form posts and other tabs included, because the cookie changes
together with the session cookie. With `generationCookie` set, every swap reads
the cookie from `document.cookie` right before it commits: a first try, a
retry, Back and Forward, and a soft refresh. A page whose header differs from
the cookie loads as a document instead, once, with the fallback reason
`session`. A missing header and a missing cookie count as equal: without the
cookie no session has changed since that page was rendered. An early answer
needs both; without them the swap fetches the page again.

A state change in this tab also drops the early request, even when the click
has already taken it and it is still loading:

- a `fetch()` or `XMLHttpRequest` with a method other than GET, HEAD, or
  OPTIONS, when it starts and when it ends;
- a form submission;
- a page restored from the back-forward cache.

Whenever an early answer is not shown, the swap fetches the page again. An
access right revoked between the press and the click, about 100 ms, races the
early request exactly as it races any navigation already on its way: the
server answered while the right still held. An early request sends the header
`Purpose: prefetch`, so servers can count early requests. A route that must
not do work before the click answers it with an error status; the click then
loads the document. Give an in-scope link whose GET request changes something
`data-nav-prefetch="off"`, or better make that change a POST.

Right before such a document load, `window` receives `ssr:nav-fallback` with
`detail: { reason, url, status? }`. `reason` is a stable code: `network`,
`timeout`, `status`, `content-type`, `redirect`, `shell`, `assets`, `head`,
`module`, `commit`, `history`, `history-limit`, `session`, or `error`; `status` names a non-200 response.
Hosts count it to find pages that keep falling back. `url` is the requested URL;
strip it before reporting. Links outside the scope are not failures and emit
nothing.

A swap keeps the document's `<head>`. It takes the fetched page's title and
`<meta name="description">`. It compares only `<base>`, the stylesheet links,
and `lang` and `dir` on `<html>`; a difference there loads the document. Put
every other head difference, such as inline styles, the viewport, or a
canonical link, into the shell signature. Cloud does that for its layouts.

Back and Forward fetch another server page's column without a document load.
Within the shown page, `listenPopState()` lets islands restore state from the
URL without fetching. It never reports a traversal to another server page.
Nav restores window scroll and keyed `data-scroll-preserve` regions from the
arriving entry once, right after its islands mount; within a page, islands
still own region scroll. An asynchronous same-page replacement can ask nav to
[restore the saved position after its DOM commit](#restore-a-list-after-an-asynchronous-history-commit).
Cross-page islands that load content after mounting still manage that later
rendering themselves. A traversal that cannot swap reloads the arriving URL.

For progress that belongs to one history entry, import `savePageState` from
`@k2b/ssr/nav`. For example, call `savePageState({ loadedRows: 60 })` once a
list has grown and read `history.state?.loadedRows` when it mounts again.
This merges fields into a plain object, creates one from `null` and leaves
other state values untouched. The URL stays the same. Use `replaceUrl()` for
filters that belong in the address. Both calls leave the arriving entry
alone while Back or Forward loads a different server page, even if a pending
scroll or search timer fires in the old column.

Add `data-scroll-page` to a keyed region to restore it on Back/Forward and
reload recovery while starting push and replace swaps at the top or hash
target, without copying the departing page's position.

For a traversal that proceeds to a swap, nav dispatches `ssr:nav-popstate` on
`window` with the `PopStateEvent` as `detail`, for code that keeps its own history
bookkeeping, such as `@k2b/ui` dialogs. Shell code outside the swapped
column, such as a panel or a rail, misses cross-page traversals through
`popstate` and `listenPopState()` as well; it follows them through
`ssr:nav-popstate`. Install before islands register raw `popstate` listeners. Prefer
`listenPopState()`, which is safe in either order. Keep history state a plain
object or `null`: nav preserves its fields and reserves `"@k2b/ssr/nav"` for
`{ page, position, scroll? }`. Other state values stay unchanged and unmarked;
returning to them fetches the server page or reloads the document.

While installed, nav sets `history.scrollRestoration` to `"manual"`. Uninstall
restores the previous value for the current entry only; entries created while
installed stay manual. The history wrappers stay installed but become
inert. Reloads retain page identity and scroll snapshots for up to 50 entries;
`"@k2b/ssr/nav:scroll"` is reserved in sessionStorage. bfcache returns check the
arriving entry. Dialog-only traversals remain with the dialog history owner.

After each committed swap, `window` receives `ssr:nav-swapped` with
`detail: { root }`, where `root` is the inserted column. It fires once after
islands mount, scroll restores, focus moves, and the title is announced.
This includes pushes, replaces, Back, and Forward. Document loads and failed
swaps emit no event. A listener error does not trigger a document load.

## Cloud page swaps

Built-in Cloud applications use page swaps for their signed-in application
and administration pages. Moving to a different application loads its
document. An application author opts in with
`defineApp({ pageSwap: true, ... })`. The default is off. A list
of paths, such as `pageSwap: ["/app/inventory/:itemId/history"]`, limits swaps
to pages under one of them and to links within the matched path; see
[Define an app](/en/docs/build/define-app#keep-the-shell-during-page-navigation).
Before you opt in, move every `beforeunload` guard of the swapped pages to
[`protectUnsavedInput()`](#protect-unsaved-input) and give the app the
browser tests described in [Swap stability](#swap-stability).
Cloud keeps the rail, panel slot, and provider document. The workspace switcher,
links in a row's menu, and the app menu behind the page title on phones use
the same page swaps as links in the column. For a custom
menu with a transient history entry, pass `beforeNavigate` to an enhanced
`Link`. The loading bar starts at the click. Close the menu and await the
return to the page in this callback. Returning `false` cancels the link
and clears its pending state. The link also stops if the page then shows
another address than at the click. A menu that changes the address while it is
open, for example with a filter, must keep that address when it closes. Do the data read in `onNavigate` so
that it receives the signal of the selected destination.
Cloud starts enhanced links immediately, including links in menus rendered in portals.
Its shell sets `data-nav-transition="none"` to skip view capture. For
programmatic changes use `swapPage()` to show another page and
`refreshCurrentPath()` to update the current one. Await the operation so a
cancelled navigation also releases the pending button. Use `documentNavigate()`
when leaving the document is required, for example to sign in again.

A swap replaces the header, banners, warnings, page trail, main content, footer,
and the page's shell data. Regular and full-page layouts can
swap between each other.

Cloud starts the request of a swapping link when it is pressed, as described
for [`installPageSwap({ generationCookie, prefetch: true })`](#swap-server-rendered-pages), with the
[session generation cookie](/en/docs/identity/authentication#browser-sessions)
`cloud_sg`. Every SSR page sends the generation it was rendered under as
`Nav-Generation`, and the browser session is also part of the shell signature.
A press without a click, such as a touch that becomes a scroll, costs the
server one page render.
In these apps `refreshCurrentPath()` is the
[soft refresh](#swap-server-rendered-pages): show a change with it instead of a
page swap of the current URL. While unsaved work defers it, the shell shows
"Newer data available" with a Refresh action until the page refreshed.

Back and Forward restore the page scroller; a link opens the next page at the
top, or at its hash target. A pending navigation shows a thin bar immediately.
After 200 ms the cursor also indicates progress. The previous page stays
visible until the next one arrives. With reduced motion the bar stays full
width. The shell starts enhanced links without a view capture. An island
with independent panes can report their pending selections with
`trackNavigation(pending)`. Exclude background refreshes and prefetches.

The panel follows the arriving page's consent answer, and the rail and phone
tab bar follow its rail preferences.

Classic pages and pages with `Layout ui="v2"` can share one document. The
body carries the app colours for both themes. The arriving column sets its
own UI scope, header, and navigation controls.

`focusMode` pages and links outside the current app route prefix load a
document. Cloud also loads a document when the shell changes. This includes
changes to the user, session, locale, theme preference, page theme, app
appearance, build, panel providers, navigation entries, legal or search
links, profile, or announcements. Every swap request passes through the same
server route policies as a reload.

Column islands use `listenPopState()` and `navigate()` for their own URL state.
The loader mounts the shell islands that are used only outside the column
first, so Cloud installs page swaps before column islands write history.
`listenPopState()` is safe regardless of installation order and reports only
same-page traversals. Shell code follows `ssr:nav-popstate` for cross-page
traversals and `ssr:nav-swapped` for the committed content.

Web Vitals belong to the document. INP and CLS cover every swapped page and
carry the route template of the page that loaded the document.

Protect unsaved column state with `protectUnsavedInput()` as described below.
`beforeunload` is not consulted during swaps.

Cloud bounds each swap by the gateway's idle timeout of 10 seconds. A page
that takes longer loads as a document instead. Each fallback of a signed-in
person is recorded once in the `page-swap` log with the app and the reason,
without path, query or person (see [Observability](/en/docs/operations/observability#page-swap-fallbacks)).

### Swap stability

A swap must never leave a page that a reload would not show. Cloud holds
page swaps to this contract; the framework tests in `packages/ssr/test/engine`
and each app's swap tests check it in Chromium and WebKit:

- **Fallback:** a failed request, a timeout, any status other than 200 (an
  expired session included), another build or asset version, another shell,
  a changed head, a failing island module, and a commit or history conflict
  each load the requested URL once as a document. The old column stays until
  then. Each fallback is reported with its reason.
- **History:** Back and Forward swap the arriving page and restore its scroll;
  a new page opens at the top or its hash. Focus moves to the first visible heading,
  and the title is announced to screen readers. When an island replaces that
  heading during mount or refresh, the matching heading keeps focus without
  scrolling. If the person moved the focus
  while the page loaded to a part the swap keeps (a field of the shell), it
  stays there. A swap that a focused search
  field started (Enter) keeps that field instead: the only field of the new
  page with the same `type`, `name`, `aria-label` and `aria-labelledby` text takes the words typed
  while the page loaded, the caret and the focus. Unnamed fields, fields whose `aria-labelledby` names a missing element, passwords and
  fields with `autocomplete="off"` (also from their form) carry nothing, and only `swapPage()` carries a field,
  never a link. The island hears an `input` event only for words typed while
  the page loaded, so a search that trims its words does not start again.
- **Head:** title and description follow the page. Language, theme, user,
  build and app are part of the shell signature, so a change of any of them
  loads the document, and with it the right `lang`, head and accent color.
- **Cleanup:** the old column's islands are disposed before the new ones mount,
  so their `onCleanup` stops timers, sockets, listeners and live
  subscriptions. 50 swaps leave window and document listeners, the head and
  the shell at their size after the first. Shell islands outside the column,
  such as the rail, the panel and toasts, keep their state.
- **Live updates:** `liveConnection()` shares one socket per page and closes
  it when the last subscription closes; a swap subscribes once per mounted
  island.
- **Unsaved input:** `protectUnsavedInput()` asks before a swap and the
  browser asks before a document load, as before page swaps.
- **Access:** every swap fetch passes the same route policy and SSR permission
  checks as a reload, and the column is the server's HTML for that URL.
- **Other apps:** links outside the app's route prefix stay document loads.

## Protect unsaved input

For a draft or form, call `protectUnsavedInput()` while the island renders. It
asks your dialog before a page swap leaves and lets the browser ask before a
document load, such as a reload, a closed tab, or a link to another app:

```tsx
import { protectUnsavedInput } from "@k2b/ssr/nav";

protectUnsavedInput({
  dirty: () => form.dirty(),
  confirm: () => prompts.confirm(t().discardChanges, { variant: "danger" }),
});
```

`confirm` may return a promise. Once the person confirms, the island does not
ask again on its way out, also when the swap falls back to a document load.
Declining keeps the page, its input and, for Back or Forward, the whole
history: the entries before and after the current one stay. A `confirm` that
throws or rejects counts as declined and is reported; the next way out asks again.

Several unsaved inputs on one page, such as a form and its `UnsavedBar`, ask one
after the other. Input that an earlier answer saved or discarded is not asked.
The navigation runs once all of them agreed. When one declines, or another
navigation takes over before the page changed, all of them stay protected.

Back and Forward between entries of one page are not swaps. They reach
`listenPopState()` unasked, because most of them keep the input: a tab, a
filter, a closing dialog. When an address of the same page would replace the
input, such as another note in the same editor, name it with `leaves`:

```tsx
protectUnsavedInput({
  dirty: () => draft() !== saved(),
  // Only an address of this page that would replace the draft.
  leaves: (url) => url.searchParams.get("note") !== openNote(),
  confirm: () => askToDiscardChanges(),
});
```

The question then comes before any `listenPopState()` handler runs. A confirmed
Back or Forward repeats the same move. Never undo a declined one in the
handler: the browser already stands on the arriving entry, so a push cuts off
Forward and a replace overwrites that entry. `leaves` is asked only while a page
swap is installed, as Cloud does for `pageSwap` pages; a side panel's own
document has none. Ask before the island's own links and actions with the same
question.

For your own decision logic, call `onBeforeLeave()` while an island renders or in `onMount` to protect
unsaved input before an in-scope link click, `swapPage()`, or a Back/Forward
swap leaves its page:

```tsx
import { createSignal } from "solid-js";
import { onBeforeLeave } from "@k2b/ssr/nav";

export default function Draft() {
  const [dirty, setDirty] = createSignal(false);
  onBeforeLeave((event) => {
    if (dirty() && !window.confirm("Discard unsaved changes?")) {
      event.preventDefault();
    }
  });
  return <form onInput={() => setDirty(true)}><textarea aria-label="Draft" /></form>;
}
```

The check ends with its Solid owner; the returned function also removes it.
Only islands inside the current `data-nav-root` column are asked. Shell and
rail islands stay mounted and are not asked. Without an owner, or with an
owner outside an island, the check applies to every swap until disposed.
Registration does nothing on the server.

Checks run synchronously in registration order. Each gets its own event with
an absolute `url` and, for Back/Forward, a signed `delta` (negative for Back).
The first `preventDefault()` wins; later checks are not asked. A check that
throws allows navigation and reports the error through `reportError()`, even
if it prevented before throwing. Return values and promises are ignored.

For your own async dialog, veto first and wait for `event.restored` before
opening it. After confirmation, clear the dirty state and retry the navigation.
Replace the check above with this one; `askToDiscardChanges()` is your dialog:

```tsx
import { onBeforeLeave, swapPage } from "@k2b/ssr/nav";

onBeforeLeave((event) => {
  if (!dirty()) return;
  event.preventDefault();
  void event.restored
    .then(() => askToDiscardChanges())
    .then((confirmed) => {
      if (!confirmed) return;
      setDirty(false);
      // A history-backed dialog replaced the forward entries: only Back can traverse again.
      if (event.delta !== undefined && event.delta < 0) history.go(event.delta);
      else void swapPage(event.url.href);
    });
});
```

`event.restored` resolves when history is back on this page's entry: right away
for a vetoed click or `swapPage()`, after rollback for Back/Forward; it never
rejects and stays pending if nobody vetoes.

A check must not write history itself: open history-backed dialogs after
`event.restored`; if a check writes history during Back/Forward, nav loads the
document.

A vetoed click or `swapPage()` leaves the URL, history, column, and any older
pending swap untouched. A vetoed Back/Forward aborts a pending swap and rolls
history back to the shown entry. Nav absorbs the vetoed and rollback
popstates: `listenPopState()`, raw listeners registered after nav, and
`ssr:nav-popstate` see no navigation. Popstate and Navigation API listeners
registered before nav, such as `@k2b/ui` dialog-core, still see both; a
multi-step vetoed Back past an open history dialog therefore closes that
dialog. While rollback is pending, all further popstates are absorbed without
more checks. Nav uses an absolute
`navigation.traverseTo()` target when the departure key is available, otherwise
`history.go()` using marker positions.
A failed rollback reloads, unless a newer swap committed meanwhile.
With relative rollback, a rapid second traversal can force a reload.
If the traversal delta is unknown or zero, nav cannot roll back and asks no
checks.

Document loads never ask: native links, `data-nav-document`, out-of-scope
URLs, missing shells, `navigateTo()`, `documentNavigate()`, and
`refreshCurrentPath()` outside a swap scope. A soft refresh does not ask
either: it keeps unsaved input. Island-owned `Link` navigation with `onNavigate`,
`navigate()`, raw history writes, and same-page popstates are not swaps; only
`leaves` of `protectUnsavedInput()` asks before a same-page Back or Forward.
bfcache `pageshow` swaps, further traversals during a pending cross-page
traversal, and fragment claims that continue one do not ask again.

Nav does not run or consult `beforeunload` handlers during a swap: there is
no API to ask them, and a synthetic event shows no dialog. `onBeforeLeave` is
the contract for swaps. Keep `beforeunload` for document loads, such as a
reload, a closed tab, a link outside the scope, or a swap that fails after the
checks allowed it and loads the document.

## Transient UI state

Hover, focus, open menus, unsaved field input, and temporary panel animation do
not belong in the URL.

Persist workspace geometry only through the shared shell when the product
needs it. Do not add app-specific cookies for shared layout behavior.


## Restore a list after an asynchronous history commit

With page swaps enabled, the shared navigation owner keeps each history entry's
window and keyed `data-scroll-preserve` positions. If a `listenPopState()` handler
replaces a list asynchronously, call `deferScrollRestore()` during the handler,
then invoke its returned completion immediately after committing the new DOM:

```tsx
onCleanup(listenPopState(({ url, deferScrollRestore }) => {
  const restore = deferScrollRestore();
  void replaceList(url).then((committed) => { if (committed) restore(); });
}));
```

Here `replaceList` is application code: it must abort or ignore stale responses
and resolve after its DOM commit. Nav keeps the entry's saved position while it
loads and restores it once after that commit. A newer navigation, uninstall, or
user input cancels the replay. Always complete an applied DOM commit, even after
user input cancelled its replay, so subsequent captures observe the new list.
Keep the shared history owner; do not add a separate application scroll map for
this case. Without an installed page swap, the completion does nothing.
