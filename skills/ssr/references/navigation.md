# Navigation with `@k2b/ssr/nav`

Start with real anchors and GET forms. Render the same view at the URL on the server.
Choose one owner for each change.

- Use `Link` or `navigate` when an island has applied the change.
- Use `createNavigation` when an existing query drives the change.
- Use `swapPage` for another server page and `refreshCurrentPath` for fresh server HTML.
- Use `documentNavigate` when the whole document must load.

## Links and native targets

```tsx
import { createSignal, onCleanup, onMount } from "solid-js";
import { Link, listenPopState } from "@k2b/ssr/nav";

export default function Tabs(props: { initial: string }) {
  const [tab, setTab] = createSignal(props.initial);
  const read = (url: URL) => url.searchParams.get("tab") ?? "overview";
  onMount(() => onCleanup(listenPopState(({ url }) => setTab(read(url)))));
  return <>
    <Link href="/demo?tab=details" scroll="preserve" onNavigate={nav => {
      setTab(read(nav.url));
      nav.push();
    }}>Details</Link>
    <p>{tab()}</p>
  </>;
}
```

`Link(props: LinkProps): JSX.Element` renders an anchor. It accepts anchor attributes,
requires `href: string` and runs `onClick?: JSX.EventHandlerUnion<HTMLAnchorElement, MouseEvent>` first.
Without `onNavigate` the browser or installed swap handles the link.
With it, a plain same-origin click can also take over a fragment jump.

- `beforeNavigate?: () => boolean | void | Promise<boolean | void>` can await a menu's own Back.
  Progress starts on click. False, rejection, interruption or a changed address stops the handoff.
- `onNavigate?: (event: LinkNavigateEvent) => void | Promise<void>` receives
  `event: MouseEvent`, `href: string`, resolved `url: URL`, `signal: AbortSignal`,
  `replace: boolean`, `scroll: NavigationScrollMode`, `scrollSnapshot: ScrollSnapshot`
  and the two scroll helpers below. Forward the signal and check it before applying data.
- `replace?: boolean` defaults to false. It controls document fallback and informs the handler.
  Choose `push(href?: string, options?: EnhancedNavigateOptions): void` or
  `replaceWith(href?: string, options?: Omit<EnhancedNavigateOptions, "replace">): void`
  explicitly. They force their own history mode and skip a nested transition.
  Both inherit the link's `scroll?: NavigationScrollMode` (default `"top"`) and snapshot.
  `fallback(href?: string): void` loads a document. All three default to the resolved URL.
  A superseded handler cannot use them. A thrown error or rejection falls back to a
  document load, replacing the current URL if history already changed.
- `viewTransition?: boolean` overrides the nearest `data-nav-transition` setting.
  Without one, the shell setting also covers portals and `navigate`. The value `"none"`
  disables capture. Otherwise, transitions are on where supported, subject to reduced motion.

Create reactive computations in the component. A conditional JSX prop can
create a memo when a click handler reads it outside its owner. Pass a stable
handler and read the current value inside it.

For delegated handlers, prevent the event only after accepting the destination.

- `linkClick(event: MouseEvent, options?: { includeDocument?: boolean }): HTMLAnchorElement | undefined`
  finds an anchor with `href` on the composed path. Check origin and route yourself.
  Prevented, modified, non-primary-button and download clicks are ignored.
  `data-nav-document` and `rel="external"` stay native. Only observers should opt into
  those links with `includeDocument: true` (default false).
- Links and forms inherit `<base target>`. An explicit empty target or `_self` overrides it.
  Reserved names ignore case. `_top` and `_parent` stay native even with `includeDocument`
  and can supersede an active swap. Other named targets and `_blank` stay separate.
- `getFormUrl(event: SubmitEvent, accepts?: (action: URL) => boolean): URL | undefined`
  requires a cancelable, unprevented, same-origin GET with URL encoding and a self target.
  It rejects document-only forms and submitters with `name`, `formaction`, `formmethod`,
  `formenctype`, `formtarget`, `data-nav-document` or image type.
  It checks the optional action predicate before reading fields. Files keep submission native.
  Successful string fields replace the action query. Repeated names survive.
  Keep filters in hidden inputs. Native submissions honor submitter overrides.

## Query and pending state

Call `createNavigation<T>(options: QueryNavigationOptions<T>)` once in the island.
It observes the existing query. It has no loader or data cache.

```ts
import { createNavigation } from "@k2b/ssr/nav";
import { createSignal, type Accessor } from "solid-js";

function bindSearch(
  initial: string,
  useResults: (source: Accessor<string>) => {
    data: Accessor<{ source: string } | undefined>;
    error: Accessor<Error | null>;
    stale: Accessor<boolean>;
  },
) {
  const [source, setSource] = createSignal(initial);
  const results = useResults(source);
  const navigation = createNavigation({
    source,
    setSource,
    href: q => "/demo?" + new URLSearchParams({ q }),
    ready: () => !results.stale() && results.data()?.source === source(),
    error: results.error,
  });
  navigation.follow(url => url.pathname === "/demo" ? url.searchParams.get("q") ?? "" : undefined);
  return { results, navigation, search: (q: string) => navigation.navigate(q, { replace: true }) };
}
```

Supply `source: Accessor<T>`, `setSource: (source: T) => void`,
`href: (source: T) => string`, `ready: Accessor<boolean>`,
`error: Accessor<Error | null | undefined>` and optionally `state: (source: T) => unknown`.
Make `ready` true only when the visible result belongs to the requested source.
Derive empty messages from the displayed result. Preserve unrelated URL fields
when other panes share the address. Start retries with a fresh signal.
Include plain history data with `state` to distinguish entries at the same address.

- `navigate(target: T, options?: { replace?: boolean }): void` changes the source first.
  On success it preserves scroll and pushes, replacing for the same URL or explicit
  `replace: true` (search and filters). Another origin loads a document.
- `follow(read: (url: URL, state: unknown) => T | undefined): void` subscribes on mount.
  Return `undefined` for unrelated entries. Back and Forward already changed the address.
  Success leaves history unchanged. With a page swap installed, it completes deferred
  scroll restoration. Without one, the completion does nothing.
- `failed: Accessor<{ target: T; error: Error; retry: () => void } | undefined>`
  exposes the failed destination after rollback. Show its error and retry.
  `cancel(): void` abandons a pending request or dismisses the failure.
  An interrupted traversal restores the visible result's address unless another traversal took over.
- `beginNavigation(): NavigationIntent` starts an imperative change and cancels older work.
  Forward its readonly `signal: AbortSignal`. Call `finish(): void` in `finally`,
  or `cancel(): void` to abort. A newer intent, traversal or page hide can abort it.
- `trackNavigation(pending: Accessor<boolean>): void` adds independent panes' explicit
  pending state for the lifetime of a Solid effect. It does not own history or cancel work.
  The document element has `data-nav-pending` while any contributor is active.
  Exclude background reads. A pending swap marks the shell and sets `data-nav-loading`
  on the activated anchor. Keep the current selection until commit.

## History and scroll

- `navigate(href: string, options?: EnhancedNavigateOptions): void` updates history
  after the UI changes. Relative URLs use `document.baseURI`. Other origins load a document.
  Options are `replace?: boolean` (false), `state?: unknown` (null on push, existing
  state on replace), `scroll?: NavigationScrollMode`, `scrollSnapshot?: ScrollSnapshot`
  (captured automatically) and `viewTransition?: boolean` as above.
- `NavigationScrollMode` is `"top"` (default, restore regions and scroll the window to zero),
  `"preserve"` (restore both) or `"manual"` (skip arrival scrolling).
  `captureScroll(selector?: string): ScrollSnapshot` defaults to `[data-scroll-preserve]`.
  Use unique nonempty keys. The snapshot has `window: { x: number; y: number }`
  and `regions: Array<{ key: string; x: number; y: number }>`.
  `restoreScroll(snapshot: ScrollSnapshot, options?: { window?: boolean }): void`
  restores both unless `window: false` skips the window.
- `listenPopState(handler: (navigation: PopStateNavigationEvent) => void): () => void`
  returns the unsubscribe function. Read `event: PopStateEvent`, `url: URL` and `state: unknown`.
  For async work use the event's `beginNavigation(): NavigationIntent` to keep scroll replay.
  Call `deferScrollRestore(): () => void` during the handler and its completion after the DOM update.
  Without a swap installation this completion does nothing. Guard stale data yourself.
- `replaceUrl(href: string | URL): void` mirrors applied query or fragment changes.
  It resolves against the current URL, retains state and throws `TypeError` for credentials,
  a different origin or a different path. `currentPathWithQuery(): string` excludes the hash.
- `documentNavigate(href: string, options?: { replace?: boolean }): void` assigns by default.
  `navigateTo(href: string): void` always assigns. Both cancel pending navigation.
- `startViewTransition(callback: () => void | Promise<void>): void` runs the update directly
  without support or under reduced motion. After 200 ms waiting for capture it requests a skip.

## Server page swaps

Render one shell and one root inside it. Install once in a dedicated island outside the root.
Keep that island module out of the column so it loads before the column islands.

```html
<div data-nav-shell="demo:account:locale:layout:build" data-nav-scope="/demo" data-nav-attributes="data-mode">
  <nav><a href="/demo/items">Items</a></nav>
  <main data-nav-root><h1>Overview</h1></main>
</div>
```

```tsx
import { onCleanup, onMount } from "solid-js";
import { installPageSwap } from "@k2b/ssr/nav";

export default function Navigation() {
  onMount(() => onCleanup(installPageSwap()));
  return null;
}
```

`installPageSwap(options?: PageSwapOptions): () => void` shares the first installation and disposer.
Use a slash-prefixed scope. It matches whole path segments on this origin.
`data-nav-exclude` lists space-separated path prefixes to leave native.
Use `data-nav-document` for non-HTML links. Same-page hash jumps stay native.
`data-nav-replace` replaces history on links and opts eligible GET forms into replacement.

- `timeout?: number` bounds page and module loading and the wait for composition
  in milliseconds. Default unlimited.
- `generationCookie?: string` enables session checks. Rotate the readable cookie on session
  changes and send the rendering generation in `NAV_GENERATION_HEADER` (`"Nav-Generation"`).
  Mismatch forces a document load. Two missing values match for ordinary swaps.
- `prefetch?: boolean` defaults to false and requires `generationCookie`. A primary press
  sends `Purpose: prefetch`. Only that anchor's click within 2 seconds can reuse the response.
  It needs a present matching generation. Writes via fetch or XHR (methods other than GET,
  HEAD and OPTIONS), submits, persisted pageshow and soft refresh invalidate it.
  The shown page, enhanced links, `data-nav-prefetch="off"`, data saver and 2G are excluded.

`swapPage(href: string, options?: SwapPageOptions): Promise<void>` loads a document
without an eligible installed shell. In scope, `replace?: boolean` defaults to true
only for the identical URL. `scroll?: "top" | "preserve"` defaults to top or the fragment.
By default keyed regions carry over except those marked `data-scroll-page` in the new root.
Preserve keeps the window and regions. Await completion in actions. A veto or newer
navigation can also end the call without showing the requested page.

Only a 200 `text/html` response in scope qualifies. A traversal also needs the
requested final URL apart from the fragment. The swap loads missing island
modules before disposing the old column. It updates
history, root, title, description and shell attributes listed in `data-nav-attributes`.
Keep page data in props. Fetched inline scripts do not run. Include every other
persistent layout or head difference in the shell signature, including UI generation.
The swap checks the signature, scope, assets, base, stylesheet links, language and direction.

The new column mounts before scroll restoration, focus and title announcement.
Focus targets the first rendered heading or the root.
Focus moved outside the column during loading can stay there. A programmatic swap
can carry a still-focused named text, search, email, URL or telephone input.
Use a unique match on both pages by type, name, `aria-label` and resolved
`aria-labelledby` text. Missing label targets and effective `autocomplete="off"`
exclude the field. Composition finishes first. Only changes since the start trigger
`input`. Links, history traversals and soft refreshes use separate focus rules.

Use plain object history state or null. Reserve `"@k2b/ssr/nav"` for the framework.
Unmarked entries may fetch or reload. Back and Forward fetch other pages again.
Same-page entries reach `listenPopState`. Prefer it to raw listeners in any installation order.
Installation sets `history.scrollRestoration` to `"manual"`. Uninstallation restores the
previous value for the current entry only. Entries created while installed retain manual
restoration.
Restore async same-page content
with the deferred completion above. Never overwrite restored scroll with a
measurement from an earlier frame.

## Refresh and window events

`refreshCurrentPath(): Promise<RefreshOutcome>` reloads the current entry outside a
swap scope, keeping query and fragment. In scope it updates the same page in place.
It preserves unchanged islands, scroll and focus. A remounted island can lose its dialog.
Use unique sibling `data-key` values for records. Other siblings match by position.
A guarded island's `dirty()` decides whether it holds work. Elsewhere typed text
and active composition can block replacement.

- `"refreshed"` means the update completed in place.
- `"deferred"` means some keyed islands kept older data or the whole update would
  lose or misplace work. The framework checks again each second and on `focusout`,
  `change` and `compositionend`. New navigation can cancel the retry.
- `"loaded"` also covers a redirect, supersession or an active island indication
  that prevented refresh. It does not guarantee a completed document load.

| Window event | `detail` |
|---|---|
| `ssr:nav-swapped` | `{ root }` after a committed swap or in-place update |
| `ssr:nav-refresh-deferred` | `{ root }` on deferral. A partial update emits both events in this order. |
| `ssr:nav-popstate` | The hidden `PopStateEvent` for shell listeners on a cross-page traversal |
| `ssr:nav-fallback` | `SwapFallbackDetail` with `reason: SwapFallbackReason`, `url: string` and optional `status: number`. Strip the URL before reporting. |

Fallback reasons are `network`, `timeout`, `status`, `content-type`, `redirect`,
`shell`, `assets`, `head`, `module`, `commit`, `history`, `history-limit`, `session` and `error`.

## Unsaved input

Call `protectUnsavedInput(options: UnsavedInputOptions): () => void` during render
or on mount. It ends on owner cleanup or manual disposal.

```ts
import { protectUnsavedInput } from "@k2b/ssr/nav";

function guardDraft(dirty: () => boolean, current: () => string | null) {
  return protectUnsavedInput({
    dirty,
    leaves: url => url.searchParams.get("note") !== current(),
    confirm: () => window.confirm("Discard changes?"),
  });
}
```

- `dirty: () => boolean` also guards document loads through native `beforeunload`.
  Track work that would be lost, including failed saves and transfers.
  Swaps use `confirm: (url: URL) => boolean | undefined | Promise<boolean | undefined>`.
  Only true allows leaving. A rejected confirmation is reported and keeps the input.
- With swaps installed, `leaves?: (url: URL) => boolean` opts same-page Back and
  Forward into the question before island handlers run. Default off. Guard the
  island's own links and actions separately. A soft refresh preserves work without asking.
- Let the framework undo a blocked traversal. Never push or replace inside a
  traversal handler to undo Back. A decline keeps both sides of history.
  Confirmation repeats Back, or Forward if the target is still verifiable.
  Other destinations replay through `swapPage(href)`.
- Dirty inputs share one pending question and answer in sequence. The newest blocked
  destination wins. All must agree. Consent applies once, including a document fallback.
  Another veto or superseding navigation restores protection.

For a synchronous custom veto use `onBeforeLeave(check: (event: BeforeLeaveEvent) => void): () => void`.
Register it during render or on mount. Without a Solid owner, dispose it yourself.
It covers leaving the column via a swap or a reversible cross-page traversal.
Shell islands stay outside this check. Return values and promises have no effect.
Call `preventDefault(): void` immediately. The first veto stops ordinary checks.
Thrown checks are reported and skipped. A vetoed click leaves older work running.

Read readonly `url: URL` and `delta?: number` (negative for Back).
Only after vetoing, await readonly `restored: Promise<void>` before opening a
history-backed dialog. It resolves after rollback or immediately for a vetoed
click or programmatic swap. Without a veto it stays pending. Writing history
during a traversal check can force a reload. Unknown or zero deltas and further
traversals during a pending cross-page traversal bypass the check.
