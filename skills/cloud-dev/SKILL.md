---
name: cloud-dev
description: >
  Build applications with @k2b/cloud. Use this skill for routes, services,
  HTTP APIs, capabilities, permissions, storage, background work, CLI modules,
  tests and delivery.
---

# Build a Cloud application

## 1. Scope

Use the same contract for built-in and third-party applications. Follow `cloud-ui` for pages and browser code and `cloud-cli` for operations. In the monorepo also follow `AGENTS.md`.
MUST, MUST NOT, SHOULD and MAY have their RFC 2119 meanings.

## 2. Sources

- Before implementation, search `https://cloud.k2b.dev/api/search?q=WORDS`. Read relevant pages at `https://cloud.k2b.dev/api/pages/PATH` with `Accept: text/markdown`. Use the returned path without its leading slash.
- Alternatively use `list_collections`, `search_docs` and `read_doc` on `cloud-dev-mcp` at `https://cloud.k2b.dev/_fibel/mcp`.
- If both fail, report reduced documentation mode. Inspect installed exports, types and available tests. Check examples against the installed version.
- Use only documented public entries. Check `/en/docs/reference/api-surface` and package exports. Never import source paths, workspace aliases or another application's implementation.
- Read `/en/docs/conventions/code-and-server` and `/en/docs/conventions/access-and-data`. Import Bun built-ins statically. Keep identifiers and object keys ASCII. Avoid runtime cycles and dynamic imports of statically used barrels.

## 3. Terms

- An **application** owns its domain, routes, data, image and releases.
- The **platform** supplies shared mechanisms through `@k2b/cloud`.
- **Core** handles sign-in, settings and capability dispatch.
- The **gateway** routes Cloud paths by longest matching registered prefix.
- An **application author** builds an application. An **operator** runs Cloud. A **Cloud user** uses it.
- A **service** owns business rules, domain SQL and the order of writes and effects.
- An **entry** calls a service from HTTP, SSR, a capability, job, workflow step or live socket.
- **`actor`** identifies the caller for audit and credential limits. **`accessSubject`** determines whose grants apply.
- A **`PermissionContext`** caches facts and decisions, including denials, for one authority and executor.
- An **`Authorized`** proof binds a rule, canonical ID and level.

## 4. Resource access and results

- In the C+ model, services pass resolved access explicitly to resource readers and writers. Cloud never bundles checks automatically.
- After authentication inside the application router, call `createPermissionContext(auth.getAuthority(c), { signal: c.req.raw.signal })` from `@k2b/cloud/server`. Add `app: id` for application scopes. The context applies the credential ceiling.
- Pass the context and canonical target ID to the public operation. It chooses the rule and minimum. For a rename, use `const access = await ctx.require(item, id, "write")` and `if (!access.ok) return access`.
- Pass `access.data` as an `Authorized` proof to the private writer. Derive its only target with `authorizedId(proof, item, "write")`. Never trust a client proof or a second ID.
- Services return `Result<T>` from `@k2b/stdlib`. Use `ok(item)` or `fail(err.badInput({ key: "invalidTitle" }))`. Define the key in the application catalog. Augment `ErrorCatalog` with its `params` type or `void`.
- Translate errors in the request locale before `respond()`. By default it sends the message, code and optional retry flag. Keep codes stable. Use full conflict sentences. See `/en/docs/build/internationalization`.
- Returning `fail()` does not roll back SQL. Throw inside the transaction to undo writes. Map the exception to a failure outside it.
- Validate plain data at each boundary. Never store request state, sessions, jobs, locks or domain records in module globals.

## 5. Application

- Declare the application with `defineApp()` from `@k2b/cloud`. Compose one Hono router. In `src/index.ts`, default-export the result of `await app.start({ fetch: router.fetch, … })` with any WebSocket handlers.
- Declare only served prefixes. Use `/app/<id>` for signed-in pages, `/api/<id>` for JSON, `/admin/<id>` for administration and `/public/<id>` for assets. Give anonymous pages a separate prefix.
- For application pages set `basePath: "/app/<id>"`. Include `/public/<id>` for the stylesheet and favicon. Keep runtime assets under `src/assets/` and resolve them with `appAssetPath()` from `@k2b/cloud/server`.
- Match `routes`, Hono mounts, browser `baseUrl` and OpenAPI. Verify each declared prefix through the gateway. Declare `access` for admission and discovery. See `/en/docs/identity/app-access`.
- In `src/service/index.ts`, export named functions and a `<name>Service` object. Avoid classes and default exports. Re-export the object as `service` from `src/index.ts`.
- Export the final router type as `ApiType` from `src/api/index.ts`. Re-export it with `export type { ApiType } from "./api"` in `src/index.ts`.
- Declare capabilities once with `defineCapabilities()` from `@k2b/cloud` in `src/capabilities.ts`. Import them in `src/index.ts` and pass them to `app.start({ capabilities: inventoryCapabilities, … })`.
- To offer service accounts and API keys for an object, declare `serviceAccounts` at its type. Do not build routes for keys. In the transaction that deletes the object, call `resourceEnded(tx, { type, id })` from `@k2b/cloud`, and `resourceRestored()` when it comes back. Put `busyOnLockConflict()` from `@k2b/cloud` around every transaction that locks the object. Test that its accounts are gone. If the application created keys with `createResourceApiToken()` before, call `takeOverServiceAccounts()` from `@k2b/cloud` in `lifecycle.setup`. At least ten minutes after the container is ready it asks `objects` again, possibly several times, and deletes the accounts from before the changeover of every object that is missing then too. So `objects` must throw if it cannot know the answer, must have no effect of its own, and must also find objects by their ID of today if keys were created under the old type with it. If several types had the same old `type`, take all of them over in the same start. See `/en/docs/identity/resource-api-keys`.
- Write capability titles and descriptions for people, see `/en/docs/platform/capability-presentation#write-titles-and-descriptions-for-people`.
- Translate capability titles, descriptions, search tags and widget settings and choices in each shipped locale. Keep built-in manifests at least 24 KiB below the 400 KiB limit.
- Built-in `i18n.define()` catalogs need `baseLocale: "en"` and complete inline English and German messages. See `/en/docs/conventions/text-and-help`.

## 6. Service

- All entries use the same domain service. Keep Hono and HTTP parsing outside it. Never rely on browser or CLI checks for authorization.
- Define loaders and uniquely named rules at module scope. Share facts across distinct rules for execution and editing. Check exact application, resource type and ID for bound credentials. `grantRule` denies them without a matching `binding`.
- Share one context per authority and executor within a request, job attempt, step or bounded batch. Use `requireMany` for known IDs and `defineFamily` for closed sets. Separate first checks do not batch.
- Review, execution and stream handlers each build a fresh context from `context.authority` and `context.signal`. Reject missing request authority for resource access. Pass typed callbacks in `entry`. Create a context per event reader projection.
- After locking, recheck with a fresh context using `{ db: tx }`. Discard proofs and contexts after changes to grants, ownership or bindings and across waits or resumes. Admitted work can finish after revocation.
- For grant changes use READ COMMITTED. Call `lockAccessMutationAuthority()` with the subject and recipient principal or access ID before locking the target. Recheck management rights and call `ensureManagerRemains()`. Roll back on a false lock result or failed check.
- Apply subject, ceiling, binding, search, filters, order and pagination in SQL. Use the same authorization predicate for counts. `buildAccessPrincipalCondition()` requires `permission` in its `columns`. Pass the column, and read the level only with `buildAccessPrincipalPermission()`, never from the entry. Pass `null` only where nothing can be public or the query refuses machine accounts. Batch recipient checks. Deduplicate reachable groups by ID.
- Bound lists, pickers, nested results and response bytes. HTTP `PaginationQuerySchema` defaults to 20 and limits `per_page` to 100. The stdlib `paginate()` caps `perPage` at 1000. End ordering with a unique key. Match cursor types and order. Always advance.
- Escape literal LIKE searches with `escapeLikePattern` from `@k2b/cloud/services`. Cast serialized JSON parameters through `::text::jsonb`.
- Map infrastructure exceptions with `tryCatch()` and an error mapper. Log private diagnostics separately. Keep SQL, constraint names, paths, credentials, cookies, upstream bodies and stacks out of public errors.
- See `/en/docs/identity/permission-context`, `/en/docs/server/services-and-results`, `/en/docs/server/pagination-and-filtering` and `/en/docs/identity/authorization`.

## 7. Entries and API kinds

| Caller | Boundary |
| --- | --- |
| Same application entry | Direct service call |
| Browser, application CLI or HTTP client | Typed Hono route under `/api/<id>` |
| Other applications and machine clients | Capabilities through Core. Types identify resources, Queries read, Actions change and Commands express interactive intent. |
| Subscriber | Versioned asynchronous app event |

### SSR and navigation

- SSR calls the service directly. API middleware does not run. Send the authorized result, including empty and failed reads, as initial data. Hydrate without a loader or a second read. Retry failures explicitly.
- Pass `requestPath(c)` from `@k2b/cloud/ssr` to islands. The upstream origin is private. Shell swaps default to off. Set `pageSwap: true` for eligible application pages or supply a nonempty array of absolute path prefixes without trailing slashes. A `:name` segment matches one path segment. Installable pages are excluded.
- Use one navigation path from `@k2b/ssr/nav`. Use `createNavigation` for URL state, `swapPage` for page changes, `linkClick` for eligible clicks and `protectUnsavedInput` for drafts. Preserve native link targets and downloads.
- Never build a `pushState` router or force a full load within the application. Test direct entry, reload, Back, Forward and cancelled navigation. See `/en/docs/frontend/url-state-and-navigation` and `/en/docs/conventions/frontend`.

### HTTP API

- Use `auth.requireRole("authenticated")` for authenticated identities. Add `auth.requireUser()` when a user is required. Neither admission nor visible navigation grants resource access.
- Mount middleware including `.use(rateLimit())` before routes. Validate request values with `v()`. Match OpenAPI policies, statuses and bodies to actual behavior.
- Import `rateLimit` and `respond` from `@k2b/cloud/server`. Use `respond()` for direct JSON routes. Use `respondMessage()` for a void result with a message. Avoid manual envelopes and duplicate types.
- Keep GET, HEAD and OPTIONS read-only. Mutations need OAuth `write` or `admin`. The guard also checks API key ceilings.
- For a read-only POST, put `auth.readOnly` first on the concrete route. It needs OAuth `read` or `admin`. Wrap safe intervening middleware with `auth.readOnlyMiddleware()`.
- Cookie mutations and WebSocket upgrades require the public Cloud origin even on `access.publicRoutes`. Authenticate `sessionlessRoutes` independently.
- Return `401` only before changes. Clients can renew and replay.
- Use one canonical public ID across all surfaces. Pass `c.req.raw.signal` to costly work.
- For more than 10 idle seconds use `setRequestTimeout(c, seconds)` up to 240. Restore `REQUEST_IDLE_TIMEOUT_SECONDS` in `finally`. Stream longer work with a deadline or use a job.
- See `/en/docs/server/http`, `/en/docs/identity/route-policies` and `/en/docs/reference/route-conventions`.

### Capabilities

- Keep features independent of other applications. Discover providers by contract. Never branch on application IDs or call another application's private routes. Use observed registry views such as `listApps()` instead of raw handles.
- Publish a capability only for a stable, bounded operation useful to more than one machine client. Keep endpoint-specific operations in HTTP. Do not mirror the HTTP API. Keep changes additive. Accept unknown fields in local projections. Never import provider types.
- Invoke through Core with `invokeCapabilityWithDataSchema()` from `@k2b/cloud/capabilities/server`. Send interactive credentials only to Core.
- Refuse a caller that is not a person with status 400 and code `ONLY_FOR_PEOPLE`, never 403 or 404: those read as a missing grant.
- Inside a handler guard `context.query` and fail closed. It allows one child Query, one hop and no retry. Application authority has no resource grants. Never invent a user.
- `context.query` is absent under application authority.
- Record `context.requestId` for audit. Persist and show `context.via` for visible content changes. Never authorize by origin. Declare `openWorld` on Queries.
- Name the `target` of each resource Action. Additional `refs` grant nothing. Authorize every affected resource at review and execution.
- Destructive or open-world Actions require `review()` and `idempotency: "required"`. Set `code: false` for effects in another application.
- An Action that deletes or sends asks for every call. No `approval`, silent policy, remembered approval or submitted form replaces that. Only a person who manages an agent MAY allow that agent to do it alone.
- Declare `unattended: false` for an Action that an agent MUST NOT do. No setting changes that.
- Declare `changes_access` when somebody can see or change something afterwards and could not before, or the other way round: a grant, an assignment, a move to a place with other readers, a public link that starts or ends. New content where others already read, deleting, and restoring to the old place do not count. Cloud cannot see it. Use `policy` if every call does it. Otherwise compare the readers in `review()`, and return it before every other reason. Ask when unsure. An agent then always asks. In this repository, add each Action to `scripts/checks/capability-access-changes/actions.ts`.
- Return `data` for Queries and Actions. Optional views use declarative blocks. See `/en/docs/platform/capabilities`, `/en/docs/platform/capability-invocation`, `/en/docs/platform/capability-views` and `/en/docs/platform/app-events`.

## 8. Identity and access

- Never ask for the kind of a service account, because the kinds are going away. Take `account`, `person` and `credential` from `auth.getCaller(c)` or `requestCaller(authority)`. The `binding` of a grant rule decides whether the account of an object may use other objects: to keep it at its own, compare `objectOfAccount(authority)`. For an account itself, read `owner` and `access`. An account of a person with rights of its own needs `resourceAccess` and, as `requestedBy`, the `accessSubject` of the request in `createAccess()` and `renewAccess()`, because only its owner adds it. It needs `renewAccess()` when its entry rests, and lists that show `atRest`.
- Match principals by kind and ID. Include machine principals by default. Require a user-backed resource administrator for resource key management. Verify the binding.
- For independent resource access use a service account of the organization or a resource key in a secret setting. Run background work with its owner's current permissions.
- Credential scopes only lower grants. A Code invocation takes its ceiling from its verified mandate and needs the grant of that exact account.
- For durable cross-application work, store a revocable mandate and current revision per workload. Pause and revoke with the workload. Never persist a session or personal key for it.
- For supported application-funded calls declare `platformPermissions` and use `appCaller()` from `@k2b/cloud/capabilities/server`. This grants no resource access.
- Rate-limit public visitors with `rateLimit({ keyBy: "ip" })`. Use `clientIp(c)` for their address.
- See `/en/docs/identity/access-model` and `/en/docs/identity/background-mandates`.

## 9. Data and effects

- Store domain records in the application's Postgres schema. Use the platform clients `sql`, `redis`, `lazySync` and `storage` from `@k2b/cloud`. Never import SQL or Redis clients from Bun.
- Use environment variables, with a typed definition, only for values a process needs before it can read settings from the database. Use Cloud settings for everything else an operator configures. Each administrator setting needs a CLI command using its owning setter. Invalidate changed settings after commit.
- Put fixed credentials in `secret` settings. Encrypt growing credential collections in application tables. Keep secrets out of browsers and logs.
- Use NATS JetStream via `@k2b/sync` for queues, topics, schedules and distributed locks. Use Valkey for bounded caches and rate limits.
- Store files and public images in object storage through `storage`. Authorize each operation, including presigning.
- Apply `stripImageMetadata()` from `@k2b/cloud/services/image-metadata` to content images (JPEG, PNG, WebP, GIF). Preserve original files and mail attachments.
- Keep setup migrations short, additive and repeatable. Use `addColumns`, `createIndexes`, `replaceTrigger` and `withTableLock` from `@k2b/cloud/services/migration-ddl`. Leave platform tables alone. Backfill in bounded resumable batches outside startup.
- Create required constraints before use. After migration start optional concurrent indexes with `buildConcurrentIndexesInBackground` from `@k2b/cloud/services/concurrent-index`. Never await them at startup.
- Use one transaction for related writes. Pass it to every helper, including policy and settings reads. Never borrow another pool connection inside it.
- Commit before effects. Record durable effects in the transaction with an outbox. Use `createPgOutbox` from `@k2b/cloud/services/outbox` or publish through `defineLive` from `@k2b/cloud/events`.
- Use stable retry keys. Reconcile uncertain outcomes before retrying. Keep a committed write separate from a failed follow-up read.
- Bound input, queues, buffers, batches, concurrency, retries and loops by contract or operational budget. Define cancellation and overload behavior.
- See `/en/docs/data`, `/en/docs/data/migrations-and-transactions`, `/en/docs/platform/settings` and `/en/docs/platform/notifications`.

## 10. Background work and live updates

- Declare handles at module scope with `const jobs = lazySync(sync => sync.job({ id: "jobs" }))`. Call `jobs()` only after `app.start()` has connected NATS, in `lifecycle.start` or a request handler. Calling the getter during module initialization throws. Await request dependencies' `ready()` in `lifecycle.start`. Drain workers in `lifecycle.stop` before releasing dependencies. For a shared Sync resource use identical settings and one fixed owner across applications, such as `owner: "cloud"`.
- Use `startRuntimeInterval`, `createRuntimeTaskTracker` or `createRuntimeLifecycle` from `@k2b/cloud/services`. Custom loops follow `backgroundWork.onChange()`. Detach shared SQL work from requests with `withoutRequestSql`.
- Renew leases throughout long stages with `startRuntimeHeartbeat()`. Bound renewal writes, ignore finished leases and stop in `finally`.
- Prefer one `@k2b/sync` job with a validated payload. Reserve `@k2b/cloud/workflows` for durable processes needing inspection and recovery.
- Use one topic per log kind and the entity ID as `tenantId`. Reload an authorized snapshot after a retention gap.
- Use `defineLive()` for live updates. Mount its routes once at `/api/<id>/live`. For collaborative text use `@k2b/cloud/shared-text`. Save lazily in batches. Never duplicate sockets, presence or document paths.
- Read the live `cursor()` before loading the authorized snapshot. Follow with `live.create` from `@k2b/cloud/browser/live`. Await covering reads before advancing. On access loss clear stale data and counts.
- Check access at socket open and on access changes. Fan out over NATS. Never query SQL, lock rows or load documents per message, keystroke or delivery.
- See `/en/docs/automation/topics-and-live-events`, `/en/docs/automation/live-updates` and `/en/docs/automation/lifecycle-background-work`.

## 11. Platform services

- Declare `platformPermissions: ["mail:send"]`. Use `mail.send` or `mail.enqueue` from `@k2b/cloud/services` for outgoing mail.
- Never send mail inside a database transaction. Save the intent in the domain transaction, commit, then send with a stable `key`. Limit the call with `acceptWithinMs`. On `error.acceptance: "unknown"` repeat it with the same `key`, never a new one. See `/en/docs/platform/outgoing-mail`.
- Use `requestPublicHttps()` from `@k2b/cloud/services` for public URLs chosen by people or remote content. Bound bytes and time. Use the network guard for other transports.
- For internal targets enforce an operator allowlist with `createAllowedNetworkFetch()` for HTTP or `resolveAllowedNetworkAddresses()` for other protocols.
- Use Cloud AI for accounting and recovery. First read `/en/docs/ai/structured-and-background-ai`, `/en/docs/ai/chat-turns-and-recovery` and `/en/docs/ai/usage-and-feedback`.
- Prefer `model: { class: "fast" }`, `balanced`, `thorough` or `maximum` as appropriate. Structured calls default to `balanced`. Leave model assignments to the operator.

## 12. CLI modules and Assistant Skills

- For a CLI module declare `cli: { inventory: { module, references } }` with relative paths and a reference `index.md`. Import `defineCliCommands` from `@k2b/cloud/cli` and export `defineCliCommands({ name: "inventory", … })` as default.
- Support text, JSON and JSONL with `printRows` or `printStructured` plus text output. Send progress and warnings to stderr. See `/en/docs/platform/cli-modules`.
- Declare `skills: [skill({ markdown, references })]` with `skill` from `@k2b/cloud`. Skills grant no permissions. See `/en/docs/platform/assistant-skills`.

## 13. Verification

- Test denial and swapped targets at each entry. Pin SQL counts for full batches. Test upgrades from existing data and queued work.
- Built-in integration tests use `CLOUD_TEST_*` gates and dedicated databases ending in `_test`. See `/en/docs/contributing/testing` and `/en/docs/conventions/cli-tests-release`.
- Read `/en/docs/operations/deployment-requirements` for delivery and `/en/docs/conventions` for review. Update documentation with observable behavior.
