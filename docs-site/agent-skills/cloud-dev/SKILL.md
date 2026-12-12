---
name: cloud-dev
description: >
  Build applications on Cloud, the open-source Bun, Hono, and SolidJS
  application platform that runs on your infrastructure. Use this skill
  whenever work touches an application built with @k2b/cloud:
  declarations, routes, middleware, services, data, identity and access,
  settings, notifications, jobs, workflows, UI, AI, observability, packaging,
  or deployment. This is the public contract for standalone and built-in
  applications. Inside the Cloud monorepo, also follow its AGENTS.md. Use
  cloud-cli instead when only operating an existing Cloud installation.
---

# Build a Cloud application

A Cloud application is an independently deployed HTTP service that owns its
domain, routes, data, image, version, and release. Cloud supplies shared
platform services. Standalone and built-in applications use the same public
runtime contract.

## Read the public contract

Use the configured Cloud documentation MCP when available: call
`list_collections`, then `search_docs` and `read_doc`. Treat those docs and the
public types of the exact `@k2b/cloud` version as the contract.

- Import only documented entry points, never package source paths, monorepo
  aliases, or another application package.
- A public export is not automatically an application API. Platform-owned and
  advanced surfaces require a guide that names their use.
- Built-in applications are examples, not authority for public behavior.

If the MCP is missing or unavailable, ask the application author to configure
`cloud-dev-mcp` with `https://cloud.k2b.dev/_fibel/mcp` and restart the agent
session; do not silently continue without it. Only when it cannot be connected,
state that reduced documentation mode is in use and inspect the public docs,
exports, types, and focused tests.

## Own the application boundary

Cloud owns identity, access semantics, routing, registration, and shared
services. The application owns its domain, permissions, Hono routes, pages, and durable data.
An app has no permissions of its own on objects: alone, it reaches objects only through an agent or an object API key stored in a setting.

- Use `defineApp()` for the declaration, the Hono router for requests, and `app.start()` for registration and lifecycle. App domains reach only `app.public` of their own app; link `subject`s are not principals.
- Declare `access` for app use; Cloud applies it before app code and to discovery. After route authentication in the app's own router, create one `createPermissionContext(auth.getAuthority(c), { signal })` per entry and pass it with the target ID to public domain operations. Each operation chooses its level with `ctx.require`; private readers and writers take `Authorized` proofs and derive IDs with `authorizedId`. Read **Resolve resource permissions** (`/en/docs/identity/permission-context`).
  Read **App access** (`/en/docs/identity/app-access`) for public routes and migration.
- `app.start()` requires the canonical public Origin for cookie-authorized POST, PUT, PATCH, DELETE and WebSocket upgrades before route dispatch, including SSR forms. Ordinary `access.publicRoutes` keep this guard. Assigned app domains receive no Cloud credential cookies. Narrow `sessionlessRoutes` must validate their own credentials and never authorize actions from a Cloud session. Read **Route policies** (`/en/docs/identity/route-policies`).
- Keep declared prefixes, mounted routes, and registration aligned. A running
  process alone does not prove route readiness.
- Cloud authenticates requests and resolves `actor` (identity and audit) and `accessSubject` (grants). Share one permission context per authority and executor within each API, SSR, capability, CLI-over-HTTP, job attempt or bounded batch. Batch known IDs with `requireMany`, closed areas with `defineFamily`; there is no automatic batching. Capabilities and event-reader projections create their own contexts. Lists filter in SQL; UI visibility and page context refs never grant access. Contexts and proofs never survive waits or resumes. Use `{ db: tx }` inside a transaction and refresh after own grant, owner or binding changes. Revocation is best effort for admitted work. Grant changes keep a manager (`ensureManagerRemains()`).
  Only `resource_bound` service accounts carry `appId`, `resourceType`, and `resourceId`; `standalone`, `agent`, and `code` use their own grants. Credential scopes cap standalone and agent accounts. A verified current Core Code-version invocation uses its mandate instead of credential scopes and human app-entry rules; the target still requires its own Code grant. Code accounts match only their exact account grant, including `access.readable`: no group, all-signed-in, or public entries and no credentials. Target managers grant Code accounts Read or Write through ordinary share services; Code accounts never receive Manage. General directory lookup still excludes Code accounts.
- OAuth mutations require `write` or `admin`, including resource routes and forwarded capabilities; sessions and personal API keys keep their contracts.
  For read-only POST routes, put `auth.readOnly` first in the route's handlers; never use it for mutations or subtrees.
  Read **Route policies** (`/en/docs/identity/route-policies`).
- Send an interactive credential only to Core. Framework-owned cross-app calls
  exchange it for a short-lived target- and operation-bound invocation; never
  forward a cookie, OAuth token, or API key directly to another application.
- For one independently installed App-PWA per app, read **App-PWA** (`/en/docs/frontend/app-pwa`) and **App-PWA sessions** (`/en/docs/identity/app-pwa-sessions`). Device and visit actors never become employees; the app authorizes customer actions through the visit. Cloud resource operations intersect device ceilings with current owner grants. Commit domain writes in the supplied transaction; keep private pages and unfinished signatures out of offline storage.
- For app-paid capabilities without a person, declare `platformPermissions` and use `appCaller()` from `@k2b/cloud/server` with the enrolled app key; it grants no resource access. Public visitors spend the app allowance: use `rateLimit({ keyBy: "ip" })` and `clientIp(c)` for abuse controls. Read **App capabilities**.
- Durable background work that calls another application stores one revocable
  mandate for the workload. The platform signs each Core transmission with the app key; legacy workload credentials remain this release.
  Never store the user's session or personal API key.
- Keep transport conversion in handlers and domain rules in the application. Pass `c.req.raw.signal` to costly request work: the gateway cancels the upstream request when the client disconnects. A handler answering more than 10 seconds after the request raises its own idle timeout with `setRequestTimeout(c, seconds)` (at most 240) and restores it once answering; longer work streams or runs as a job.
- Ship server-side files under `src/assets/` and resolve them with `appAssetPath()` from `@k2b/cloud/server`; `import.meta.url` does not point at the source tree in the bundled image. Import Bun built-ins statically; the minified server
  bundle breaks `await import("bun")`.
- Store durable state explicitly, never in process memory or container files.
  Use NATS-backed Sync for distributed coordination and Valkey for caches
  and Cloud rate limits. Commit state before retryable effects with stable keys; an effect
  that must survive a crash is an outbox row in the same transaction (`defineLive`, `createPgOutbox`). Keep the database out of live paths: check access when a socket opens and on access changes, fan out over NATS, and save lazily in batches. Run no SQL, row lock, or stored-document load per message, keystroke, or delivery. Use `defineLive()` and `@k2b/cloud/shared-text`, never a second socket, presence, or Yjs path. Read **Live updates** (`/en/docs/automation/live-updates#keep-the-database-out-of-the-live-path`).
  A settings write over an unreadable stored value fails with `setting_unreadable`; merge only over `settings.read()` with `stored !== "unreadable"`.

## Reuse public building blocks

Choose documented Cloud entry points and services before creating a parallel
mechanism. Public application code must work outside the Cloud monorepo. For app mail, read **Outgoing mail** (`/en/docs/platform/outgoing-mail`), declare `platformPermissions: ["mail:send"]` and send through `mail.send` or `mail.enqueue` for bulk mail from `@k2b/cloud/services`; never configure app-owned SMTP. To show mail across related apps, declare `mail:read` and let the operator grant the apps; your app still authorizes which of its users see it. Strip content image uploads in the owning service with `@k2b/cloud/services/image-metadata`; Files keeps originals. Request a URL that a person, an administrator, or remote content chooses only through `requestPublicHttps` from `@k2b/cloud/services`, never `fetch()`, which reaches internal networks; when operators must reach internal targets, read an explicit operator-controlled allowlist from the app's environment or administrator settings and use `createAllowedNetworkFetch` from `@k2b/cloud/services` for HTTP or resolve through `resolveAllowedNetworkAddresses` for other transports, and never let an ordinary application user widen it. SDK clients that resolve hosts on their own, such as `Bun.S3Client`, never send to a person-chosen endpoint; use them only to sign, then send through `pinnedNetworkLookup`. Use `storage` from `@k2b/cloud` for app documents and public images; read **Object store** (`/en/docs/platform/object-store`). Apps may declare one shared `package` alongside their ID; the default is the app ID. The API confines keys to that package in every bucket, while each entry resolves resource permissions before a service reads, writes, deletes, or presigns. For a bucket the administrator connected, store only its ID through a `storage_bucket` setting and use `storage.bucket(id)`; never store a bucket name.

Prefer the documented K2B foundations before building an application-local
alternative:

- `@k2b/stdlib` for portable TypeScript and browser utilities, and
  `@k2b/stdlib/solid` for owner-local queries, mutations, and interaction
  primitives;
- `@k2b/ssr` with `@k2b/cloud/ssr` for SSR, islands, and navigation;
- `chooseFiles()` from `@k2b/cloud/browser/files` (also as `choose` of `FileDropzone` and `ChatComposer`) and `FileDropTarget` for uploads, and `SaveFilesButton` or `saveFiles()` beside each download;
- `@k2b/sync` for jobs, queues, schedulers, topics, mutexes, and bounded
  distributed coordination, `@k2b/sync/retry` for local retries, and
  `@k2b/cloud/server` for rate limits;
- `@k2b/cloud/workflows` only when work needs a durable, inspectable,
  recoverable process rather than one bounded job.

Import `sql`, `redis`, `lazySync` and `storage` from `@k2b/cloud`; never import `sql` or `redis` values from `bun`. Standard entrypoints initialize clients before app code; separate data processes use `@k2b/cloud/start`. Use `createSql()` and `createRedis()` for owned pools, preserving limits and lifecycle; create them after startup, not while importing a module. Bun 1.4.4 or newer is required. HTTP requests automatically bound pool-connection waits; disconnect cancels only acquisitions waiting at that moment, and later cleanup keeps the timeout. Platform lifecycle helpers detach background work; raw timers and shared promises must use `withoutRequestSql()` from `@k2b/cloud/services` and own their limits and lifecycle. Read **Platform start and connections** (`/en/docs/build/platform-start`).

Declare Sync handles with `lazySync()`, use them after `app.start()`, start
workers in lifecycle startup, and drain them before releasing dependencies. Run periodic and process work through `startRuntimeInterval()`, `createRuntimeTaskTracker()` or `createRuntimeLifecycle()` (`@k2b/cloud/services`), so maintenance „Ruhe“ pauses it without app code; own loops follow `backgroundWork` (**Lifecycle background work**). Renew leases of work already in flight with `startRuntimeHeartbeat()` from the same entry point; stop it in the owning work's `finally` block. Heartbeat writes must ignore finished leases because a renewal already running may settle after `stop()`.
Shared resources need one owner and identical settings. Never declare one per
entity: JetStream reserves each stream's bytes, so per-entity logs share one
topic keyed by `tenantId` with watermark cursors (Topics and live events); collaborative text uses `@k2b/cloud/shared-text` (Shared text documents).

Cloud and every application are equal consumers of `@k2b/ui`. The standalone
SolidJS library remains independent of Cloud and application domains. Apps never set spacing on, around or between v2 parts; use the grouping part and the public checks from `@k2b/ui/v2/testing` (see **Getting started**, `/en/ui/getting-started`).

- Use existing `@k2b/ui` components whenever they express the required
  control, feedback, surface, or layout behavior. A hierarchy of columns (settings areas, list and reader) uses `AppWorkspace.Main level` with the selection in the URL. Drag and drop inside the page uses `DragSource` and `DropTarget`, and every drop also has a menu entry such as "Move to …", the guaranteed path for keyboard and screen reader users. A chosen view, range, segment or filter is a selection (`ViewTabs`, `Tabs`, `SegmentedControl`, `FilterChip`, `FilterToggle`); a filled primary button is only the one main action.
- Do not recreate generic component contracts inside an application. If no
  primitive fits, surface the gap and agree with the application author
  whether to extend `@k2b/ui` or build application-owned UI.
- Custom UI follows the same tokens, semantics, interaction, accessibility, responsive, theme, and state principles. Placeholders and dialogs look the same in every application: an empty detail column keeps the workspace's own "Nothing selected", cleared work shows `Done`, and a dialog sets its own spacing and type (`/en/ui/v2/states-and-notices`, `/en/ui/v2/dialogs-and-overlays`).
  Reusable presentation belongs in the library; applications retain their domain behavior. Check every screen
  against **Styling and accessibility** (`/en/docs/frontend/styling-and-accessibility`).
- Give an application's landing page the shared overview pattern: either a sidebar-first `AppWorkspace`
  (`SidebarItem variant="object"` rows, `AppWorkspace.Main width="content"`, a `PanelHeader size="lg"` with one
  primary action) for many objects, or `AppOverview.Cards` of `LinkCard`s for few; one secondary fact per row or
  card. Inside one container, head its sidebar and phone menu with `AppWorkspace.SidebarSwitcher`. Application chrome tied to the workspace sidebar or levels uses `@container k2b-app-area` queries, not viewport breakpoints.
- Every view prints its complete content via `data-print-region` or the fallback with the app's export hint (`Layout.printHint`).

## Keep server and browser behavior coherent

- Mount `middleware.noTransform()` where another party can repeatedly write chosen text (including container names, backlink titles and display names) next to content they cannot read that is worth guessing (messages, submissions, secrets); names alone are not secrets; see **Response compression** (`/en/docs/build/routing`).
- SSR owns the authorized initial snapshot; Solid islands own only browser interaction. Islands, dialogs, and
  floating windows that cannot render fail alone behind a notice (add no wrappers). Prefer typed Hono clients over raw transport calls.
- Invalidate the canonical read after writes instead of keeping a second client-side domain model. Every action
  answers at once, optimistically or pending; Undo only if the server can reverse it (**Forms, prompts, and feedback**).
- Keep reloadable state in the URL; automatic reloads use `reloadOnce()`, and code only an action needs loads
  in it through `importOnDemand()`. Live updates use `defineLive()` and, in islands, `live.create()` over `liveConnection()`; acknowledge after a covering snapshot.
- Hand islands the route as a path (`requestPath(c)` from `@k2b/cloud/ssr`), never the absolute request URL:
  behind the gateway its origin is the internal upstream, not the browser's.
- Resolve the request locale once. Use `getLocale(c)` on the server and the inherited `@k2b/ui` locale in
  Solid; never keep a process-global locale or thread it through ordinary component props. Format dates and
  numbers with `Format.*`; a formatter without a locale renders English. Applications own localized human
  messages, while stable codes remain locale-independent. Transport final display strings across capabilities
  and widgets, not message keys. Setting presentation inherits the application's base locale; notification
  senders pass locale metadata so `render` and `email` produce final text from the same canonical locale
  without adding locale to the domain payload. Keep product text calm and precise; localizations preserve
  meaning, while code, identifiers, paths, and external labels stay verbatim. Name groups with `groupDisplayName()`
  and principals with `principalLabel()` (`@k2b/cloud/shared`), never IDs. `Layout`, `AdminLayout`, and
  `MinimalLayout` install the SSR locale provider; `MinimalLayout` is an app-styled standalone page with persisted
  locale and theme, no Cloud header or navigation, and a legal and preferences footer. A custom root installs one
  provider itself. Stored items render in the reader's locale; islands ship only the page language's catalogs.
- Pass each page's `Layout` title array; the shell derives the way up from it (**Layout and navigation**).
  Build no back buttons for it; an app with its own header places `PageTrail` there. For resource-specific Assistant context, declare an `assistant` block on the Type and publish its ref through `Layout.context.scope`; read **Assistant at a place** (`/en/docs/ai/assistant-places`) for consent, chat ownership and lifecycle, fixed targets, and checks of current access.
## Ship CLI commands and Assistant Skills with the app
Read **Application CLI modules** (`/en/docs/platform/cli-modules`) and its *Design commands* section before adding `cld` commands.
Declare modules as `defineApp({ cli: { <name>: { module, references } } })`: `module` exports `defineCliCommands()` named
`<name>`, `references` holds agent Markdown with `index.md`. The app image serves both at `/cli/plugins/<name>/` to signed-in
callers `cli.plugins.access` allows; `cld` installs them per profile and writes the references into the agent skill per version. The server authorizes.

Read **Ship Assistant Skills** (`/en/docs/platform/assistant-skills`) first: keep each Skill in `src/skills/<name>/SKILL.md` (+ `references/*.md`), import the files `with { type: "text" }` in `src/skills.ts`, export `SKILLS = [skill({ markdown, references })]` from `@k2b/cloud`, and pass `skills: SKILLS` to `defineApp()`.
Cloud validates Skills at start, updates them by content hash, and offers them only while their app runs and its access rule permits use. Skills grant nothing; never seed or rewrite Skill rows from code.

Request AI through `model: { class: "fast" | "balanced" | "thorough" | "maximum" }`; omitted requests mean balanced, and only empty assignments fall back. Read **Models and providers** and **Structured and background AI** for policy, explicit variant IDs and errors.
## Build and verify one complete slice
For capability changes, read **App capabilities** (`/en/docs/platform/capabilities`), including its machine-composition and design-review guidance. Every resource Action names its `target`; move its main resource ID out of `input`, use `refs` for additional targets, and check child containment in the owning service.
Declare `code: false` when the effect reaches another application. Application-wide Actions and shared foreign-provider contracts follow the exceptions in that guide.
Trace real task paths and consumers before changing contracts; detailed API rules stay in that guide. Cloud records one execution row for every
capability call on every surface; an application writes `context.requestId` into its own audit rows so the two trails
join without sharing payloads. Actions may word themselves with optional, translated `presentation.sentences`
(`approval`, `done`, `rejected`, `notRun`; `{input.path}`, `{data.path}` in `done`); consumers never special-case an app.
Every Type with a page declares a reader that returns the resource's `open` link, a page the caller may open; link resources with `cloudResourceHref`, never a hand-built URL, and check each reader with `assertResourceOpenLink` (*Resource links*). Cloud records every approval as one platform request and repeats the Action's review right before the approved call runs; a changed review asks again, so keep reviews deterministic and carry a revision in the input of Actions on changeable state. Code versions check their mandate and current app policy and review before each Action; a review can only narrow authority. Return `data` for the model and a `view` for the person: results, review details and reader previews use the declarative blocks of **Capability views** (`/en/docs/platform/capability-views`), never HTML or app-drawn approval chrome. Describe unsaved or large proposals completely in `review.view`, with a `Draft` only for fields the Action's input accepts; a link to the current resource is not a snapshot of the proposed change. Keep streams and lists compact and read stored content through Cloud's authorized reader. Apps show and decide their open approvals only through the shared `Approvals` component and `/api/approvals` route, which draw Cloud's one `ApprovalCard`, with no app-owned approval routes, tables, or restyled cards; an editor bridge can only reject `confirm` requests.
For a shared cross-app contract, read `/en/docs/platform/contact-directory` or `/en/docs/platform/file-providers`. To review an application against Cloud's conventions, read **Conventions for Cloud applications** (`/en/docs/conventions`) and follow its audit procedure.

For deployment questions, read **Deployment requirements** in the Docs
collection (`/en/docs/operations/deployment-requirements`) before selecting
services or secrets. Distinguish startup prerequisites from optional feature
dependencies and follow the linked runtime and migration guides for the
deployed version; do not infer feature readiness from container health.

In a repository development environment, refresh only the processes affected
by a source change: restart without a build when source is mounted, rebuild
only when an image-baked input changed, and follow the repository's commands.

Build the smallest end-to-end behavior through its public seam. Avoid
speculative paths, one-off abstractions, and unrelated cleanup. Start with the
fastest relevant check, then verify each affected permission, data,
registration, and SSR/browser boundary. Integration tests gate on `CLOUD_TEST_*`
variables and never touch a database whose name does not end in `_test`. For live-trigger tests, use `installLiveOutbox(db)` from `@k2b/cloud/events/testing` before app migrations (see **Live updates**), instead of copying platform DDL. Before
release, test against the target Cloud version with the production package version. Update the application's docs when observable behavior changes; finish
when code, focused tests, and documentation describe one contract.
