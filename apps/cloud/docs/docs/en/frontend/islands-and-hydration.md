---
title: Islands
navTitle: Islands
section: Frontend
order: 840
description: Add browser interactivity to server-rendered pages without turning the whole page into a client application.
tags: [islands, hydration, solidjs]
updated: 2026-12-24
---

# Islands

Use an island for the smallest part of a server-rendered page that needs
browser state.

## Choose a file type

| File | Behavior |
| --- | --- |
| `*.tsx` | Server-only component |
| `*.island.tsx` | Server-rendered, then rendered again in the browser |
| `*.client.tsx` | Browser-only wrapper with no server body |

An island or client component uses a default export. Import it by its full file
path so the SSR plugin can discover the suffix.

Do not re-export islands through a barrel.

## Know how an island mounts

The server renders each island's HTML into the page, so the first paint is
complete. When the island's code has loaded, the browser removes that HTML and
renders the component again from its serialized props. The browser does not
hydrate the server HTML; it replaces it. A later release of the island runtime
may hydrate islands instead.

On a person's first visit the page appears before its complete stylesheets are
there. Islands start only after them, so an island can rely on every rule of
your stylesheet. See
[Know what a first visit loads](/en/docs/operations/build-and-deploy#know-what-a-first-visit-loads).

This has two consequences:

- State that exists only in the server HTML inside an island is replaced when
  the island mounts. The runtime carries over three things:
  - Focus moves to the element at the same place in the new markup.
  - Typed text moves to the same field, as described below.
  - Scroll positions stay: the page, the scroll areas around the island, and
    the areas inside it with `data-scroll-preserve`, such as a `Pane` with
    `scrollKey`. Areas around the focus and around the element that the address
    names (`#part`) stay, too. The first line that the person sees outside an
    island keeps its place, also when an island above it changes its height. If
    a component scrolls one of these areas in `onMount`, that position wins.

  Everything else is lost, for example the value of a checkbox, or the scroll
  position of any other area inside the island.
  `AppWorkspace.SidebarBody` restores its own scroll offset again on mount.
  Keep islands small so that they mount soon after the page appears, and
  derive the island's initial state from its props or the URL.
- The server and the browser must render the same markup from the same props.
  When they differ, the page moves as the island mounts. Do not read
  browser-only values such as the window width, `localStorage`, or the
  browser's clock during the first render. Pass the server's value as a prop,
  for example the server's render time, or read the value in `onMount` and
  reserve its space in the server markup.

Each island renders inside a `<solid-island>` element, and each client
component inside a `<solid-client>` element, with `display: contents`. Boxes
ignore the wrapper, but CSS selectors do not: `.list > .row`, `:last-child`,
and `+` see the wrapper as the child or the sibling. `@k2b/ui/v2.css` ships
each such rule also through one wrapper, so a v2 primitive in an island keeps
the layout of its place, and `describeV2` outlines it as if there were no
island. An island that renders nothing changes no layout either:
`:first-child`, `:last-child` and `:only-child` skip any number of empty
wrappers, and a `+` between two primitives steps over up to three in a row.
Your own CSS must allow for the wrapper in the same way, or select by
descendant.

A v2 `Workspace` renders on the server as plain markup: its frame, columns,
heads and bars load no script. On a `Layout ui="v2"` page, Cloud adds one
frame entry that attaches every Workspace outside an island: the sidebar's
drawer and its rail, the grips of its seams, the lines between the headings
of its tables,
the folds of the `Nav`, `Dialog.confirm` and `useToast`. The drawer, the alert
dialog and the toaster load on their first use; a grip loads its behavior when
the pointer or the focus reaches it, and a press or a key before that takes
effect once it has loaded. Only a Workspace wakes a server-rendered `Table`'s
lines between headings: render a `Table` inside one. A Workspace with
`collapsible={navRail}` (off by default) narrows its sidebar to a rail of symbols by its
seam: dragged below half the sidebar's minimum it snaps to the rail, dragged out
again it opens, and Enter on the seam does both. Cloud keeps the rail in the
app's workspace cookie, so the next page renders it from the server. When the
rail's module fails to load, the state is still kept, and the page says so
with "Retry". Make
only the parts with browser behavior islands, such as a table whose rows open
on a press or a sidebar entry with `onClick`; a Workspace inside an island
still attaches itself, but its frame then loads with the island.

When one entry loads several instances of the same island, it installs
their markup together before running their `onMount` effects. Each instance
keeps its own state and error handling. Measure the rendered content in
`onMount` or use `ResizeObserver` when the size can change. The runtime
restores early edits and focus after those effects have run.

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

## Cross the prop boundary

```tsx
// ItemActions.island.tsx
export default function ItemActions(props: {
  itemId: string;
  initialArchived: boolean;
}) {
  // Browser behavior lives here.
}
```

Props travel as Seroval JSON data, and the browser never evaluates them. Island
props do not need `'unsafe-eval'`. Pass strings, arrays, plain objects, dates,
maps, and sets.

Do not pass functions, event handlers, Solid signals, DOM nodes, or arbitrary
class instances.

Pass the current route as a path, never as the absolute request URL. Behind
the gateway `c.req.raw.url` carries the internal upstream origin, such as
`http://app-mail:3000`, which the browser never sees. `requestPath(c)` from
`@k2b/cloud/ssr` returns `pathname + search`; the island resolves it with
`new URL(props.requestPath, window.location.origin)` when it needs an absolute
URL. The `boundaries` repository check rejects `c.req.url`, `c.req.raw.url`,
and `url.toString()` or `url.href` as JSX attribute values.

```tsx
// page.tsx
import { Layout, requestPath } from "@k2b/cloud/ssr";

return () => (
  <Layout c={c} title="Inventory">
    <InventoryWorkspace items={items} requestPath={requestPath(c)} />
  </Layout>
);
```

An island calls a typed API when it needs a server effect. It does not receive
a server callback as a prop.

## Browser-safe imports

An island may import:

- `@k2b/ui`;
- focused browser-safe Cloud adapters such as `@k2b/cloud/access/ui`;
- `@k2b/cloud/browser`;
- browser-safe shared contracts;
- SolidJS and browser utilities.

Do not import `@k2b/cloud/server`, `/services`, `/ssr`, or a domain
service that imports Bun SQL.

A window `message` listener (including `window.onmessage`) compares
`event.source` with the window it expects before it acts, because any window
(frame, popup, or opener) can post to the page.

## Keep the first load small

Validators are large. Import schema-free values such as paths, limits, and
messages from their named module instead of a contract barrel such as
`@k2b/cloud/contracts`. Parse untrusted data with the schema in the code path
that receives it on demand. Cloud's own file, command, and live helpers keep
Zod out of the first load.

Every static import of an island downloads and runs before the island mounts,
on every page that renders it. Load code that only an action needs, such as a
settings dialog, an editor, an inspector, or a handoff to another app, inside
that action with `importOnDemand` from `@k2b/cloud/browser/reload`:

```tsx
import { importOnDemand } from "@k2b/cloud/browser/reload";
import { IconButton } from "@k2b/ui";
import { createSignal } from "solid-js";

export function InventorySettingsButton(props: { inventoryId: string; label: string }) {
  const [opening, setOpening] = createSignal(false);
  const open = async () => {
    if (opening()) return;
    setOpening(true);
    const dialog = await importOnDemand(() => import("./InventorySettingsDialog"));
    setOpening(false);
    if (!dialog) return;
    await dialog.openInventorySettings({ inventoryId: props.inventoryId });
  };
  return (
    <IconButton label={props.label} aria-busy={opening() ? "true" : undefined} onClick={open}>
      <i class={opening() ? "ti ti-loader-2 animate-spin" : "ti ti-settings"} aria-hidden="true" />
    </IconButton>
  );
}
```

While the code loads, the trigger shows a spinner in place of its icon and
ignores another activation, so a second click cannot open a second dialog.
It stays enabled: a disabled button loses focus, and the dialog could not
return focus to it when it closes.

A release replaces the application's code files. A page that was open before
the release cannot load code it has not loaded yet, and a dropped connection
fails the same way. `importOnDemand` then resolves `undefined` and shows a
toast that offers a reload, so the action only has to end.

If the action can recover in place, pass a second callback to `importOnDemand`.
It receives a function that dismisses that particular reload notice. Call it
when the local recovery controls appear, so the notice cannot cover them.
For example, Chat keeps a failed message in the conversation with its own
retry button.

Keep content that the page renders on mount in static imports; a dynamic
import there only delays it. Import types with `import type`; they never reach
the browser.

A large view that only some addresses open, such as a settings page beside the
main view, is the exception. `onDemandView` from `@k2b/cloud/browser/on-demand`
loads its code by itself while the server's drawing of the view stays in place:

```tsx
// settings-lazy.tsx, for the browser
import { onDemandView } from "@k2b/cloud/browser/on-demand";
import { takeOverDrawing } from "@k2b/cloud/browser/view-handover";
import { Failed, Loading } from "@k2b/ui/v2";
import { Show } from "solid-js";

const settings = onDemandView(() => import("./Settings"), takeOverDrawing);
export const preloadSettings = settings.preload;

export const SettingsView = (props: { inventoryId: string }) => (
  <settings.View
    name="inventory-settings"
    pending={(failed, retry) => (
      <Show when={failed()} fallback={<Loading rows={4} />}>
        <Failed text="The settings could not be loaded." onRetry={retry} />
      </Show>
    )}
  >
    {(loaded) => <loaded.default {...props} />}
  </settings.View>
);
```

```tsx
// settings-eager.tsx, for the server
import { ServerDrawing } from "@k2b/cloud/browser/on-demand";
import { drawingScript } from "@k2b/cloud/browser/view-handover";
import Settings from "./Settings";

export const SettingsView = (props: { inventoryId: string }) => (
  <ServerDrawing name="inventory-settings" script={drawingScript()}>
    <Settings {...props} />
  </ServerDrawing>
);
```

Let the `imports` field of your `package.json` choose between the two files:

```json
"imports": {
  "#settings-view": {
    "browser": "./src/frontend/settings-lazy.tsx",
    "default": "./src/frontend/settings-eager.tsx"
  }
}
```

The drawing stays usable. When the code arrives, the view takes over what the
person typed, focused, opened, or scrolled in it. It also takes over every state
they set: boxes, switches, radio buttons, selects, and buttons with
`aria-pressed` or `aria-checked`. Any other button needs the code, so a press on
it does nothing until the view stands.

The view takes something over only when it is certain which element is meant.
Otherwise it does nothing, so typed text never lands in another row. A link is
known by its address. Any other element is known by its label, its words, its
`title`, or its `placeholder`, together with the row it stands in. A row is an
element with `data-virtual-key`, an `li`, a `tr`, or an element with the role
`listitem` or `row`. The innermost row counts, by its key if it has one and
otherwise by its words. Of several elements with the same words, the one with
the same text around it is taken. Give each row of a list something that tells
it apart, such as its name in the label of its button.

A live update may change a time in a `time` element meanwhile. It may also change
a count or a file size in the button itself, if it has an element of its own and
nothing else says the same without it. Any other number in a row counts as part
of the row's name, because it may be all that tells one invoice from the next. If
the numbers of a row change while the row stays, set `data-virtual-key` on the
row, with a key that never changes. The virtual lists do that by themselves. A
button whose state changed meanwhile is left alone.

`VirtualList` and `VirtualTableBody` draw only the rows in sight. What a person
typed, set, or focused in a row that is out of sight when the code arrives is
lost.

If the code cannot load, a toast offers a reload, and the next press or change
tries again. Call `preload` after the page works, so a later
opening waits for nothing. What registers with its surroundings, such as a `Pane`,
stays outside the view. That includes a `Canvas` with `height="fill"`, because
a narrow split takes the height of a pane from the canvas right in it. The view
stands on the page at most once, and both files use the same `name`.

Never load a whole package entry such as `@k2b/ui` or `@k2b/stdlib/browser` on
demand when other browser code imports it statically. For a static import, the
bundler reads only the names you import from the package's re-exports. An
`import()` needs every export. The package entry then keeps all its re-exports,
and every island that imports the package statically keeps modules it never
uses in its first load. Import a small module on demand that re-exports only
the names it needs instead:

```ts
// pairing-toast.ts
export { toast } from "@k2b/ui";
```

```ts
void import("./pairing-toast").then(({ toast }) => toast(text));
```

The island build warns and names the file when code imports a package entry
on demand that only re-exports other modules and that browser code also
imports statically. The build still succeeds, so a dependency you cannot
change does not stop it. An entry that re-exports a single module, such as
`@k2b/ui/hover-card`, may load on demand. Inside the Cloud repository, the
`no-barrel-dynamic-import` rule makes this an error.

A static import narrows only when the entry holds nothing but re-exports and
its package names, in `sideEffects`, the modules whose import does something.
Otherwise the bundler keeps every module behind the entry for its possible
effects. Code splitting then puts what other islands use into chunks this
island loads too. `@k2b/cloud` lists its few such modules, so an island that
takes `V2WorkspaceNavigation` from `@k2b/cloud/ssr/islands` weighs what the
direct import weighs. Bundlers outside Cloud read the same field. A package of
yours that offers a barrel needs both conditions too. Inside the Cloud
repository, the `cloud-side-effects` rule keeps the list exact.

## Preserve the server result

The server fills every initial table, list and record with authorized data.
There is no client-side first load and no loading state on first paint. The
island starts from that serialized snapshot and renders the same result.

Slow data from another application is the exception. Give these reads one short
deadline for the whole page, about two seconds, and stop them when the request
ends. A section whose answer comes too late loads after the page and shows
placeholders. A small extra, such as a status dot, may stay away instead. A
failed read offers a retry. The rest of the page never waits longer for a slow
application.

When the island must reload that answer, pass both the snapshot and its exact
source through the query's `initial` option. A matching source avoids a
second request for the same data when the island mounts. See
[Server-backed state](/en/docs/frontend/server-backed-island-state).

For later loads, choose from the request's purpose:

- A quiet refetch after one's own save, a timer or a live invalidation keeps
  the content visible, without placeholders.
- When the displayed result no longer matches the request (filter, source
  or page change, retry, explicit reload, opening a detail inside an island),
  show placeholders in the exact shape of the result: the same row count,
  row heights, columns, lead slots and reserved bands. Reserve the space
  before starting the request; nothing moves on arrival. If the shape is
  unknown, name that limitation rather than guessing a smaller skeleton.
- **Load more** appends rows of placeholders after the visible loaded rows.
  Existing rows keep their position and size.
- **Empty stays empty** while loading again, including a filter change or
  explicit reload. Keep the empty result; do not guess row placeholders.

For v2 screens, `Loading` supplies list placeholders with the slots of the
rows that will arrive (`rows` or `groups`, `lines`, `lead`, `action`, `time`,
`marks`, `end`), and `Table loading={{ rows, lines }}` keeps the column head,
the column layout and, in a grouped table, its group heads.
`Facts loading` and `Cells.Cell loading` keep existing values unseen under
bars so wrapping and value height stay reserved. Keep those values supplied
when a replacement needs placeholders; leave their `loading` props off for
quiet refetches. These primitives retain labels and heads; they do not
blank an entire data area. Table placeholders have no per-cell lead shape
prop. Compose reserved bands where needed; do not invent props to hide
those gaps.
`StatusRow loading` only reserves a busy indicator in chrome; it does not
replace placeholders in the result area.

`query.create()` and `query.createInfinite()` from `@k2b/stdlib/solid` accept
the SSR snapshot through `initial` and retain previous data during later
loads. `loading()` means no snapshot; `refreshing()` means retained data,
including a source change or an explicit `refresh()`. Neither decides whether
placeholders are appropriate: the screen tracks the request's purpose, since
the query exposes no quiet-versus-replacement accessor. `loadingMore()` on
infinite queries signals when to append placeholders after `pages()`, without
replacing them. Preserve an empty snapshot as empty. Seed an infinite query's
`initial.pages` with the empty first page; `[]` means no first page and starts
a fetch. Retained data can preserve shape; it must not appear as fresh results
for a different source. Queries do not reserve UI space or predict row counts.
The supported query options and source guards are in
[Server-backed state](/en/docs/frontend/server-backed-island-state).

Do not make the entire page one island to avoid designing the boundary.
Large islands increase bundle size and make server and browser ownership
unclear.

See [Browser clients and mutations](/en/docs/frontend/browser-clients-and-mutations)
for typed calls and writes from an island.

## Do not nest islands

An island or client module must never import another island or client module.
This includes direct imports, imports through plain modules, named imports,
and dynamic `import()` with a literal path. An island must also not import
itself back through plain modules. Type-only imports are fine. The build fails
in dev and production and names both files. The build cannot see an
`import()` whose path is computed at runtime, so do not use one for an island.

Each island file is its own browser entry with its own mount and error
boundary; imported into another island, it would render as a plain component.
A lazy import also loses its own mount, prop serialization, and error boundary,
so lazy-load a plain component module instead.

Move the shared component into a plain `.tsx` module and import it from both
files. Keep the island file as a thin default re-export:

```tsx
// InventoryFilter.tsx
export default function InventoryFilter(props: { initialQuery: string }) {
  return <input name="query" value={props.initialQuery} />;
}
```

```tsx
// InventoryFilter.island.tsx
export { default } from "./InventoryFilter";
```

## Load media only in the browser

An island discards its server HTML when it mounts (see
[Know how an island mounts](#know-how-an-island-mounts)). A server-rendered
`<video>` or `<audio>` with a `src` starts loading, is cut off when the island
mounts, and loads again. In WebKit on Linux, which plays media through
GStreamer, stopping a media element while it loads can freeze the page for
good.

Give media its source only in the browser. Size the box around it on the
server: until a video knows its own size, it has a default one, so an unsized
video moves the page once its metadata arrives.

```tsx
import { isServer } from "solid-js/web";

<div class="size-20">
  <video
    src={isServer ? undefined : `${url}#t=0.001`}
    class="size-full object-contain"
    preload="metadata"
    muted
    playsinline
  />
</div>;
```

## Island lifetime

An island lives until the document unloads or the framework disposes the content
around it. Disposal runs every Solid `onCleanup` and effect cleanup, also when
the island shows an error fallback. Use `onCleanup` to remove global listeners,
clear timers, and release subscriptions.

The wrapper dispatches a bubbling `ssr:island-dispose` event just before
cleanup. Code that renders outside the wrapper, such as a portal, can close
what the island opened. Disposal closes every open `@k2b/ui` dialog.

## Clean up with values from creation

A non-keyed `<Show>` or `<Match>` passes its children an accessor. Once the
condition turns false, that accessor throws: `Stale read from <Show>.` (or
`<Match>`) in production builds, a longer "stale value" message in development.
That is also the moment its children unmount, so everything that runs during
unmount sees the closed accessor:

- `onCleanup` handlers and effect cleanups;
- props that the parent wrote as `value={item().field}`, because each read
  calls the accessor again;
- parent callbacks that a cleanup calls, such as a selection, dirty, or
  pending report.

A throw there stops the whole update: the island stops following clicks, or
the island error notice replaces it.

Capture what a cleanup needs when the component or effect starts, and let
callbacks receive the id instead of reading it from the accessor:

```tsx
function MessageBody(props: { messageId: string; onSelectionChange: (messageId: string, text: string) => void }) {
  // A body shows one message for its whole life.
  const messageId = props.messageId;
  onCleanup(() => props.onSelectionChange(messageId, ""));
  // ...
}
```

Use `<Show keyed>` when the child should start over for each value. It then
receives the value itself instead of an accessor.

No repository check covers this, because the stale read usually happens in a
parent's getter or callback. A behavior test that closes the `<Show>` while
the child is mounted catches it.

## When an island fails

Each island and client component instance mounts inside its own error
boundary. When it throws while it mounts, while its props are read, or during a
later update, for example a list row that cannot render new query data, Cloud
replaces only that instance with the v2 `Failed` state: "This section could not
be displayed." and a **Retry** button, in the reader's language. Every other
island on the page keeps working, including islands updated by the same signal
write.

**Retry** mounts the island again from its original props, as on page load.
The error still appears in the browser console, reported through
`reportError()` like any uncaught error.

The notice has the same size wherever it appears, so a failing small island,
such as a control in the header, takes more room than the control did. It loads
no v1 code, so a v2 island carries none for it.

`defineApp` sets this for every application. Do not wrap an island's root in an
`ErrorBoundary` for protection. Add one inside an island only when a part of it
needs its own recovery; the nearest boundary handles the error.

Dialogs from `prompts` and `dialogCore` and windows from `openFloatingWindow`
render outside the island that opens them. `@k2b/ui` gives each of them its
own boundary: failing content shows "This content could not be displayed."
inside the dialog or window, and the island keeps working. See
[Prompts](/en/ui/feedback/prompts#runtime).

Errors in event handlers and async callbacks outside a Solid computation do not
reach a boundary. Handle them where they happen, for example with a mutation's
`error()` or a toast.
