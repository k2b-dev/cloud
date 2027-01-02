# @k2b/ssr

Minimal SSR + islands framework for SolidJS on Bun, developed in the
[k2b monorepo](https://github.com/k2b-dev/cloud).

## Overview

This library renders Solid components on the server and renders only interactive islands again on the client.
The browser scripts start in Safari 15.4 and later; the look is only tested in current browsers.

It uses file conventions:

- `*.island.tsx`: SSR, then client re-rendered (use the imported island in JSX by its import name; a variable that
  holds it, such as `const Island = flag ? A : B; <Island />`, renders without its island wrapper and never runs in
  the browser: write each island out, `flag ? <A {...props} /> : <B {...props} />`)
- `*.client.tsx`: client-only (no SSR HTML content)
- `*.tsx`: server-only output

Islands are not hydrated. When an island's code loads, the client clears the
island's server HTML and renders the component again from its props, which the
server writes as Seroval JSON data into a comment, the wrapper's first child
(`<!--ssr-props:{…}-->`). CSS selectors and `textContent` do not see the
comment, so the server markup looks to them as it does after mounting. Props
are never evaluated, so pages work under a Content Security Policy without
`'unsafe-eval'`. Serve pages with their HTML comments: a proxy or optimizer
that strips them (for example mod_pagespeed `remove_comments`) leaves every
island without props: it shows its error fallback, and the browser console
reports `[@k2b/ssr] Island props comment missing (<!--ssr-props:…-->): does a
proxy or optimizer strip HTML comments from the page?`. Three consequences of
re-rendering follow:

- state that exists only in the server HTML inside an island is replaced on
  mount, such as the scroll position of an area without
  `data-scroll-preserve`. Focus and typed text are kept: an element
  focused before the island mounted passes its focus to the element at the
  same place in the new markup, which hears the focus like any other, and typed
  text moves to the same field (see below). Nothing scrolls for it: the page
  and every scroll area around that element stay where the person scrolled
  them, inside the island and around it. Only if one of them cannot, the
  element is scrolled into view, unless it did not take the focus. The areas
  around the element that the address names (`#quiet-hours`) stay where they
  are too, so a link to a place holds when the island starts after the page
  has loaded;
- the page, the scroll areas around an island and the areas with
  `data-scroll-preserve` inside it stay where the person scrolled them, also
  when nothing has the focus. Where the first visible content stands outside
  the island, that content keeps its place, also when the island above it
  changes its height. A component that scrolls by itself in an effect of its
  mount has the last word;
- server and client must render the same markup from the same props, or the
  page shifts when the island mounts.

When one entry loads several instances of the same island, it installs their
markup together before running their `onMount` effects. Each instance still
owns its state, cleanup and error handling. Use `onMount` to measure the
rendered content and `ResizeObserver` to follow later size changes.

If the browser still marks a server-rendered link as active when the island
loads, the island waits for the press to end before replacing the link.
The browser handles the click, so releasing outside the link cancels it.

Text a person typed into a text field (`<textarea>`, or `<input>` of type
text, search, email, url, or tel) before the island mounted moves to the same
field of the new markup. The field is found by tag, type, `name`,
`aria-label`, and its place among fields with the same four; when the new
markup has a different number of such fields, or the field is disabled or
read-only, the text is dropped and never given to another field. Fields that
exist only in the browser's markup, or that the island renders later, for
example behind `lazy` or `Suspense`, drop their text too.

Only fields that received a trusted `input` event count. `html()` writes an
inline listener at the start of `<body>` that records them; a custom template
must keep `body` before any island markup, or text typed above the listener
is not recorded. Values the browser restored by itself stay out; autofill
that fires a trusted `input` event counts as typed.

An `<input>` takes the typed value. A `<textarea>` does too, unless the
island put other text into it itself, such as a restored draft: then the
draft stays and what the person added to the server's text follows on a new
line. An emptied field stays empty. The field hears one bubbling `input`
event with `inputType: "insertReplacementText"`, and a `change` event: at
once when it was not the focused field, on leaving it otherwise. The focused
field keeps its focus and selection. While an input method composition runs
inside an island (a character still being built), the island mounts after
`compositionend`. Password, file, and other fields never move.

## Island lifetime

An island lives until the document unloads or the framework disposes the content
around it. Disposal runs every Solid `onCleanup` and effect cleanup, including
those of an error fallback. Use `onCleanup` to remove global listeners, clear
timers, and release subscriptions.

Just before cleanup, the wrapper dispatches a bubbling `ssr:island-dispose`
event. Code that renders outside the wrapper, such as a portal, can close what
the island opened. Disposal closes every open `@k2b/ui` dialog.

## Size & Philosophy

This framework is intentionally minimal and focused on SSR + islands only.

Current source size (`packages/ssr/src`):

| Component | Lines | Raw | Gzipped |
| --- | ---: | ---: | ---: |
| Core (`index`, `transform`, `build`, island ID + resolver) | ~1,100 | 46.1 KB | 14.1 KB |
| Dev client (overlay + reload, dev only) | ~395 | 11.4 KB | 3.3 KB |
| Adapters (`bun`, `hono`, `elysia`, shared utils) | ~570 | 20.5 KB | 6.6 KB |

Important: these sizes describe framework source code that runs at build time and on the server.
The browser receives only:

- your island bundles
- Solid runtime from your app dependencies
- Seroval `fromJSON` runtime (props are JSON data)
- a tiny island loader snippet

Framework overhead in the browser is intentionally small.

What is intentionally not included:

- no client-side router
- no state management layer
- no CSS-in-JS abstraction
- no build tool wrapper around Bun

Use the libraries you already prefer. This package only handles SSR and islands.
The optional `@k2b/ssr/nav` subpath provides progressive anchor
enhancement for islands, but it still does not add route matching, loaders, or
SPA routing.

## Features

- Small SSR core with Bun-native build/plugin flow
- Adapters for Bun, Hono, and Elysia
- Type-safe Hono page helper via `createSSRHandler`
- Optional progressive navigation helpers via `@k2b/ssr/nav`
- Monorepo support via `rootDir`
- Public path mounting via `basePath` for microfrontends
- Stable file-path-based island IDs (collision-safe across workspace packages)
- Production content-hashed module directories (`/_ssr/<contentHash>/<id>.js`)
- Linked development source maps and validator-aware asset delivery
- Stale generated island assets removed after successful builds
- Visibility-aware development reload with cross-tab SSE coordination
- Default error boundary per island/client instance with a retry fallback

## Install

```bash
bun add @k2b/ssr 'solid-js@^1.9.0'

# choose adapter deps you need
bun add 'hono@^4.0.0'
# or
bun add 'elysia@^1.0.0'
```

`@k2b/ssr` supports SolidJS 1.9 and Hono 4. A plain `bun add solid-js hono`
installs newer major versions that do not work with it.

`@k2b/ssr` brings its own JSX transform (`babel-preset-solid`) and serializer (`seroval`) as dependencies; you only add `solid-js` and an adapter.

### Package scope migration

`@k2b/ssr` is the maintained successor to `@valentinkolb/ssr`. There are no
framework API changes in the scope migration. Replace the dependency and all
root or subpath imports:

```ts
// Before
import { createConfig } from "@valentinkolb/ssr";
import { routes } from "@valentinkolb/ssr/hono";

// After
import { createConfig } from "@k2b/ssr";
import { routes } from "@k2b/ssr/hono";
```

### Upgrading from 0.23

Island props moved from the wrapper's `data-props` attribute into its first
child, the comment `<!--ssr-props:…-->`. Pages rendered through the transform
need no change.

- Code that reads `data-props` (tests, scrapers, measurement scripts) reads the
  comment instead. The text after `ssr-props:` is Seroval JSON in which `<` is
  written as `\u003c` and `>` as `\u003e`; parse it with `JSON.parse`, then
  Seroval's `fromJSON`.
- Code that writes wrappers by hand puts `<!--ssr-props:` + that JSON + `-->`
  first in the wrapper, with `<` and `>` escaped the same way, so the text can
  never end the comment.

## Required TypeScript settings

```json
{
  "compilerOptions": {
    "lib": ["ESNext", "DOM"],
    "jsx": "preserve",
    "jsxImportSource": "solid-js",
    "moduleResolution": "bundler"
  }
}
```

## Quick Start (Hono)

### 1) Create config

```ts
// config.ts
import { createConfig } from "@k2b/ssr";
import { createSSRHandler, routes } from "@k2b/ssr/hono";

type PageOptions = {
  title?: string;
  description?: string;
};

export const { config, plugin, html } = createConfig<PageOptions>({
  dev: process.env.NODE_ENV === "development",
  // For monorepos with separated packages:
  // rootDir: "/path/to/workspace-root",
  // For microfrontends mounted under /docs:
  // basePath: "/docs",
  template: ({ body, scripts, title, description }) => `
    <!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title ?? "App"}</title>
        ${description ? `<meta name="description" content="${description}">` : ""}
      </head>
      <body>${body}${scripts}</body>
    </html>
  `,
});

export const ssr = createSSRHandler(html);
export { routes };
```

### 2) Register plugin in dev

```ts
// scripts/preload.ts
import { plugin } from "../config";

Bun.plugin(plugin());
```

### 3) Create an island

```tsx
// components/Counter.island.tsx
import { createSignal } from "solid-js";

export default function Counter({ initial = 0 }: { initial?: number }) {
  const [count, setCount] = createSignal(initial);
  return <button onClick={() => setCount((c) => c + 1)}>Count: {count()}</button>;
}
```

### 4) Create a page

```tsx
// pages/Home.tsx
import { ssr } from "../config";
import Counter from "../components/Counter.island";

export default ssr(async (c) => {
  c.get("page").title = "Home";
  return () => <Counter initial={5} />;
});
```

### 5) Wire server

```ts
// server.ts
import { Hono } from "hono";
import { config, routes } from "./config";
import Home from "./pages/Home";

export default new Hono()
  .route("/_ssr", routes(config))
  .get("/", ...Home);
```

### 6) Run

```bash
NODE_ENV=development bun --watch --preload=./scripts/preload.ts src/server.ts
```

## Adapter imports

- Bun: `@k2b/ssr/bun`
- Hono: `@k2b/ssr/hono`
- Elysia: `@k2b/ssr/elysia`

## Optional Navigation Helpers

`@k2b/ssr/nav` provides opt-in history helpers and server-rendered page swaps.
It has no route matching or client loaders.

```tsx
import { createSignal, onCleanup, onMount } from "solid-js";
import { Link, listenPopState, type LinkNavigateEvent } from "@k2b/ssr/nav";

export default function Tabs() {
  const [tab, setTab] = createSignal("alpha");

  onMount(() => {
    onCleanup(
      listenPopState(({ url }) => {
        setTab(url.searchParams.get("tab") ?? "alpha");
      }),
    );
  });

  const openTab = (nav: LinkNavigateEvent) => {
    const next = nav.url.searchParams.get("tab") ?? "alpha";
    setTab(next);
    nav.push(`/demo?tab=${next}`, { scroll: "preserve", state: { tab: next } });
  };

  return (
    <Link href="/demo?tab=beta" scroll="preserve" onNavigate={openTab}>
      Open beta
    </Link>
  );
}
```

`Link` renders a real `<a href>` during SSR. Enhanced clicks only run in the
browser for same-origin, left-click navigation without modifier keys. Without
`onNavigate`, the anchor keeps native document navigation, or a page swap
when the host installed one, and ignores `replace` and `scroll`. With
`onNavigate`, the island owns data loading and state updates, then calls `nav.push()`, `nav.replaceWith()`, or `nav.fallback()`.
Pass `nav.signal` to the read. A newer navigation aborts it and makes those
three helpers inert. Guard any local update after an await with the same signal.
Set `viewTransition={false}` on the link or `data-nav-transition="none"` on
its container to start the read immediately without a view capture. Set the
attribute on the navigation shell to include menus rendered in portals and
programmatic `navigate()` calls. An explicit `viewTransition` takes precedence.

Links and GET forms inherit `<base target>` unless they specify their own
target. Both `target=""` and `target="_self"` select the current frame.
Reserved target names are case-insensitive.

For a delegated event on existing HTML, import `linkClick` or `getFormUrl`
from `@k2b/ssr/nav`. Both leave the event untouched.

- `linkClick(event)` returns the anchor for a plain click or press in the
  current frame. Check its origin and route before taking the click.
  Modified clicks, prevented events, downloads, other targets and links
  marked `data-nav-document` or `rel="external"` return `undefined`.
  A leave guard that also needs to see these last two kinds of links can
  call `linkClick(event, { includeDocument: true })`.
- `getFormUrl(event, accepts?)` builds the URL for a same-origin GET
  with text fields. The optional predicate checks the action URL before
  the browser collects fields. Fields replace the query in document order.
  Leave the submission to the browser on `undefined`, including for files,
  named submit buttons, submit overrides and other targets.

If the link lives in an overlay with its own history entry, pass
`beforeNavigate={closeOverlay}`. The pending indicator starts with the
click. Close the overlay and await the return to the underlying entry
in this callback. The link takes ownership of history after the return.
It runs only if the page then shows the same address as at the click: any
other address means that history moved elsewhere. An overlay whose content
changes the address, such as a filter in a menu, must keep that address when
it closes.
Return `false` to cancel the click and clear the pending indicator.
Keep data loading in `onNavigate`, where the abort signal is available.

An island with a reactive query can bind history directly to the query.

```tsx
import { createNavigation } from "@k2b/ssr/nav";

const navigation = createNavigation({
  source: filter,
  setSource: setFilter,
  href: (text) => "/demo?" + new URLSearchParams({ q: text }),
  ready: () => !rows.stale() && rows.data()?.filter === filter(),
  error: rows.error,
});
navigation.follow((url) => url.pathname === "/demo" ? url.searchParams.get("q") ?? "" : undefined);
const search = (text: string) => navigation.navigate(text, { replace: true });
```

The existing query reads and owns its result. `ready` identifies the result
that belongs to the requested source. On failure the source rolls back and
`navigation.failed()` supplies the target, error and a retry. `navigation.cancel()`
restores the committed source or dismisses a failure. Optional `state(source)`
provides the history data that belongs to the confirmed entry. `follow` receives
both its URL and its state. When Back or Forward has already moved the
address, cancellation or failure restores the address of the visible result
as well. This also applies when another control interrupts the read. Another
Back or Forward owns its own entry, even when both addresses are identical.
Returning `undefined` from `follow` leaves an unrelated traversal alone.
Omit `replace` for selections that Back should undo. Choosing the address that
is already shown never adds an entry.

For imperative reads, `beginNavigation()` returns an intent. Pass its signal
to the request, check for abort before applying a result and call `finish()`
in a finally block. `cancel()` also aborts the request. During Back or Forward
use the event's `beginNavigation()` to retain its deferred scroll restoration.
Independent panes that already coordinate their requests can call
`trackNavigation(() => pendingSelection() !== null)` during island setup.
It only contributes to progress. While any island navigation is pending,
`<html>` carries `data-nav-pending`. Keep background reads out of this signal.
Use `replaceUrl()` to reflect already applied query or fragment changes on the
same path while preserving history state. It never loads another page.

Use `listenPopState()` whenever `nav.push()` represents client state. Browser
Back/Forward changes history but cannot infer how an island maps the URL back to
signals or stores. The helper reports the current `URL`, native `PopStateEvent`,
and history state without adding route matching or data loading.

Navigation behavior:

- reactive anchor props remain reactive after `Link` renders
- same-document hash links retain native target scrolling unless `onNavigate`
  explicitly takes ownership
- relative URLs follow `document.baseURI`
- cross-origin `navigate()` calls use full document navigation
- replace navigation preserves existing `history.state` unless `state` is set
- rejected async `onNavigate` callbacks log the error and fall back to a full
  document navigation
- under `prefers-reduced-motion: reduce`, enhanced navigation and
  `startViewTransition()` run the update directly, without a view transition,
  so capturing the old state never delays the navigation
- a view transition that has not reached its update 200 ms after it started is
  skipped (`VIEW_TRANSITION_UPDATE_BUDGET_MS`); the update still runs, only
  without the animation, so a slow capture never holds back the navigation

Available exports:

- `Link`, `installPageSwap()`, `swapPage()`, `NAV_GENERATION_HEADER`, `onBeforeLeave()`, `protectUnsavedInput()`
- `navigate()`, `navigateTo()`, `documentNavigate()`, `currentPathWithQuery()`, `refreshCurrentPath()`
- `createNavigation()`, `beginNavigation()`, `trackNavigation()`, `replaceUrl()`, `NavigationIntent`, `QueryNavigationOptions`
- `captureScroll()`, `restoreScroll()`, `listenPopState()`, `startViewTransition()`
- `BeforeLeaveEvent`, `LinkNavigateEvent`, `LinkProps`, `EnhancedNavigateOptions`, `NavigationScrollMode`, `PopStateNavigationEvent`, `ScrollSnapshot`

Use `data-scroll-preserve="stable-key"` on scroll containers that should keep
their scroll position across enhanced navigation.

### Swap server-rendered pages

A host can let links swap only the content column: nav fetches the next page
as server HTML and replaces the column, while the rest of the document (a
navigation rail, an open side panel) stays. Declare the parts in server HTML:

```html
<div data-nav-shell="mail:user-42:en:standard:3f9a" data-nav-scope="/mail" data-nav-attributes="data-mode">
  <nav><a href="/mail/inbox">Inbox</a> <a href="/mail/export.zip" data-nav-document>Export</a></nav>
  <main data-nav-root><h1>Inbox</h1><!-- server HTML and islands --></main>
</div>
```

- `data-nav-shell`: one element, its value an opaque signature. Put
  everything into it that must match for a swap, such as application, user,
  locale, layout kind, and build. Nav only compares it.
- `data-nav-scope`: a path prefix. `/mail` takes `/mail`, `/mail/x`, and
  `/mail?x`, not `/mailbox`.
- `data-nav-exclude` lists space-separated path prefixes owned by another
  document inside the scope. A link there stays native from the press.
- `data-nav-attributes`: optional names of shell attributes that the fetched
  page sets or removes.
- `data-nav-root`: one element inside the shell, replaced as a whole.
- `data-nav-replace` on an in-scope link or a plain GET search form replaces
  the current history entry. For example, `<form action="/mail" method="get"
  data-nav-replace>` sends the enabled fields, including repeated filters,
  as the new query. Keep filters in hidden fields. The action may include a
  fragment. A submit button with a name or form overrides, a file, an
  external destination or another target keeps native submission. An island
  that handles the submit event itself can call `preventDefault()`.
- `data-nav-document`: keeps document navigation for one link. Use it (or
  `download`) on in-scope links to non-HTML resources; otherwise the swap
  fetch learns the type first and the server receives the request twice.

Install it once, from an island outside the root:

```tsx
import { onCleanup, onMount } from "solid-js";
import { installPageSwap } from "@k2b/ssr/nav";

onMount(() => onCleanup(installPageSwap()));
```

`installPageSwap()` is idempotent per document and returns its uninstall
function; on the server it does nothing. It listens for clicks on `window`, so
island handlers run first and a prevented click is never swapped. Modifier
keys, other buttons, `target`, `download`, `rel="external"`, other origins,
links outside the scope, and hash links on the same page stay native.
`swapPage(href, { replace })` starts the same swap from code. For a swap to
the current URL it replaces the current entry by default, as a link does.
Pass `replace: false` to add a separate visit to the same URL. After a change,
`swapPage(currentUrl, { replace: true, scroll: "preserve" })` shows the page
again where it was: the window and keyed regions keep their scroll position.

With `installPageSwap({ generationCookie })`, every swap commits only while the
page's `Nav-Generation` header equals that cookie (both missing counts as
equal); otherwise it loads the document once with the reason `session`.

`installPageSwap({ generationCookie, prefetch: true })` starts a swappable link's
request when it is pressed, so the click does not wait the press duration for
the server. Only the activation of the pressed link uses the answer, within 2
seconds and with every check. Hover, focus and presses with a modifier key or
another button fetch nothing. The server names the session generation each page
was rendered under in the `Nav-Generation` header (`NAV_GENERATION_HEADER`) and
changes the cookie `generationCookie` with every session change; an early answer
commits only while both match. A non-GET `fetch()` or `XMLHttpRequest`, a form
submission or a bfcache return drops it too; the swap then fetches again. It
skips the shown page, links inside `data-nav-prefetch="off"`, `Link`s with
`onNavigate`, and data saver or 2G connections. Early requests send
`Purpose: prefetch`.

`refreshCurrentPath()` with an installed swap and the page in scope is a soft
refresh: it updates the shown column in place, without a history entry, and
keeps scroll, focus, open dialogs and every island whose props did not change.
Elements with `data-key` are records: they match by key and move with their
nodes. An island that holds work never renders again; in a keyed record it
keeps its older data. When unsaved work would be lost or could move into
another record, the refresh is deferred, `window` receives
`ssr:nav-refresh-deferred`, and nav refreshes by itself once the work ends. It
resolves with `"refreshed"`, `"deferred"`, or `"loaded"`, drops the early
request of a pressed link, and a failure loads the document once. Without
a swap in scope, it reloads the same history entry, including any fragment.

Any failure loads the requested URL once as a document and leaves the old
column untouched until then. Right before, `window` receives `ssr:nav-fallback`
with `detail: { reason, url, status? }`; `reason` is a stable code (`network`,
`timeout`, `status`, `content-type`, `redirect`, `shell`, `assets`, `head`,
`module`, `commit`, `history`, `history-limit`, `session`, `error`) for counting fallbacks. Strip `url`
before reporting it. `installPageSwap({ timeout })` bounds fetch and module
loading in milliseconds; past it the document loads instead. The head stays:
title and `<meta name="description">` follow the fetched page. Nav compares
only base, stylesheet links, and `<html lang>`/`dir`; put every other head
difference, such as inline styles, viewport, or canonical links, into the shell
signature.

For unsaved input, `protectUnsavedInput({ dirty, confirm })` asks `confirm`
before a swap and lets the browser ask before a document load. Its optional
`leaves(url)` names the addresses of the shown page that would replace the
input; Back and Forward to them ask the same question first. See
[Protect unsaved input](#protect-unsaved-input).

In a swap host, the loader imports modules used only outside the column
first. A module with an instance in the column loads after them, also for its
instances outside, because importing a module mounts every instance. So an
island outside the column can install page swaps before column islands write
history. Use the installer island only outside the column.
`listenPopState()` stays safe in either installation order.

A swap fetches the page, then loads its island modules, and only then disposes
the old islands. It pushes history, replaces the column, sets the title and
the declared attributes, mounts the new islands, scrolls to the top or to
the hash, focuses the first rendered heading of the column, and announces the title in
a polite live region. If an island replaces the focused heading during mount
or refresh, the matching heading keeps focus without scrolling.

On a direct visit, the browser shows the server HTML before the islands mount.
During a swap, a ready island renders from its props without first connecting
its server copy to the document. Static content outside the island stays intact.

If the person moved the focus while the page loaded to
an element the swap keeps (a field of the shell, say), the focus stays there. A `swapPage()` called while a single-line text field of
the column has focus (Enter in a search, say) keeps that field for the person
when it still has focus at the commit: the only field of the new page with the
same `type`, `name`, `aria-label` and `aria-labelledby` text takes its text, selection and the focus
instead of the heading, so words typed while the page loaded stay. Its place
never decides: without exactly one such field on each page, and for fields
without a `name`, fields whose `aria-labelledby` names a missing element, passwords, and fields whose `autocomplete` is `off` (their
own, or their form's), nothing is carried and the heading takes the focus. A link, Back and Forward, and a refresh never carry a
field. While the field builds a character with an input method, the commit
waits for `compositionend`. The island hears an `input` event only when the
person typed since the swap started; the page's own words written differently
(a trimmed query) start no new search. A newer navigation aborts a pending swap: another swap,
Back or Forward, a native link or form submission, an enhanced `Link` click,
or a call to `navigate()` or `documentNavigate()`. A swap that starts while
a `Link` handler still loads wins as well: that handler's `push`,
`replaceWith`, and `fallback` then do nothing.

While a swap is pending, the shell carries `data-nav-pending`. A link that
starts the swap carries `data-nav-loading` until the swap finishes or is
cancelled. Use these attributes for progress hints and keep `aria-current`
on the page that is still visible.

Any failure loads the requested URL as a normal document: a status other than
200, a response that is not HTML, a redirect out of the scope, a missing shell
or root, a different signature, a different module prefix, `<base>`, or stylesheet set,
and a module that fails to load or to evaluate. The old column stays until
then. Inline scripts in the fetched page do not run, and only the title and
the description of its head are used.

Back and Forward fetch another server page's column without a document load.
Within the shown page, `listenPopState()` lets islands restore state from the
URL without fetching. It never reports a traversal to another server page.
Nav restores window scroll and keyed `data-scroll-preserve` regions from the
arriving entry once, right after its islands mount; within a page, islands
still own region scroll. For an asynchronous same-page list replacement, call
`navigation.deferScrollRestore()` synchronously inside `listenPopState()`, then
call its returned completion after committing the new DOM. Nav restores that
entry's saved window and keyed regions once; no application history map is needed.
A newer navigation, uninstall, or user input cancels the replay, and a stale
completion does nothing. The application must still abort or ignore stale data
responses before changing its DOM. Existing synchronous handlers are unchanged.
Without an installed page swap the completion does nothing. Cross-page islands
that load content after mounting still manage that later rendering themselves.
A traversal that cannot swap reloads the arriving URL.

```tsx
onCleanup(listenPopState(({ url, deferScrollRestore }) => {
  const restore = deferScrollRestore();
  // This application helper ignores aborted/stale responses and resolves after its DOM commit.
  void replaceList(url).then((committed) => { if (committed) restore(); });
}));
```

While that replacement is pending, nav keeps the target entry's saved snapshot
instead of recording the departing list under it, including another traversal
or reload before the response arrives. Call the completion immediately after the
DOM commit, even if user input cancelled the replay, so later scroll captures
observe the new list.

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

After every committed swap, nav dispatches `ssr:nav-swapped` on `window` with
`detail: { root }` for the inserted column. It fires once after islands mount,
scroll restores, focus moves, and the title is announced, for pushes, replaces,
Back, and Forward. Failures and document loads emit nothing. Listener errors
do not trigger document navigation.

### Protect unsaved input

Call `protectUnsavedInput()` while an island renders or in `onMount`. It asks
your dialog before a swap leaves the page and the browser's own dialog before a
document load:

```tsx
import { protectUnsavedInput } from "@k2b/ssr/nav";

protectUnsavedInput({
  dirty: () => draft() !== saved(),
  // Only an address of this page that would replace the draft.
  leaves: (url) => url.searchParams.get("note") !== openNote(),
  confirm: () => askToDiscardChanges(),
});
```

Back and Forward between entries of one page reach `listenPopState()` unasked,
because most of them keep the input: a tab, a filter, a closing dialog. Return
`true` from `leaves` for an address that would replace the input. Nav then asks
before any `listenPopState()` handler runs. Declining travels back to the entry
the person was on, and the entries before and after it stay. Confirming repeats
the same move. `leaves` is optional and needs an installed page swap; the
island asks before its own links and actions itself.

Several unsaved inputs on one page, such as a form and its save bar, ask one
after the other. Input that an earlier answer saved or discarded is not asked.
The navigation runs once all of them agreed; when one declines, all stay
protected.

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
A failed rollback reloads, unless a newer swap committed meanwhile and history
stands on its entry.
With relative rollback, a rapid second traversal can force a reload.
If the traversal delta is unknown or zero, nav cannot roll back and asks no
checks.

Document loads never ask: native links, `data-nav-document`, out-of-scope
URLs, missing shells, `navigateTo()`, `documentNavigate()`, and
`refreshCurrentPath()` outside a swap scope. A soft refresh does not ask
either: it keeps unsaved input. Island-owned `Link` navigation with `onNavigate`,
`navigate()`, raw history writes, and same-page popstates are not swaps.
bfcache `pageshow` swaps, further traversals during a pending cross-page
traversal, and fragment claims that continue one do not ask again.

Nav does not run or consult `beforeunload` handlers during a swap: there is
no API to ask them, and a synthetic event shows no dialog. `onBeforeLeave` is
the contract for swaps. Keep `beforeunload` for document loads, such as a
reload, a closed tab, a link outside the scope, or a swap that fails after the
checks allowed it and loads the document.

## Error handling in islands

Every island and client component instance is mounted inside its own error
boundary. No setup is needed. If a component throws while it mounts, while its
props are parsed, or later in a reactive update, only that instance is
replaced with a fallback. Other instances and other islands keep working, also
when they are updated by the same signal write. Missing or malformed props
data also ends in the fallback.

The default fallback is plain, unstyled markup:

```html
<div role="alert" data-ssr-error>
  This part of the page could not be displayed. <button type="button">Try again</button>
</div>
```

**Try again** remounts the component with fresh state from the same props.
Style the fallback through `[data-ssr-error]`.

Each caught error dispatches a bubbling, cancelable `ssr:island-error` event on
the `<solid-island>` or `<solid-client>` element. Its `detail` contains
`error`, the component `id`, and `reset()`. Unless a listener calls
`preventDefault()`, the error is then passed to `reportError()`, so it appears in
the console and in the window `error` event like an uncaught error. Call
`preventDefault()` only when you report the error yourself; the fallback is
still shown.

```ts
addEventListener("ssr:island-error", (event) => {
  if (!(event instanceof CustomEvent)) return;
  const { error, id } = event.detail;
  myReporter.capture(error, { island: id });
  event.preventDefault();
});
```

To replace the default fallback, for example to localize it, set
`errorFallback` to a module whose default export receives `{ error, reset }`:

```tsx
// src/IslandError.tsx
import type { IslandErrorProps } from "@k2b/ssr";

export default function IslandError(props: IslandErrorProps) {
  return (
    <p role="alert" class="island-error">
      Dieser Bereich konnte nicht angezeigt werden.
      <button type="button" onClick={props.reset}>Erneut versuchen</button>
    </p>
  );
}
```

```ts
createConfig({ errorFallback: "./src/IslandError.tsx" });
```

The option is optional and only changes presentation. If the custom fallback
throws, the default fallback is shown and its error is reported too.

Error boundaries inside your components are closer to the error and still take
precedence. Errors thrown directly in event handlers or in async code outside a
Solid computation stay ordinary uncaught browser errors. Errors in reactive
updates no longer propagate to the code that wrote the signal; that code now
sees the island fallback instead.

## Rendering API

`html()` and Hono `ssr()` handlers expect a synchronous render function:

```tsx
export default ssr(async (c) => {
  const data = await loadData();
  c.get("page").title = data.title;

  return () => <Page data={data} />;
});

app.get("/", () => html(() => <Page />));
```

Do async work in the handler before returning the render function. Do not make the render function itself `async`; Solid SSR expects synchronous JSX evaluation.

### v0.9.0 migration

This is a breaking change in v0.9.0. In v0.8.x and earlier, examples often returned already-created JSX:

```tsx
// v0.8.x and earlier
export default ssr(async () => <Page />);

app.get("/", () => html(<Page />));
```

In v0.9.0, wrap JSX creation in a render function:

```tsx
// v0.9.0+
export default ssr(async () => () => <Page />);

app.get("/", () => html(() => <Page />));
```

This ensures Solid primitives such as `createUniqueId()` run inside `renderToString()`, where the SSR context exists.

## `createConfig` options

```ts
createConfig({
  dev?: boolean;         // default: false
  verbose?: boolean;     // default: !dev
  rootDir?: string;      // default: process.cwd()
  componentRoots?: readonly string[]; // explicit island/client discovery directories
  basePath?: string;     // default: "", example: "/docs"
  external?: string[];   // passed to Bun.build for island bundle
  devSourcemap?: "none" | "linked" | "inline"; // default: "linked"
  errorFallback?: string; // optional island error fallback module, relative to rootDir
  variants?: { names; select; transform }; // optional production builds per variant, see below
  template?: ({ body, scripts, ...custom }) => string | Promise<string>;
})
```

### Notes

- `rootDir` is important in monorepos where server entrypoint and island files live in different packages.
- `componentRoots` replaces the discovery scan with explicit directories. Relative paths resolve against `rootDir`; absolute paths support installed framework packages. Omit it to scan `rootDir`, or pass `[]` to scan nothing. Missing directories fail the build. Symlinks and overlapping roots are deduplicated by canonical path; nested `node_modules` and `.git` directories are skipped. Select an installed package directory explicitly to scan its components.
- Solid core, web, and store imports use the app's dependency and the selected build mode consistently, including components imported from installed packages.
- `rootDir` still controls component IDs and the development asset directory. All selected components share one browser build. Ordinary component libraries with browser/SSR exports (such as `@k2b/ui`) are resolved through imports and do not need discovery roots. Do not scan their examples or test fixtures.

```ts
createConfig({
  rootDir: workspaceRoot,
  componentRoots: ["packages/my-app/src", frameworkSourceDir],
});
```

Use the same configuration in development and production. Files outside `rootDir` retain the existing canonical absolute-path ID fallback; moving an external package can change its IDs. SSR wrappers and browser assets must come from the same build.
- `errorFallback` replaces the presentation of the default island error boundary. Islands are protected without it; see [Error handling in islands](#error-handling-in-islands).
- `basePath` moves SSR assets and dev endpoints under that prefix, e.g. `/docs/_ssr`.
- Development builds emit linked source maps by default. Use `"inline"` only when a tool requires embedded maps, or `"none"` to disable them.
- In production, all modules share a content-hashed directory (`/_ssr/<contentHash>/<id>.js`), stable across restarts and identical builds from the same build path (lazy chunk names depend on it). Relative lazy imports inherit that directory, so each module has one URL. Files stay flat on disk; adapters serve only the current version. Deploy the whole `_ssr` directory, including `_ssr/manifest.json`, next to the server bundle.
- The production inline loader preloads rendered islands' shared static imports after the page's stylesheets; dynamic imports stay lazy. It creates modulepreload links at runtime so the HTML preload scanner does not compete with first paint.
- All adapters stream island assets from `Bun.file`. Production assets under the versioned path and content-hashed development chunks are immutable; stable development entries and source maps use validators for inexpensive freshness checks.
- Production adapters serve adjacent `.br` or `.gz` files when accepted by the request, preserving the original MIME type and varying caches by `Accept-Encoding`. Generate these siblings in the application build. Development streams gzip from the current file when negotiated and ignores compressed siblings that could be stale.

### Island variants

`variants` builds the production islands once per variant, for example once per language, so a page loads only the
code its variant needs:

```ts
createConfig<{ lang?: string }>({
  variants: {
    names: ["en", "de"], // lowercase path segments; the first is the default build
    select: (options) => (options.lang?.startsWith("de") ? "de" : "en"),
    transform: (source, path, variant) => source, // rewrite one browser module for one variant
  },
});
```

- `select` receives the same options as `template` for each `html()` call. A name that is not built, or no name, loads the default build.
- `transform` runs for every JavaScript and TypeScript module the islands reach, including packages, before the Solid transform. Return the source unchanged for modules it does not concern; the rewrite may be async. Server rendering never runs it, so the variant code must render what the full module renders for every page that selects the variant, or the island changes the page when it mounts.
- The default build keeps the plain layout (`_ssr/<id>.js`, `_ssr/manifest.json`); each further variant builds into `_ssr/<name>/`, and `manifest.json` lists it under `variants` with its own content version. Every variant has its own URL directory (`/_ssr/<version>/<id>.js`), so immutable caching never mixes variants, and `@k2b/ssr/nav` swaps fall back to a document load when the next page selects another variant.
- A short discovery build (Bun's own JSX parser, no Solid transform) lists the reachable modules first; rewritten modules then enter each build as in-memory files, so imports with `with { type: "file" }` or `"text"` keep their loader. Build time grows with one bundle per variant.
- Development ignores `variants`: it builds once, without `transform`, and keeps its reload speed.

## Microfrontend mount example

Use `basePath` when the SSR app is mounted under a sub-path:

```ts
// config.ts
export const { config, html } = createConfig({
  basePath: "/docs",
});

// docs-app.ts
const docsApp = new Hono()
  .route("/_ssr", routes(config))
  .get("/", () => html(() => <DocsHome />));

// host-app.ts
export default new Hono().route("/docs", docsApp);
```

With this setup, island chunks and dev endpoints are served from `/docs/_ssr/...`.

## Build for production

Set the environment before starting Bun so both the build configuration and bundled code use production mode. The browser islands of a production build (`dev: false`) take each package's production code whatever the environment says: the build defines `process.env.NODE_ENV` as `production`, so Bun never adds the `development` export condition.

```bash
NODE_ENV=production bun scripts/build.ts
```

```ts
// scripts/build.ts
import { plugin } from "./config";

await Bun.build({
  entrypoints: ["src/server.tsx"],
  outdir: "dist",
  target: "bun",
  plugins: [plugin()],
});
```

## Hono `createSSRHandler` behavior

`createSSRHandler(html)` returns an `ssr()` helper that:

- initializes `c.get("page")` as typed page options
- accepts middlewares/validators before final handler
- lets handlers return either a synchronous render function or `Response`

## Dev mode tools

With `dev: true`, a small `[ssr]` overlay is injected.

It can:

- auto-reload on server restart
- highlight island/client boundaries
- show source filenames for wrapped components

In browsers with Web Locks support, auto-reload elects one visible tab per
origin and SSR path to hold the SSE connection. Hidden tabs suspend reload work,
leadership transfers automatically, and cached pages resume safely after a
back-forward cache restore. Browsers without Web Locks retain visibility-scoped
per-tab connections as a compatibility fallback.

## Limitations

- islands must use default export
- props must be serializable via `seroval`; do not pass functions, callbacks, event handlers, Solid signals/stores, DOM nodes, or class instances as island/client props
- island/client modules must not import other island/client modules, directly, through plain modules, as named imports, or with a literal dynamic `import()`; an island must also not import itself back through plain modules. The build fails in dev and production. A computed `import()` path is not detected. Type-only imports are fine.
- move shared components into plain `.tsx` modules and import them from both files; keep each island/client entry as a thin re-export, such as `export { default } from "./Inner";`
- browser code should not load a package's re-export entry (a barrel such as `@k2b/ui`) with `import()` when other browser code imports it statically. A static import reads only the re-exports it names; an `import()` needs every export, so the barrel keeps all of them and code splitting puts unused modules into the static closure of every island that imports the barrel. Import a small module on demand that re-exports only the needed names, such as `export { toast } from "@k2b/ui";`. The build warns in dev and production, names the files, and still succeeds. An entry that re-exports a single module, such as `@k2b/ui/hover-card`, may load on demand.

## Development

`@k2b/ssr` is developed in [`packages/ssr`](https://github.com/k2b-dev/cloud/tree/main/packages/ssr)
of the k2b monorepo, which also releases it to npm. Report issues there.
Releases up to v0.15.0, their history, and the example app live in the
former [k2b-dev/ssr](https://github.com/k2b-dev/ssr) repository.

From the repository root:

```bash
bun install --frozen-lockfile
bun run test --filter packages/ssr
bun run --cwd packages/ssr typecheck
```

An agent skill for building with `@k2b/ssr` lives in `skills/ssr`:

```bash
bunx skills add k2b-dev/cloud --skill ssr
```
