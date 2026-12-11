---
name: cloud-ui
description: >
  Page and browser contract for applications on Cloud. Use this skill
  whenever work touches the frontend of an application built with
  @k2b/cloud: SSR pages, Solid islands, server-backed state with queries
  and infinite queries, mutations, long lists, URL state, live updates,
  locale, or frontend tests. Requires the cloud-dev skill for the server
  contract. Use k2b-ui for the choice and look of @k2b/ui components.
---

# Cloud application: pages and browser

MUST, MUST NOT, SHOULD, and MAY have the meaning of RFC 2119. A sentence without one of these words states a fact.

## 1. Scope

- This skill owns pages, islands, browser state, lists, URL state, live subscriptions, and locale.
- The `cloud-dev` skill owns the server contract, the terms, and the documentation sources. Its sections 2 and 3 apply here.
- The `k2b-ui` skill, shipped in the `@k2b/ui` package, owns the choice, composition, and look of components, and the presentation of loading and failure states.
- The `ssr` skill owns `@k2b/ssr`. The `stdlib` skill owns `@k2b/stdlib`.

## 2. Patterns

Each pattern has one canonical form.

- **Query**: an island that reads server data MUST use `query.create()`, and `query.createInfinite()` for a result that loads in pages, both from `@k2b/stdlib/solid`. Shape: `query.create({ source, initial: { source: props.source, data: props.items }, load })`.
- **Mutation**: every write or command that a Cloud user starts MUST be a `mutation.create()` from `@k2b/stdlib/solid`. Shape: `mutation.create({ mutation: (vars, { abortSignal }) => request(vars, abortSignal) })`.
- **Typed transport**: browser code MUST call the HTTP API through `api.create<ApiType>()` from `@k2b/cloud/browser`, never a typed JSON route with raw `fetch()`. Shape: `api.create<ApiType>({ baseUrl: "/api/<id>" })`.
- **Derived state**: browser code MUST derive busy, failure, and empty states from the accessors of the query and the mutation, and other values with `createMemo`. Shape: `const shown = () => (items.data()?.source === source() ? items.data() : undefined)`.
- **One holder**: the query is the only holder of server data. Browser code MUST NOT copy server data into a signal, a store, or a global cache, and MUST NOT keep a hand-made busy signal beside a request.
- **Immutable boundary data**: island props and mutation variables MUST be serializable snapshots. Shape: `save.mutate({ id })`.

## 3. Page

- A page is an SSR handler made with `ssr()`. Every page route MUST be mapped explicitly in Hono, fixed routes before dynamic routes.
- A page handler is an entry. The entry rules of `cloud-dev`, section 7, apply. The page MUST render only the authorized result.
- The handler MUST load data, redirect, and set metadata before the function that it returns. That function MUST be synchronous.
- The server MUST render the first picture: every table, list, record, and figure that the page shows when it opens.
- The first paint MUST NOT show a loading state. The browser MUST NOT start the first load.
- Three first loads in the browser MAY remain, each with a `client-only: <reason>` comment: data that exists only in the browser, a slow optional source, and a component that mounts on an interaction.
- A page MUST use `Layout`, `AdminLayout`, or `MinimalLayout` from `@k2b/cloud/ssr`. A page built with `@k2b/ui/v2` MUST set `ui="v2"`.
- A page MUST pass its title array to the layout. It MUST NOT build a back button. An application-owned header MUST use `PageTrail`.
- An anonymous page MUST use its own page prefix, not `/public/<id>`.
- A moved path MUST redirect with its parameters.
- Documentation: `/en/docs/frontend/ssr-pages-and-routing`, `/en/docs/frontend/layout-and-navigation`.

## 4. Island

- Only an interaction that needs the browser MAY be an island (`*.island.tsx`) or a client component (`*.client.tsx`).
- An island MUST receive the route as a path from `requestPath(c)`, never as the absolute request URL.
- An island or client module MUST NOT import another island or client module. Shared code MUST be a plain `.tsx` module.
- An island root MUST NOT have an `ErrorBoundary`. Cloud gives each island its boundary.
- Code that only an action needs MUST load with `importOnDemand()` from `@k2b/cloud/browser/reload`. An automatic reload MUST use `reloadOnce()`.
- A window `message` listener MUST compare `event.source` with the expected window before it acts.
- Documentation: `/en/docs/frontend/islands-and-hydration`.

## 5. Read state

- A query MUST receive the server result as `initial` with its exact source. A query that waits for an interaction MUST use `enabled`.
- An island MUST NOT start a load in `onMount` or `createEffect`. It MUST NOT use `createResource` without `initialValue`.
- `load` MUST pass `abortSignal` to the request and MUST check `response.ok` before it reads data.
- An island MUST render only data that belongs to the current source. The loaded result MUST include its source.
- A server read that failed MUST reach the island as failed. The island MUST show the failure with a retry and MUST keep the query off with `enabled` until the retry.
- A refresh that confirms the content on screen MUST keep the content mounted. If it fails, the content MUST stay and a compact notice MUST offer a retry.
- Documentation: `/en/docs/frontend/server-backed-island-state`.

## 6. Lists

- A list that loads in pages is unbounded. It MUST draw only the rows in view.
- A `@k2b/ui/v2` screen MUST use `VirtualList` or `Table` with `virtual`, with the infinite query as `paging`. It MUST NOT add a "load more" button.
- A `@k2b/ui` v1 screen MUST use `VirtualFeed` for a feed that loads at either end.
- A list without paging MAY exist only when configuration bounds its size, not the data of Cloud users.
- List items MUST have keys of stable identity, so that focus survives a refresh.
- A v2 list MUST declare its filters, sorts, and groups with `defineListQuery` from `@k2b/ui/v2/list-query`. The service applies them (`cloud-dev`, section 6).

## 7. Mutations

- A mutation MUST NOT load a result set.
- A mutation MUST be bound to the control that starts it. The `k2b-ui` skill owns the binding and the failure report. One failure MUST have one report.
- The variables MUST hold the complete intent: resources, destination, payload, and idempotency key.
- The mutation function MUST NOT read the current selection. A form save is the exception: it takes no variables and reads the fields when it runs.
- The request MUST receive the `abortSignal` of the mutation. A dialog close MUST use the same cancellation.
- An action that each row runs on its own MUST use `mutation.keyed()`, created in the component of the list.
- `concurrency: "replace"` MAY be used only where the newest call replaces the older calls.
- After a success, the island MUST update from the returned resource or MUST call `invalidate()` on the query that shows it. If that refresh fails, the island MUST say that the change was saved and MUST offer to retry the refresh.
- Every action MUST answer at once: an optimistic change or a pending state on the acted element.
- An optimistic change to fields of server items MUST use `optimistic.create()`.
- A change that grants a permission, exposes data, or cannot be reversed MUST NOT be optimistic.
- Undo MUST be offered only where the server can reverse the action.
- An irreversible destructive action MUST ask for confirmation before `mutate()` runs.
- When the server refuses a change, the item MUST return to its place with the reason. Retry MUST be offered only when a repeat is safe.
- Server field errors MUST map to their inputs.
- A `503` with code `maintenance` or `app_unavailable` is a failed action. The input of the Cloud user MUST stay.
- Documentation: `/en/docs/frontend/browser-clients-and-mutations`, `/en/docs/frontend/forms-prompts-and-feedback`.

## 8. URL and navigation

- Reloadable view state MUST be in the URL: filters, sorting, pagination, the selected resource, the active tab, and date ranges. The query source derives from the URL.
- Hover, focus, open menus, and unsaved input MUST NOT be in the URL.
- Navigation MUST start with anchors. Tables, pagination, and filters MUST work without JavaScript.
- An island MUST change history only after it applied the new state, and it MUST listen to `popstate`.
- Reload, Back, and cancel MUST return the Cloud user to the same result.
- Documentation: `/en/docs/frontend/url-state-and-navigation`.

## 9. Live updates

- An island MUST follow a channel with `live.create()` from `@k2b/cloud/browser/live` and MUST name its queries in `refresh`.
- Documentation: `/en/docs/frontend/realtime-ui`.

## 10. Locale and text

- Code MUST resolve the locale once per request: `getLocale(c)` on the server, the inherited `@k2b/ui` locale (`useLocale`) in Solid.
- Code MUST NOT keep a process-global locale and MUST NOT pass the locale through component props.
- Human-facing strings MUST come from the message catalog of the application (`i18n.define()`). Codes, statuses, and logs MUST stay locale-independent.
- Across applications, code MUST transport final display strings and locale metadata, not message keys.
- Numbers and time MUST be formatted with `Format` from `@k2b/ui`. The time zone MUST stay separate from the language.
- Groups MUST be named with `groupDisplayName()` and principals with `principalLabel()`, never with IDs.
- Documentation: `/en/docs/build/internationalization`, `/en/docs/build/product-language-and-tone`.

## 11. Components

- A screen MUST use the public `@k2b/ui` component that owns a control, feedback, surface, or layout. An application MUST NOT recreate it.
- A new or rebuilt screen MUST use `@k2b/ui/v2` and MUST follow the `k2b-ui` skill. `@k2b/ui/v2` is provisional: the agent MUST check the types of the installed version.
- If no component fits, the agent MUST report the gap and MUST agree with the application author whether to extend `@k2b/ui` or to build application-owned UI.
- Application-owned UI MUST follow the visual, interaction, and accessibility rules of `/en/docs/conventions/frontend`.
- A state change MUST NOT move or resize the surrounding content.
- File choice MUST use `chooseFiles()` from `@k2b/cloud/browser/files`. Each download MUST offer `SaveFilesButton` or `saveFiles()`.
- Open approvals MUST show only through `Approvals` from `@k2b/cloud/approvals/ui`.

## 12. Verification

- An SSR route test MUST run through Hono and MUST cover identities, permissions, query parsing, links, and content. A denied record MUST be absent from the HTML.
- An island test MUST start from serialized props and MUST cover interaction, async states, focus, and cleanup. It MUST mock only the typed API boundary.
- The agent MUST review each changed screen at desktop width and at phone width (below 1024 px), in light and dark mode, with the keyboard, in Chromium and WebKit.
- Documentation: `/en/docs/frontend/testing`.
