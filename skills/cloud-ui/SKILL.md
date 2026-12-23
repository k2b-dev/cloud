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

# Cloud application: UI

## 1. Scope

- This skill owns screens, pages, islands, browser state, lists, URL state, live subscriptions, and locale.
- The `cloud-dev` skill owns the server contract, the terms, and the documentation sources. Its RFC 2119 words and its sections 2 and 3 apply here.
- `@k2b/ui` ships the UI references in its `skills/k2b-ui/` directory: in the Cloud repository at `packages/ui/skills/k2b-ui/`, in another project at `node_modules/@k2b/ui/skills/k2b-ui/`. A path below that starts with `k2b-ui/` is in that directory.
- Those files own the choice, composition, and look of parts, and the presentation of loading and failure states. They describe the version that they ship with: the agent MUST read them from the checkout or from the installed package.
- In the Cloud repository, the repository path is always valid. In another project, the installed package MUST contain `skills/k2b-ui/references/rules.md`. If it does not, the agent MUST report that `@k2b/ui` needs an upgrade and MUST NOT work from memory.
- The recipes compile from `@k2b/ui` 0.71.0. `node node_modules/@k2b/ui/skills/k2b-ui/port/check.mjs`, run in the application folder, reports an older version. In the Cloud repository, the command is `node ../ui/skills/k2b-ui/port/check.mjs` from the package of the application.
- The `ssr` skill owns `@k2b/ssr`. The `stdlib` skill owns `@k2b/stdlib`.

## 2. Patterns

`query`, `mutation`, and `optimistic` come from `@k2b/stdlib/solid`.

- **Query**: an island that reads one server result MUST use `query.create()`. The data carries its source. Shape: `query.create({ source, initial: { source: props.source, data: { source: props.source, items: props.items } }, load })`. `load` returns the same shape.
- **Infinite query**: a result that loads in pages MUST use `query.createInfinite()`. Shape: `query.createInfinite({ source, initial: { source: props.source, pages: [props.firstPage] }, loadPage, getNextCursor })`.
- **Derived state**: browser code MUST derive busy, failure, and empty states from the accessors of the query and the mutation, and other values with `createMemo`. Shape: `const rows = createMemo(() => (items.data()?.source === source() ? items.data()!.items : []))`. An island MUST show only data of the current source.
- **One holder**: the query is the only holder of server data and has no setter. Browser code MUST change it with `invalidate()`. It MUST NOT copy server data into a signal, a store, or a global cache, and MUST NOT keep a hand-made busy signal beside a request.
- **Mutation**: every write or command that a Cloud user starts MUST be a mutation, bound once to its control: `mutation.create()` for one control, `mutation.keyed()` for rows that act on their own. Shape: `<Button mutation={save} action={() => save.mutate(intent)}>`, for a row `mutation={removals(row.id)}`.
- **Typed transport**: browser code MUST call the HTTP API through `api.create<ApiType>()` from `@k2b/cloud/browser`, never a typed JSON route with raw `fetch()`. Shape: `api.create<ApiType>({ baseUrl: "/api/<id>" })`.
- **Immutable boundary data**: island props and mutation variables MUST be serializable snapshots.

## 3. Screen

- A new or rebuilt screen MUST use `@k2b/ui/v2`. `@k2b/ui/v2` is provisional: the agent MUST check a name or prop against the installed types.
- A screen MUST use the part that owns a control, feedback, surface, or layout: `k2b-ui/references/rules.md` names it for each need. An application MUST NOT recreate it.
- A v2 screen MUST return one `Workspace`, an administration screen one `AdminWorkspace` from `@k2b/cloud/ssr/islands`. It MUST NOT set `class`, `style`, `size`, or `gap` on a part, and MUST NOT add CSS outside `Canvas`. In the Cloud repository, the rules `v2-app-layout-css`, `v2-native-form-controls`, and `v2-part-classes` report a violation.
- If no part fits, the agent MUST use the nearest part, MUST write `// k2b-ui gap: <what is missing>` at that place, and MUST report the gap. It MUST agree with the application author whether to extend `@k2b/ui`.
- A state change MUST NOT move or resize the surrounding content.
- The application MUST declare its color as `appearance.accent` in `defineApp`. Port CSS MUST NOT set a `--k2-` token.
- Application-owned UI MUST follow the visual, interaction, and accessibility rules of `/en/docs/conventions/frontend`.
- File choice MUST use `chooseFiles()` from `@k2b/cloud/browser/files`. Each download MUST offer `SaveFilesButton` or `saveFiles()`.
- Open approvals MUST show only through `Approvals` from `@k2b/cloud/approvals/ui`.

| Subject | Source |
| --- | --- |
| part for a need, rules, main actions | `k2b-ui/references/rules.md` |
| props and places of each part | `k2b-ui/references/primitives.md`, `/en/ui/v2/<topic>` |
| look, density, phone, screen brief | `k2b-ui/references/look.md` |
| whole screens as code and picture | `k2b-ui/recipes/`, `k2b-ui/images/`, `k2b-ui/references/recipes.md` |
| loading, failed, and busy presentation | `k2b-ui/references/data.md` |
| filter, sort, and group controls | `k2b-ui/references/list-queries.md` |
| finding of a check and its fix | `k2b-ui/references/mistakes.md` |

## 4. Mockup and port

- A new or rebuilt screen MUST have an approved HTML mockup before it is ready. A screen without one is a draft.
- A small change to an existing screen (a field, a column, a state) needs no mockup. The agent MUST build it in the way of that screen.
- A draft MUST start from the closest recipe and MUST keep its structure. A `fetch()` in a recipe stands for the transport: the application MUST replace it with the typed client and, for a write, a mutation (sections 2 and 9).
- The agent MUST write the screen brief first, then MUST build the mockup from `k2b-ui/mockup/starter.html` by the rules of `k2b-ui/references/mockups.md`. `k2b-ui/mockup/shoot.mjs` takes the pictures at 390, 1024, 1440, and 1920 px.
- A mockup MUST pass the bar and the self-review of `k2b-ui/references/gold.md` before review.
- The approved mockup is the specification. A change MUST go into the mockup first.
- A port MUST follow sections 3 and 4 of `k2b-ui/references/mockups.md`: the frame from primitives, the body in a `Canvas`, the port files, the marks, and the side-by-side that ends the port.
- In the Cloud repository, the rule `v2-app-layout-css` checks the port files: the root of each exported component MUST carry `data-port`.

## 5. Page

- A page is an SSR handler made with `ssr()`. Every page route MUST be mapped explicitly in Hono, fixed routes before dynamic routes.
- A page handler is an entry. The entry rules of `cloud-dev`, section 7, apply. The page MUST render only the authorized result.
- The handler MUST load data, redirect, and set metadata before the function that it returns. That function MUST be synchronous.
- The server MUST render the first picture: every table, list, record, and figure that the page shows when it opens.
- The first paint MUST NOT show a loading state. The browser MUST NOT start the first load.
- Three first loads in the browser MAY remain, each with a `client-only: <reason>` comment: data that exists only in the browser, a slow optional source, and a component that mounts on an interaction.
- A page MUST use a layout from `@k2b/cloud/ssr`: `Layout` for a page with Cloud navigation, also an anonymous one, `AdminLayout` for administration, `MinimalLayout` for a surface that the application owns, `PanelLayout` for a panel, `PwaLayout` only for the `/pwa/` shell of Cloud. A page built with `@k2b/ui/v2` MUST set `ui="v2"` on the other four layouts.
- A `Layout` page MUST pass its title as a breadcrumb array. `AdminLayout` takes a string title. `MinimalLayout` takes no title.
- A page MUST NOT build a back button. An application-owned header MUST use `PageTrail` from `@k2b/cloud/ssr/islands`.
- An anonymous page MUST use its own page prefix, not `/public/<id>`. A moved path MUST redirect with its parameters.
- Use Cloud resource references for panel context. A declared resource page can supply the open item. For a changing detail, provide the same `scope` and `open` through `Layout context` and `publishPageContext(() => …)`. Publish the most specific confirmed item first. Clear it with `open: []`. Never publish selection, drafts, content or a pending navigation target.
- Documentation: `/en/docs/frontend/ssr-pages-and-routing`, `/en/docs/frontend/layout-and-navigation`, `/en/docs/platform/panels`.

## 6. Island

- Only an interaction that needs the browser MAY be an island (`*.island.tsx`) or a client component (`*.client.tsx`).
- An island MUST receive the route as a path from `requestPath(c)`, never as the absolute request URL.
- An island or client module MUST NOT import another island or client module. Shared code MUST be a plain `.tsx` module.
- An island root MUST NOT have an `ErrorBoundary`. Cloud gives each island its boundary.
- Code that only an action needs MUST load with `importOnDemand()` from `@k2b/cloud/browser/reload`. An automatic reload MUST use `reloadOnce()`.
- A window `message` listener MUST compare `event.source` with the expected window before it acts.
- Documentation: `/en/docs/frontend/islands-and-hydration`.

## 7. Read state

- A query MUST receive a successful server read as `initial` with its exact source. A read that waits for an interaction, and a server read that failed, MUST use `enabled`.
- A failed server read MUST reach the island as failed. The island MUST show the failure with a retry and MUST keep the query off until the retry.
- An island MUST NOT start a load in `onMount` or `createEffect`. It MUST NOT use `createResource` without `initialValue`.
- `load` and `loadPage` MUST pass `abortSignal` to the request and MUST check `response.ok` before it reads data.
- A refresh that confirms the content on screen MUST keep the content mounted. If it fails, the content MUST stay and a compact notice MUST offer a retry.
- Documentation: `/en/docs/frontend/server-backed-island-state`.

## 8. Lists

- A list whose size user data decides is unbounded. It MUST load in pages.
- A long or unbounded list MUST draw only the rows in view, also when all its rows are loaded.
- A `@k2b/ui/v2` screen MUST draw such a list with `VirtualList` for rows, `Table` with a `virtual` options object for tabular data, or `VirtualTableBody` for a ported table of its own. A paged list MUST pass the infinite query as the `paging` prop.
- A list MUST NOT add a "load more" button.
- The screen MUST pass projected, deduplicated rows with keys of stable identity, so that focus survives a refresh.
- A long v1 feed that loads at either end MUST use `VirtualFeed` with its load callbacks.
- A list without paging and windowing MAY exist only when configuration bounds its size.
- A v2 list MUST declare search, filters, sorts and groups once with `defineListQuery` from `@k2b/ui/v2/list-query`. The service applies them (`cloud-dev`, section 6).
- For a searchable list with filters, use `FilterBar search={…} statements="below"` in `Pane status`. Keep the count on the active tab. Put shared view choices in `display`. The bar keeps active conditions below search and moves choices into the view sheet below 768 px of available width.
- Sort a table with `columns[].sort` and `Table sort`. Use `ListOrder sort={false}` for grouping, or `sort="icon"` beside the tile switch when there are no headers. Both views use the same query state.
- Use `Pending` for outstanding work before the list in the scrolling pane. Pass one item per kind and omit unknown counts. An empty array removes the section.
- In free space, including a section, use `Empty` or `Failed` with a shared `Illustration`. Put the action in the sentence with `{action}` and `inlineAction` or `retryLabel`. Use `done` for completed work and reserve `inbox` for messages. A selection menu keeps its built-in single status line.
- See `/en/ui/v2/filter-sort-group`, `/en/ui/v2/lists-and-tables` and `/en/ui/v2/states-and-notices`.

## 9. Mutations

- The mutation function MUST check the response and MUST throw a safe error for a refused request. Without that check, a `403` or `503` response counts as a success.
- A mutation MUST NOT load a result set. The bound v2 `Button` reports the failure. One failure MUST have one report.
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
- Retry MUST be offered only when a repeat is safe. By default the v2 `Button` offers a retry that repeats the stored call. For a repeat that is unsafe or follows an unknown outcome, the control MUST set `failed={false}`. The island MUST then report the failure once and MUST read the state before it retries.
- Server field errors MUST map to their inputs.
- A `503` with code `maintenance` or `app_unavailable` is a failed action. The input of the Cloud user MUST stay.
- Documentation: `/en/docs/frontend/browser-clients-and-mutations`, `/en/docs/frontend/forms-prompts-and-feedback`.

## 10. URL and navigation

- Reloadable view state MUST be in the URL: filters, sorting, pagination, the selected resource, the active tab, and date ranges. The query source derives from the URL.
- Hover, focus, open menus, and unsaved input MUST NOT be in the URL.
- Navigation MUST start with anchors. Tables, pagination, and filters MUST work without JavaScript.
- Use `@k2b/ssr/nav` for navigation. An island MUST change history only after applying the new state. Use `listenPopState` or `navigation.follow` for its own history entries.
- Declare the page prefixes in `defineApp({ pageSwap: [...] })` for in-app page swaps. Protect unsaved inputs with `protectUnsavedInput`. Test links, direct entry, Back, Forward and leaving the app. A change of application loads a new document.
- Use `swapPage(href)` for a programmatic page change, `refreshCurrentPath()` after saving and `documentNavigate(href)` for a required document load such as signing in again. Await the operation inside a mutation so its pending state ends even if a newer navigation takes over.
- For server-backed filters use `history="manual"` on both `FilterBar` and `ListOrder`. Bind the existing query to `createNavigation({ source, setSource, href, ready, error })` from `@k2b/ssr/nav`, follow Back and Forward with `navigation.follow` and show `navigation.failed()` with its retry. Search and filters replace the entry after the rows arrive. A selection adds an entry. Independent panes can use `trackNavigation` for explicit pending selections. Background refreshes stay quiet.
- Reload, Back, and cancel MUST return the Cloud user to the same result.
- Documentation: `/en/docs/frontend/url-state-and-navigation`.

## 11. Live updates

- An island MUST follow a channel with `live.create()` from `@k2b/cloud/browser/live`.
- It MUST pass the live cursor of the server-rendered state as `cursor` (`cloud-dev`, section 10) and MUST name every affected query in `refresh`. The cursor moves only after those reads.
- `revoked` ends the subscription: the island MUST leave the resource. The status `failed` can be retried: the island MUST offer `retry()`.
- Documentation: `/en/docs/frontend/realtime-ui`.

## 12. Locale and text

- Code MUST resolve the locale once per request: `getLocale(c)` on the server, the inherited `@k2b/ui` locale (`useLocale`) in Solid.
- Code MUST NOT keep a process-global locale and MUST NOT pass the locale through component props.
- Human-facing strings MUST come from the message catalog of the application (`i18n.define()`). Codes, statuses, and logs MUST stay locale-independent.
- Across applications, jobs, and notifications, code MUST transport final display strings and locale metadata, not message keys. A notification payload or key MUST NOT hold the locale.
- The presentation of a setting uses the base locale of the application.
- Numbers and time MUST be formatted with `Format` from `@k2b/ui`. The time zone MUST stay separate from the language.
- Groups MUST be named with `groupDisplayName()` and principals with `principalLabel()`, never with IDs.
- Documentation: `/en/docs/build/internationalization`, `/en/docs/build/product-language-and-tone`.

## 13. Verification

- The agent MUST check a v2 screen in this order and MUST fix each finding before the next check: types, the repository rules, the outline of `describeV2`, the measurement of `measureV2Layout`. A screenshot is needed only when the outline leaves a doubt. `k2b-ui/references/seeing.md` describes each check.
- A Playwright test of a v2 screen SHOULD assert `describeV2Page` and `measureV2Layout` from `@k2b/ui/v2/testing` at 1440 and 390 px.
- An SSR route test MUST run through Hono and MUST cover identities, permissions, query parsing, links, and content. A denied record MUST be absent from the HTML.
- An island test MUST start from serialized props and MUST cover interaction, async states, focus, and cleanup. It MUST mock only the typed API boundary.
- The agent MUST review each changed screen at desktop width and at phone width (below 1024 px), in light and dark mode, with the keyboard, in Chromium and WebKit.
- Documentation: `/en/docs/frontend/testing`.
