# Optional `@k2b/ssr/nav`

Use `@k2b/ssr/nav` only when an island/client component needs progressive same-origin navigation without a document reload.

```tsx
import { onCleanup, onMount } from "solid-js";
import { Link, listenPopState, type LinkNavigateEvent } from "@k2b/ssr/nav";

onMount(() => {
  onCleanup(
    listenPopState(({ url }) => {
      setTab(url.searchParams.get("tab") ?? "alpha");
    }),
  );
});

const openTab = (nav: LinkNavigateEvent) => {
  const tab = nav.url.searchParams.get("tab") ?? "alpha";
  setTab(tab);
  nav.push(`/demo?tab=${tab}`, { scroll: "preserve", state: { tab } });
};

<Link href="/demo?tab=beta" scroll="preserve" onNavigate={openTab}>
  Open beta
</Link>;
```

Rules:

- `Link` is a real SSR-safe `<a href>` and works without JavaScript as a normal link
- links and GET forms inherit `<base target>`. An explicit empty target or `_self` overrides it. Reserved names are case-insensitive
- for delegated clicks on existing HTML, use `linkClick(event)` from `@k2b/ssr/nav`. Only take the click if you get an anchor and handle its origin and route. Leave guards may pass `{ includeDocument: true }` to observe document links too
- for a delegated submit, `getFormUrl(event, accepts?)` checks the same-origin GET action before reading fields. The optional predicate limits actions to your routes. Leave the event alone on `undefined`
- nav has no route matching and no client loaders; it can swap server-rendered pages when the host opts in (below)
- without `onNavigate`, `Link` keeps native document navigation, or a page swap when one is installed; `replace` and `scroll` only apply to enhanced clicks
- with `onNavigate`, update island state or load data first, then call `nav.push()`, `nav.replaceWith()`, or `nav.fallback()`
- when using `nav.push()`, subscribe with `listenPopState()` and restore island state from the URL on Back/Forward
- when closing a menu first requires a history traversal, use `beforeNavigate={closeMenu}` and await the return there. Progress starts on click. Return `false` to cancel and clear it. A newer action takes precedence while the menu closes. The link runs only at the address of the click: a menu that changed the address (a filter) must keep it when it closes
- rejected async `onNavigate` callbacks fall back to full document navigation
- same-document hash links retain native scrolling unless `onNavigate` takes ownership
- relative links follow `document.baseURI`; cross-origin `navigate()` calls use full document navigation
- replace navigation preserves existing `history.state` unless an explicit `state` option is provided
- use `data-scroll-preserve="stable-key"` for scroll containers that should keep position
- do not pass `onNavigate` from a server page into an island prop; define navigation callbacks inside the island/client component


## Bind a query to history

Call `createNavigation({ source, setSource, href, ready, error })` inside the island.
Keep the query's existing source signal, data and error. The `ready` accessor checks
that fresh data for the requested source is visible. Use `navigation.navigate(next)`
for a selection and `navigation.navigate(next, { replace: true })` for filters.
Call `navigation.follow(url => parse(url))` once, returning `undefined` outside
the island's URLs. To distinguish entries with the same URL, supply
`state: source => …` and read it with `navigation.follow((url, state) => …)`.
Show `navigation.failed()?.error` beside the failed `target` with its `retry`
action. Use `navigation.cancel()` to return to the visible result or dismiss a failure. If another control
interrupts an unfinished Back or Forward, the visible result keeps its address.
For already applied query or fragment state on this page use `replaceUrl(href)`.
Use `savePageState({ loadedRows: 60 })` for progress local to the current
history entry. It merges fields into plain state and preserves the URL.
During a swap both helpers skip writes from the old column once Back or
Forward has moved to another page.

Pass `nav.signal` to reads in `Link` and check for abort before applying them.
For an imperative change outside a link use `beginNavigation()` and always
`finish()` the intent in a finally block. A traversal has its own
`event.beginNavigation()` that keeps the scroll replay. Islands coordinating
independent panes can contribute their explicit pending state with
`trackNavigation(pending)`. Hosts observe `data-nav-pending` on the document
element for island navigation and on the shell for swaps. Keep background
refreshes quiet. A container with `data-nav-transition="none"` starts enhanced
links without capturing a view transition. On the navigation shell this
setting also covers links in portals and `navigate()`. An explicit
`viewTransition` takes precedence.

## Swap server-rendered pages

A host can let same-app links replace only the content column with the next server page. Declare it in server HTML and install it once from an island outside the column:

```html
<div data-nav-shell="app:user:locale:layout:build" data-nav-scope="/demo" data-nav-attributes="data-mode">
  <nav><a href="/demo/a">A</a></nav>
  <main data-nav-root><h1>A</h1></main>
</div>
```

```tsx
import { onCleanup, onMount } from "solid-js";
import { installPageSwap } from "@k2b/ssr/nav";

onMount(() => onCleanup(installPageSwap()));
```

- in a swap host, the loader imports modules used only outside the column first; a module with any instance in the column loads with the column (importing it mounts every instance), so an installer outside the column precedes column islands that write history; use the installer island only outside the column; `listenPopState()` remains safe in either order
- `data-nav-shell` is an opaque signature; a fetched page with a different one loads as a document, so put app, user, locale, layout kind, and build into it
- `data-nav-scope` is a path prefix (`/demo` takes `/demo/x`, not `/demobox`); `data-nav-root` is the replaced column; `data-nav-attributes` lists shell attributes the fetched page sets or removes
- `data-nav-exclude` on the shell lists space-separated path prefixes inside the scope that use a separate document. Presses and clicks on these paths stay native.
- Put `data-nav-replace` on a GET search form and its clear link to update the current history entry. Use hidden inputs for retained filters. Named submit buttons, submit overrides, file transfers and destinations outside the shell keep native behavior.
- `data-nav-document` keeps document navigation. Use it or `download` on in-scope links to non-HTML resources to avoid a second request. Prevented clicks, modifier keys, other targets, `rel="external"`, other origins and same-page hash links stay native too
- the swap loads the new page's island modules before it disposes the old islands; then it pushes history, replaces the column, sets title and attributes, mounts, focuses the first rendered heading (headings hidden by CSS are skipped; when the person moved the focus during the load to a connected element outside the column, other than `body`, it stays there), and announces the title; island cleanups should not navigate
- a `swapPage()` called from a focused single-line text field of the column (Enter in a search) keeps that field when it still has focus at the commit: the only field of the new page with the same `type`, `name`, `aria-label` and `aria-labelledby` text (the trimmed, joined text of the elements it names) takes its text, selection and the focus instead of the heading; its place never decides, and unnamed fields, fields whose `aria-labelledby` names a missing element, passwords, `autocomplete="off"` (the field's own or its form's), or a field that is not unique by that identity on either page carry nothing; links, Back and Forward, and refreshes never carry a field; the commit waits for an input method's `compositionend`; the island hears an `input` event only for words typed since the swap started
- the newest navigation wins (another swap, Back/Forward, a native link, a native form submission, an enhanced `Link` click, `navigate()`, `documentNavigate()`), and a swap that starts later turns a pending `Link` handler's `push`, `replaceWith`, and `fallback` into no-ops; any failure (request error, timeout, status, not HTML, redirect out of scope, signature, module prefix, `<base>`, stylesheet set, `<html lang>`/`dir`, module error) loads the requested URL as a document, after `window` receives `ssr:nav-fallback` with `detail: { reason, url, status? }` (stable `reason` codes: `network`, `timeout`, `status`, `content-type`, `redirect`, `shell`, `assets`, `head`, `module`, `commit`, `history`, `history-limit`, `session`, `error`; strip `url` before reporting)
- `installPageSwap({ timeout })` bounds fetch and module loading in milliseconds; past it the document loads instead of the old page staying pending; no limit without it
- `installPageSwap({ generationCookie })` makes every swap (first try, retry, Back/Forward, soft refresh) commit only while the page's `Nav-Generation` header equals that cookie (both missing counts as equal); otherwise it loads the document once (reason `session`). The server gives the cookie a new value with every session change
- `installPageSwap({ generationCookie, prefetch: true })` starts a swappable link's request on press (mouse, pen, touch), not at the click: only the activation of the pressed link uses the answer, within 2 s, with every check. Hover and focus fetch nothing; presses with Ctrl/Cmd/Shift/Alt or another button start nothing. The server sends the session generation each page was rendered under as `Nav-Generation` and gives the cookie `generationCookie` a new value with every session change; an early answer commits only while both are equal (no header or no cookie: never). A non-GET `fetch()`/`XMLHttpRequest` (start and end), a form submission or a bfcache return in this tab also drops it, even after the click took it; the swap then fetches again. Never for the shown page, inside `data-nav-prefetch="off"`, for `Link` with `onNavigate`, or on data saver and 2G. Early requests send `Purpose: prefetch`. A right revoked within the ~100 ms press is the same race as any navigation in flight
- the head stays: title and `<meta name="description">` follow the fetched page; nav compares only `<base>`, the stylesheet links and `<html lang>`/`dir`, so put every other head difference (inline styles, viewport, canonical links, scripts) into the shell signature
- `swapPage(href, { replace })` swaps from code and replaces the current entry by default when the URL is identical
- `refreshCurrentPath()` in a swap scope is a soft refresh after a change: the column updates in place (no history entry, no ask), keeps scroll, focus, open dialogs and islands with unchanged props. Put `data-key` on each element that shows one record: keyed siblings match by key and move with their nodes, the rest by place; duplicate sibling keys match by place only. An island holding work (typed text, dirty `protectUnsavedInput()` editor, IME composition) never renders again: in a keyed record it keeps its older data, elsewhere the refresh is deferred. Work outside a keyed record that would move, whose surrounding server text changed, or that sits among duplicate keys, and work in a leaving node, defer the whole refresh: nothing changes, `window` gets `ssr:nav-refresh-deferred` (`detail: { root }`), and nav refreshes again by itself once the work ends (checked each second and on `focusout`, `change`, `compositionend`); it never starts during a pending swap and any navigation or history write ends it. Inside an island with `protectUnsavedInput()` its `dirty()` decides what is unsaved (a saved draft that stays in its field is no work); elsewhere a field counts while its text differs from the server markup. Resolves with `"refreshed" | "deferred" | "loaded"` (type `RefreshOutcome`); a failure loads the document. Outside a swap it loads the document
- `window` receives `ssr:nav-swapped` once per committed push, replace, Back or Forward, with `detail: { root }` for the inserted column, after mount, scroll, focus and announcement; failures and document loads emit nothing, and listener errors never trigger a document load
- inline scripts in the fetched page do not run; keep page data in island props
- Back and Forward swap another server page's column fresh from the server; a failure or a different final URL reloads the arriving URL. Same-page traversals reach `listenPopState()` without a fetch; cross-page traversals stay hidden from island listeners
- install before raw `popstate` listeners, or replace them with `listenPopState()`, which is safe in any order; code that keeps its own history bookkeeping, and shell code outside the swapped column (a panel, a rail), listens to `ssr:nav-popstate` on `window` for allowed cross-page swaps (`detail` is the hidden `PopStateEvent`)
- keep history state a plain object or `null`; nav keeps caller fields and reserves `"@k2b/ssr/nav"` for `{ page, position, scroll? }`. Non-plain state stays unchanged and unmarked, so returning to it fetches the page or reloads
- nav restores window and keyed region scroll from the arriving entry once, right after its islands mount; same-page region scroll remains the island's job unless its handler calls `deferScrollRestore()` before an asynchronous replacement, then calls the returned completion immediately after the DOM commit. Nav supplies the saved entry snapshot and ignores stale completions after newer navigation, uninstall, or user input. The application still guards stale data commits. No second history map is needed, and without an installed swap the completion does nothing. Cross-page islands that load content after mounting still manage that rendering themselves. `history.scrollRestoration` is `"manual"` while installed; uninstall restores the previous value for the current entry only, entries created meanwhile stay manual; the history wrappers remain but become inert
- reloads keep page identity, bfcache returns check the arriving entry, and dialog-only traversals remain with the dialog history owner
- add `data-scroll-page` to a keyed `data-scroll-preserve` region to restore it on Back/Forward and reload recovery without carrying the departing page's position into push or replace swaps; those start at the top or hash target

## Protect unsaved input

For a draft or form, `protectUnsavedInput()` covers both ways out: your dialog before a swap, the browser's `beforeunload` dialog before a document load. After a confirmation it does not ask again, also when the swap falls back to a document load:

```tsx
import { protectUnsavedInput } from "@k2b/ssr/nav";

protectUnsavedInput({ dirty: () => dirty(), confirm: () => askToDiscardChanges() });
```

Back and Forward between entries of one page reach `listenPopState()` unasked. When one of them would replace the input, such as another note in the same editor, add `leaves`:

```tsx
protectUnsavedInput({
  dirty: () => draft() !== saved(),
  // Only an address of this page that would replace the draft.
  leaves: (url) => url.searchParams.get("note") !== openNote(),
  confirm: () => askToDiscardChanges(),
});
```

- nav asks before any `listenPopState()` handler runs; declining returns to the entry the person was on and keeps the entries before and after it, confirming repeats the same move
- never undo a declined Back or Forward yourself: a push cuts off Forward, a replace overwrites the entry it leads to
- `leaves` needs an installed page swap; ask before the island's own links and actions yourself
- several unsaved inputs on one page (a form and its save bar) ask one after the other, only those still dirty; the navigation runs once when all agreed, and one that declines keeps all of them protected

For your own decision logic, use `onBeforeLeave()` directly:

```tsx
import { onBeforeLeave, swapPage } from "@k2b/ssr/nav";

// In an island, while it renders or in onMount; the check ends with the island.
onBeforeLeave((event) => {
  if (!dirty()) return;
  event.preventDefault();
  // Async dialog: veto first, wait for history, then ask and retry.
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

- nav asks before an in-scope link click, `swapPage()`, and a Back/Forward that swaps to another server page; only islands inside the current `data-nav-root` are asked, shell islands are not; a check without an island owner applies until its returned disposer runs
- checks run synchronously in registration order; the first `preventDefault()` wins and later checks are not asked (only further `protectUnsavedInput()` inputs are, for their shared question); a throwing check allows and is reported through `reportError()`; promises and return values are ignored (`window.confirm()` works)
- a vetoed click or `swapPage()` changes nothing: no fetch, no history entry, an older pending swap keeps running
- a vetoed Back/Forward aborts a pending swap and rolls history back to the shown entry with `navigation.traverseTo()` (or `history.go()` using marker positions when the departure key is unavailable); listeners registered after nav and `ssr:nav-popstate` see neither popstate (listeners registered before nav, such as `@k2b/ui` dialog-core, still do), and traversals during a pending rollback are absorbed; a failed rollback reloads unless a newer swap committed meanwhile; an unknown or zero delta cannot be vetoed
- document loads, island-owned navigation (`Link` with `onNavigate`, `navigate()`, same-page popstates), bfcache returns, and further traversals or fragment entries during a pending cross-page traversal are not asked
- nav does not consult `beforeunload` during a swap; `protectUnsavedInput()` registers both, otherwise keep `beforeunload` for document loads (reload, closed tab, out-of-scope link, a swap that fails and loads the document)
