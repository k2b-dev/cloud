---
name: cloud-ui
description: >
  The UI skill for applications on Cloud. Use this skill whenever work
  touches the frontend of an application built with @k2b/cloud: screens
  with @k2b/ui/v2, mockups and ports, SSR pages, Solid islands, queries
  and infinite queries, mutations, long lists, URL state, live updates,
  locale, or frontend tests. It routes to the references, recipes, and
  tools in the k2b-ui directory of @k2b/ui. Requires the cloud-dev skill
  for the server contract.
---

# Build a Cloud screen

Use `cloud-dev` for server contracts, terms and documentation sources. Use `@k2b/ui/v2` for every new or rebuilt screen. Use the `ssr` and `stdlib` skills for the underlying framework and state APIs. Use the UI files shipped with your version of `@k2b/ui`. This edition needs the version it ships with. Read it from the package’s `package.json`. Find `k2b-ui/` at `packages/ui/skills/k2b-ui/` in Cloud or `node_modules/@k2b/ui/skills/k2b-ui/` elsewhere. If `skills/k2b-ui/references/rules.md` is missing, report the required upgrade. Check public types before using a prop.

## Required reading

Read only these sections in order. Paths start at `k2b-ui/references/`.

1. `rules.md` → **Before building a screen**
2. `mockups.md` → **From brief to approved screen**. New and rebuilt screens require approval before implementation.
3. `gold.md` → **Review checklist**
4. **Cloud essentials** below
5. `seeing.md` → **Before handoff**
6. `recipes.md` → **Choose a pattern**. Read the matching entry.

Use the closest recipe for a draft. Replace sample transport with the typed client. If a part falls short, follow the gap rule in `rules.md` and agree on changes with the application author.

## Cloud essentials

- Return one `Workspace` from `@k2b/ui/v2` or `AdminWorkspace` from `@k2b/cloud/ssr/islands`. Set `ui="v2"` on the page layout. Declare `appearance.accent` in `defineApp`.
- Authorize and load on the server. Render the same data at hydration. Pass a serializable snapshot and `requestPath(c)` to an island only for browser interaction.
- Use `api.create<ApiType>()` from `@k2b/cloud/browser`. One `query.create()` or `query.createInfinite()` from `@k2b/stdlib/solid` owns each read. Seed it with the exact source and successful result, including an empty first page. Keep failed reads visible until retry.
- Derive reloadable state from the URL. Provide real links and GET filters. Use `@k2b/ssr/nav` for transitions. Commit the address after success. Restore state on Back, Forward and cancel.
- Page unbounded lists. Window long results with stable keys and `VirtualList`, `Table` with `virtual` or `VirtualTableBody`. Pass the infinite query as `paging`. Follow `list-queries.md` for filters, confirmed rows and pending sorts.
- Bind writes with `mutation.create()` or `mutation.keyed()`. Check responses, forward cancellation and preserve input on failure. Follow `data.md` for recovery and retry. Refresh affected queries after success.
- Resolve `getLocale(c)` once. Inherit `useLocale` from `@k2b/ui/v2`. Use the application catalog for display strings.
- Centre a shared motif and one sentence, without a title, in every empty content area, including sections. For no matches use `search` or `filter` with an underlined `inlineAction`. Keep controls. Remove the preview and divider. See `rules.md`.
- Follow the checks in `seeing.md` and the Cloud tests below.

## Reference by task

### Queries and commands

`query`, `mutation`, and `optimistic` come from `@k2b/stdlib/solid`.

- **Query**: an island that reads one server result MUST use `query.create()`. The data carries its source. Shape: `query.create({ source, initial: { source: props.source, data: { source: props.source, items: props.items } }, load })`. `load` returns the same shape.
- **Infinite query**: a result that loads in pages MUST use `query.createInfinite()`. Shape: `query.createInfinite({ source, initial: { source: props.source, pages: [props.firstPage] }, loadPage, getNextCursor })`.
- **Derived state**: browser code MUST derive busy, failure, and empty states from the accessors of the query and the mutation, and other values with `createMemo`. Shape: `const rows = createMemo(() => (items.data()?.source === source() ? items.data()!.items : []))`. Show only current data. The sole exception is a pending sort within the same result scope and permissions. See `k2b-ui/references/list-queries.md`.
- **One holder**: the query is the only holder of server data and has no setter. Browser code MUST change it with `invalidate()`. It MUST NOT copy server data into a signal, a store, or a global cache, and MUST NOT keep a hand-made busy signal beside a request.
- **Mutation**: every write or command that a Cloud user starts MUST be a mutation, bound once to its control: `mutation.create()` for one control, `mutation.keyed()` for rows that act on their own. Shape: `<Button mutation={save} action={() => save.mutate(intent)}>Save</Button>`, for a row `mutation={removals(row.id)}`.
- **Typed transport**: browser code MUST call the HTTP API through `api.create<ApiType>()` from `@k2b/cloud/browser`, never a typed JSON route with raw `fetch()`. Shape: `api.create<ApiType>({ baseUrl: "/api/<id>" })`.
- **Immutable boundary data**: island props and mutation variables MUST be serializable snapshots.

### Screen integration

- Use `k2b-ui/references/primitives.md` for combinations, `look.md` for measurements, `mistakes.md` for diagnostics and `mockups.md` for port files and markers.
- Keep port CSS inside the approved drawing boundary. Follow `mockups.md` section 3 for `data-port` and nested ports.
- Use `chooseFiles()` from `@k2b/cloud/browser/files`. Offer `SaveFilesButton` or `saveFiles()` for each download.
- Show open approvals only through `Approvals` from `@k2b/cloud/approvals/ui`.

### Page

- A page is an SSR handler made with `ssr()`. Every page route MUST be mapped explicitly in Hono, fixed routes before dynamic routes.
- A page handler is an entry. The entry rules of `cloud-dev`, section 7, apply. The page MUST render only the authorized result.
- The handler MUST load data, redirect, and set metadata before the function that it returns. That function MUST be synchronous.
- The server MUST render the first picture: every table, list, record, and figure that the page shows when it opens.
- The first paint MUST NOT show a loading state. The browser MUST NOT start the first load.
- Three first loads in the browser MAY remain, each with a `client-only: <reason>` comment: data that exists only in the browser, a slow optional source, and a component that mounts on an interaction.
- A page MUST use a layout from `@k2b/cloud/ssr`: `Layout` for a page with Cloud navigation, also an anonymous one, `AdminLayout` for administration, `MinimalLayout` for a surface that the application owns, `PanelLayout` for a panel, `PwaLayout` only for the `/pwa/` shell of Cloud. A page built with `@k2b/ui/v2` MUST set `ui="v2"` on the other four layouts. It MUST go on behind a floating bar, such as the `UnsavedBar`, to the bottom edge of its column. The library does this and keeps the field in use above the bar, so the page MUST NOT add a padding or a strip for it.
- A `Layout` page MUST pass its title as a breadcrumb array. `AdminLayout` takes a string title. `MinimalLayout` takes no title.
- Use `PageTrail` from `@k2b/cloud/ssr/islands` only where the hierarchy matters. A page whose place the navigation shows gets no header. The host shows `Pane.back` on phones. Follow `k2b-ui/references/rules.md` for detail navigation.
- An anonymous page MUST use its own page prefix, not `/public/<id>`. A moved path MUST redirect with its parameters.
- Use Cloud resource references for panel context. A declared resource page can supply the open item. For a changing detail, provide the same `scope` and `open` through `Layout context` and `publishPageContext(() => …)`. Publish the most specific confirmed item first. Clear it with `open: []`. Never publish selection, drafts, content or a pending navigation target.
- Documentation: `/en/docs/frontend/ssr-pages-and-routing`, `/en/docs/frontend/layout-and-navigation`, `/en/docs/platform/panels`.

### Island

- Only an interaction that needs the browser MAY be an island (`*.island.tsx`) or a client component (`*.client.tsx`).
- An island MUST receive the route as a path from `requestPath(c)`, never as the absolute request URL.
- An island or client module MUST NOT import another island or client module. Shared code MUST be a plain `.tsx` module.
- An island root MUST NOT have an `ErrorBoundary`. Cloud gives each island its boundary.
- Code that only an action needs MUST load with `importOnDemand()` from `@k2b/cloud/browser/reload`. An automatic reload MUST use `reloadOnce()`.
- A window `message` listener MUST compare `event.source` with the expected window before it acts.
- Documentation: `/en/docs/frontend/islands-and-hydration`.

### Read state

- A query MUST receive a successful server read as `initial` with its exact source. A read that waits for an interaction, and a server read that failed, MUST use `enabled`.
- A failed server read MUST reach the island as failed. The island MUST show the failure with a retry and MUST keep the query off until the retry.
- An island MUST NOT start a load in `onMount` or `createEffect`. It MUST NOT use `createResource` without `initialValue`.
- `load` and `loadPage` MUST pass `abortSignal` to the request and MUST check `response.ok` before it reads data.
- A refresh that confirms the content on screen MUST keep the content mounted. If it fails, the content MUST stay and a compact notice MUST offer a retry.
- Documentation: `/en/docs/frontend/server-backed-island-state`.

### Lists

- A list whose size user data decides is unbounded. It MUST load in pages.
- A long or unbounded list MUST draw only the rows in view, also when all its rows are loaded.
- A `@k2b/ui/v2` screen MUST draw such a list with `VirtualList` for rows, `Table` with a `virtual` options object for tabular data, or `VirtualTableBody` for a ported table of its own. A paged list MUST pass the infinite query as the `paging` prop.
- A list MUST NOT add a "load more" button.
- The screen MUST pass projected, deduplicated rows with keys of stable identity, so that focus survives a refresh.
- A long v1 feed that loads at either end MUST use `VirtualFeed` with its load callbacks.
- A list without paging and windowing MAY exist only when configuration bounds its size.
- Follow `k2b-ui/references/list-queries.md` for `defineListQuery`, counts, grouping, layout and sorting. The service applies them (`cloud-dev`, section 6).
- Put the `FilterBar` of a list in `Pane status`, and figures, charts, `Pending`, notices and the heading of the list in `Pane above`. The `children` begin with the list. Nothing stands between the filters and the list. The skill `k2b-ui` holds the order in `references/list-queries.md`, under "Search above a list or table". `bun scripts/check.ts list-bar-place` checks it. A view whose filters change several lists, or only figures and charts, has them in its `children` and says so right above its `status`: `// list-bar: several lists – <which>` or `// list-bar: no list – <what>`. Pass one `Pending` item per kind and omit unknown counts. An empty array removes the section.
- Follow `k2b-ui/references/rules.md` for state presentation and `k2b-ui/references/data.md` for state transitions.

### Mutations

- The mutation function MUST check the response and MUST throw a safe error for a refused request. Without that check, a `403` or `503` response counts as a success.
- A mutation MUST NOT load a result set. Use the reporting rules in `k2b-ui/references/data.md`. Each failure needs one report.
- A row action of a windowed list MUST report its failure from the component of the list, not from the row button. A save through `UnsavedBar` MUST throw in `onSave` unless `mutate()` resolved `"success"`. `k2b-ui/references/data.md`, section "Changes", owns both shapes.
- The variables MUST hold the complete intent: resources, destination, payload, and idempotency key. A changed payload MUST get a new key.
- The mutation function MUST NOT read the current selection. A form save is the exception: it takes no variables, and it MUST read and validate the fields each time it runs, also on a retry.
- The request MUST receive the `abortSignal` of the mutation. A dialog close MUST use the same cancellation.
- `mutation.keyed()` MUST be created in the component of the list. One shared mutation drops the press on a second row.
- After a success, the island MUST invalidate the query that shows the resource. If that refresh fails, it MUST say that the change was saved and MUST offer to retry the refresh.
- Every action MUST answer at once. The default is a pending state on the acted element.
- An optimistic change MAY be used only for a field patch that the server can reverse. It MUST use `optimistic.create()`. After a refusal, the item MUST return to its place with the reason.
- A change that grants a permission or exposes data MUST NOT be optimistic.
- Undo MUST be offered only where the server can reverse the action. An irreversible destructive action MUST ask for confirmation before `mutate()` runs.
- Repeat only safe operations. For unsafe or uncertain outcomes use `failed={false}` and provide the recovery path yourself. Follow the reporting and retry rules in `k2b-ui/references/data.md`.
- Server field errors MUST map to their inputs.
- A `503` with code `maintenance` or `app_unavailable` is a failed action. The input of the Cloud user MUST stay.
- Documentation: `/en/docs/frontend/browser-clients-and-mutations`, `/en/docs/frontend/forms-prompts-and-feedback`.

### Choices in a dialog

- Two to four options that change what happens next are `Choice` with `cards`: a title and one short sentence (`meta`) about the effect. No explanation below them changes with the choice. Short values, such as a number of days, stay a `Select`. A question like "Delete?" stays short.
- Options can show what people compare and why one is not possible: `{ value: "118", label: "Invoice 118", end: { text: "€64.90 → €84.90", meta: "2 → 3 articles" }, meta: { icon: "map-pin", strong: "Different address:", text: "3 Harbour Street" } }` and `{ value: "130", label: "Invoice 130", end: { text: "€44.00" }, unavailable: "Created outside the application." }`. Not with `inline`. Do not put a label beside the words. A form never sends an `unavailable` option, also not the chosen one, so the server MUST read a missing entry as unchanged.
- Give the options a `picture` only when people must understand the difference before they choose and it can be drawn: who sees something, which way data goes, what is included, where something appears. Otherwise plain cards are right. Every option of a question has a picture, or none has. All pictures of a question show the same scene, and only the difference changes: at most three things, one color for what changes, no words, no decoration. They show only what the feature does today. A dialog has at most one group of cards with pictures.
- `Choice` is confirmed by the button of the dialog. `TileButton` answers with one click, and only "Cancel" stands below. Use it only if "Undo" follows or nothing has happened yet.
- Leave out options that mean the same. Nothing moves while a person chooses, types or gets an error: fields that depend on the choice share one place (`Field.Swap`), and an error takes the room of its hint. Such a dialog may be `wide` (720 px). What belongs to no field stands in its `status`, at most two lines.
- Draw a picture only from the shapes of `Picture` (`/en/ui/v2/forms-and-input/picture`), one after the other, without CSS. The robot stands for agents only. This arrow leaves the side that takes the first step:

```tsx
{ value: "send", label: "Your system sends", meta: "It reports as soon as there is something.", picture: <><Picture.Sign icon="server-2" /><Picture.Arrow from="left" /><Picture.Sign icon="chart-bar" color="var(--k2-app)" /></> }
```

### URL and navigation

- Reloadable view state MUST be in the URL: filters, sorting, pagination, the selected resource, the active tab, and date ranges. The query source derives from the URL.
- Hover, focus, open menus, and unsaved input MUST NOT be in the URL.
- Use real links for navigation, sorting and pagination. Provide a server-readable GET path for essential filters. Enhance these paths in the island.
- Use `@k2b/ssr/nav` for navigation. An island MUST change history only after applying the new state. Use `listenPopState` or `navigation.follow` for its own history entries.
- Declare the page prefixes in `defineApp({ pageSwap: [...] })` for in-app page swaps. Protect unsaved inputs with `protectUnsavedInput`. Test links, direct entry, Back, Forward and leaving the app. A change of application loads a new document.
- Await `swapPage(href)` or `refreshCurrentPath()` inside the mutation. For a required document load use `documentNavigate(href)`. It returns void. Leave a recovery path if the document stays open.
- For server-backed filters follow `k2b-ui/references/list-queries.md`. Bind the existing query to `createNavigation({ source, setSource, href, ready, error })` from `@k2b/ssr/nav`, follow Back and Forward with `navigation.follow` and show `navigation.failed()` with its retry. Search and filters replace the entry after the rows arrive. A selection adds an entry. Independent panes can use `trackNavigation` for explicit pending selections. Background refreshes stay quiet.
- Reload, Back, and cancel MUST return the Cloud user to the same result.
- Documentation: `/en/docs/frontend/url-state-and-navigation`.

### Live updates

- An island MUST follow a channel with `live.create()` from `@k2b/cloud/browser/live`.
- It MUST pass the live cursor of the server-rendered state as `cursor` (`cloud-dev`, section 10) and MUST name every affected query in `refresh`. The cursor moves only after those reads.
- `revoked` ends the subscription: the island MUST leave the resource. The status `failed` can be retried: the island MUST offer `retry()`.
- Documentation: `/en/docs/frontend/realtime-ui`.

### Locale and text

- Code MUST resolve the locale once per request: `getLocale(c)` on the server, `useLocale` from `@k2b/ui/v2` in Solid.
- Code MUST NOT keep a process-global locale and MUST NOT pass the locale through component props.
- Human-facing strings MUST come from the message catalog of the application (`i18n.define()`). Codes, statuses, and logs MUST stay locale-independent.
- Across applications, jobs, and notifications, code MUST transport final display strings and locale metadata, not message keys. A notification payload or key MUST NOT hold the locale.
- The presentation of a setting uses the base locale of the application.
- Numbers and time MUST be formatted with `Format` from `@k2b/ui`. The time zone MUST stay separate from the language.
- Groups MUST be named with `groupDisplayName()` and principals with `principalLabel()`, never with IDs.
- Documentation: `/en/docs/build/internationalization`, `/en/docs/build/product-language-and-tone`.

### Verification

- Follow `k2b-ui/references/seeing.md` through the visual comparison for new and rebuilt screens.
- A Playwright test of a v2 screen SHOULD assert `describeV2Page` and `measureV2Layout` from `@k2b/ui/v2/testing` at 1440 and 390 px.
- An SSR route test MUST run through Hono and MUST cover identities, permissions, query parsing, links, and content. A denied record MUST be absent from the HTML.
- An island test MUST start from serialized props and MUST cover interaction, async states, focus, and cleanup. It MUST mock only the typed API boundary.
- The agent MUST review each changed screen at desktop width and at phone width (below 1024 px), in light and dark mode, with the keyboard, in Chromium and WebKit.
- Documentation: `/en/docs/frontend/testing`.
