---
name: cloud-dev
description: >
  Server contract for applications on Cloud, the open-source Bun, Hono, and
  SolidJS application platform. Use this skill whenever work touches the
  server side of an application built with @k2b/cloud: declaration, routes,
  services, HTTP API, capabilities, identity and access, data, effects,
  background work, CLI modules, tests, or delivery. Use cloud-ui for pages
  and browser code. Use cloud-cli to operate an installed Cloud.
---

# Cloud application: server contract

MUST, MUST NOT, SHOULD, and MAY have the meaning of RFC 2119. A sentence without one of these words states a fact.

## 1. Scope

- This skill owns the server contract of an application, the terms of section 3, and the documentation sources.
- The `cloud-ui` skill owns pages, browser code, and locale. The `cloud-cli` skill owns the use of `cld`.
- The rules apply to built-in and third-party applications alike. Inside the Cloud monorepo, its `AGENTS.md` applies in addition.

## 2. Sources

- The agent MUST read the documentation before it chooses an implementation. `GET https://cloud.k2b.dev/api/search?q=WORDS` returns the best pages. `GET https://cloud.k2b.dev/api/pages/PATH` with `Accept: text/markdown` returns the page with that `path`; `?section=HEADING` returns one part of it. No key is needed.
- The MCP server `cloud-dev-mcp` at `https://cloud.k2b.dev/_fibel/mcp` serves the same pages. Where it is connected, the agent MAY use `list_collections`, `search_docs`, and `read_doc` instead.
- If neither answers, the agent MUST state that reduced documentation mode is in use and MUST read the exports, types, and tests of the installed packages.
- The contract is the documentation and the public types of the installed `@k2b/cloud` version. A built-in application is an example, not a contract.
- Application code MUST import only the entry points that `/en/docs/reference/api-surface` lists, never package source paths, monorepo aliases, or the package of another application.

## 3. Terms

- **application**: an independently deployed HTTP service. It owns its domain, routes, pages, durable data, image, version, and release.
- **platform**: the shared mechanisms of `@k2b/cloud`: identity, access, routing, registration, and services.
- **Core**: the application that owns sign-in, settings, and the dispatch of capability calls.
- **gateway**: the router that sends each request to the application with the longest registered prefix.
- **Cloud user**: an end user of a running Cloud. **operator**: the party that runs it. **application author**: the party that builds an application.
- **service**: the domain layer of one application. It owns the business rules, the domain invariants, the SQL on domain data, and the order of writes and effects.
- **entry**: code that receives a call from outside the service: an HTTP API handler, an SSR page handler, a capability handler, a job, a workflow step, or a live socket handler.
- **`actor`**: the identity of the caller. **`accessSubject`**: the subject whose grants decide access.
- **`PermissionContext`**: one entry's cache of facts and decisions, including denials, for one authority and one database executor.
- **`Authorized`**: the proof that a particular rule admitted an operation on one canonical resource ID at the requested level.

## 4. Patterns

The exports come from `@k2b/cloud/server`.

- **Service function**: a public resource operation MUST be a named function of its input and the permission context. Shape: `(input: { id: string; ctx: PermissionContext }) => Promise<Result<Item>>`.
- **Result value**: an expected failure MUST leave the service as a `Result` (`ok`, `fail`, `err`, `tryCatch`). Shape: `return item ? ok(item) : fail(err.notFound("Item"))`.
- **Rollback**: a returned `fail()` commits the transaction. After a write inside a transaction, code MUST throw to roll back and MUST map the error to a `Result` outside the transaction.
- **Resource entry**: after route authentication in the application's own router, the entry MUST call `createPermissionContext(auth.getAuthority(c), { signal: c.req.raw.signal })` once and pass the context with the target ID to each public operation. The context applies the credential ceiling. Rules MUST check applicable resource bindings.
- **Check in the service**: the operation MUST choose its minimum (`read`, `write`, or `admin`) and return any failure from `await ctx.require(item, id, minimum)` before a protected read or write. A rename requires `write`. A private reader or writer MUST take the resulting `Authorized` proof and derive the ID with `authorizedId(proof, item, minimum)`.
- **Stateless service module**: `src/service/index.ts` MUST export named functions and the facade object `<name>Service`. It MUST NOT define a class or a default export. Module scope MAY hold clients and bounded caches, never request state, sessions, jobs, locks, or domain records.
- **Plain data**: data that crosses a boundary MUST be a validated plain value.

## 5. Application

- An application MUST declare itself with `defineApp()` and serve requests with one Hono router. `src/index.ts` MUST default-export the server that `await app.start(…)` returns, with any WebSocket handlers.
- An application MUST use `/app/<id>` for signed-in pages, `/api/<id>` for the HTTP API, `/admin/<id>` for administration, and `/public/<id>` for static files. An application with pages, except Core, MUST set `basePath: "/app/<id>"`.
- The declared `routes`, the Hono mounts, the browser client `baseUrl`, and the OpenAPI mount MUST name the same paths. A running process does not prove that a route is ready: the agent MUST request each prefix through the gateway.
- An application SHOULD declare `access`. Cloud applies it before application code and in discovery.
- An application acts for the calling account, or alone through an agent account or a resource API key that a setting stores.
- An application with an HTTP API MUST export `ApiType`, the type of the final composed router, from `src/api/index.ts`.
- An application with capabilities MUST declare them once, in `src/capabilities.ts` with `defineCapabilities()`, and MUST pass them to `app.start({ capabilities })`.
- Files that the server reads at run time MUST be in `src/assets/` and MUST resolve through `appAssetPath()`.

## 6. Service

- Every entry MUST reach domain data and domain effects only through the service.
- A service MUST NOT depend on Hono, its request context, or HTTP parsing.
- Rules and loaders MUST be defined at module scope. Distinct operations such as execution and editing MAY share facts but MUST keep separate rules. For known IDs use `requireMany`, for closed sets of areas use `defineFamily`. There is no automatic batching.
- Each request, job attempt, step, or bounded batch MUST share one context per current `RequestAuthority` and executor. For resource access, each capability handler (review, execution, stream) MUST create its own context from `context.authority` and `context.signal` and reject missing authority. Each event reader projection MUST create its own context. Pass typed callbacks in `entry`.
- A transaction MUST use a fresh context with `{ db: tx }` for its checks and the same transaction for its writes. Proofs MUST stay within the operation. Contexts and proofs MUST NOT come from clients or survive waits, resumes, or changes to grants, owners, or bindings by the operation. Admitted work may finish after revocation.
- A list has no single resource. It MUST take the `accessSubject` and the applicable ceiling and binding, and MUST apply the access predicate, search, filters, sorting, and pagination in SQL. Rows and counts MUST describe the same authorized collection. A system fan-out MUST filter its recipients in one batched query.
- A list order MUST end with a unique tie-breaker. A pagination cursor MUST always advance.
- A grant change MUST lock the authority with `lockAccessMutationAuthority()` before the target, in one transaction, and MUST keep a manager with `ensureManagerRemains()`. A `false` lock and a failed manager check MUST roll the transaction back.
- A service MUST map infrastructure exceptions with `tryCatch()` and an error mapper. It MUST log the private diagnostic separately.
- A public error message MUST NOT contain SQL, constraint names, file paths, tokens, upstream bodies, or stack traces.
- Documentation: `/en/docs/identity/permission-context`, `/en/docs/server/services-and-results`, `/en/docs/server/pagination-and-filtering`, `/en/docs/identity/authorization`.

## 7. Entries and API kinds

Each caller MUST use the kind that this table assigns to it.

| Kind | Callers | Form |
| --- | --- | --- |
| Service call | HTTP handlers, SSR page handlers, capability handlers, jobs, workflow steps, and live handlers of the same application | A direct function call |
| HTTP API | Browser code and the CLI module of the same application, and external HTTP clients | A typed Hono route below `/api/<id>` |
| Capability | Other applications, the Assistant, MCP clients, Code, and generic HTTP and CLI clients, all through Core | A Type (identity), Query (read), Action (change), or Command (interactive intent) |
| App event | Applications that subscribe | A versioned fact, delivered asynchronously |

Every entry:

- A route policy (`auth.requireRole("authenticated")`, `auth.requireUser()`) admits the caller. Neither it nor navigation visibility, UI visibility, or a page context reference authorizes a resource.
- An entry with application authority has no `accessSubject` with grants. It MUST NOT invent a user or a credential.
- API middleware does not run for the service call of an SSR page handler.

HTTP API:

- Browser code and CLI commands MUST NOT contain domain rules or permission checks.
- A handler MUST validate every request value with `v()` before it calls the service.
- A handler MUST convert the `Result` with `respond()` or `respondMessage()`, not with `c.json()`. It MUST NOT define a separate response type.
- An API MUST mount middleware before routes and MUST mount `rateLimit()`. OpenAPI metadata MUST match the mounts, policies, statuses, and bodies.
- GET, HEAD, and OPTIONS handlers MUST be read-only. For an OAuth caller, every other method requires the scope `write` or `admin`. A concrete read-only POST route MAY put `auth.readOnly` first in its handlers and then requires `read` or `admin` for OAuth.
- A cookie-authenticated mutation or WebSocket upgrade MUST come from the public Cloud origin, including on `access.publicRoutes`. A route in `sessionlessRoutes` receives no Cloud session and MUST validate its own credentials.
- A handler that answers `401` MUST do so before it changes anything. A client can send the request again after it renewed the session.
- A route MUST address a resource by its one canonical public ID. The same ID MUST appear on every public surface.
- A handler MUST pass `c.req.raw.signal` to costly work.
- A handler that answers after more than 10 seconds MUST raise the idle timeout with `setRequestTimeout()` (maximum 240 seconds) and MUST restore it in `finally`. Longer work MUST stream or run as a job.
- Documentation: `/en/docs/server/http`, `/en/docs/identity/route-policies`, `/en/docs/reference/route-conventions`.

Capability:

- An application MUST publish a capability only for a stable, bounded operation that more than one machine client uses. It MUST NOT mirror the HTTP API.
- Server code MUST call another application through Core: `context.query()` in a capability handler, `invokeCapabilityWithDataSchema()` from `@k2b/cloud/capabilities/server` elsewhere.
- `context.query()` is read-only, serves one dependency, and is absent with application authority. A handler MUST guard it and MUST fail closed.
- Server code MUST send an interactive credential only to Core. It MUST NOT forward a cookie, an OAuth token, or an API key to another application.
- A consumer MUST NOT import the source or data types of a provider. It MUST keep a local projection that accepts unknown fields.
- Every resource Action MUST name its `target`. `refs` name additional targets and grant nothing. The service MUST authorize every affected resource at review and at execution.
- An Action that deletes or sends MUST ask for every call. It MUST NOT declare `approval` or a silent policy. A remembered approval, `chat: "automatic"`, or a submitted form never replaces that decision.
- A `destructive` or `openWorld` Action MUST declare `review()` and `idempotency: "required"`. An Action whose effect reaches another application MUST declare `code: false`.
- A handler MUST return `data`. A `view` is optional and MUST consist of declarative blocks, never HTML.
- Documentation: `/en/docs/platform/capabilities`, `/en/docs/platform/capability-views`, `/en/docs/platform/app-events`.

## 8. Identity and access

- Code MUST use `actor` for identity, audit, and credential limits, and `accessSubject` for grants.
- Credential scopes only lower grants. A Code invocation takes its ceiling from its verified mandate and needs the grant of that exact account.
- Durable background work that calls another application MUST store one revocable mandate per workload, never a session or a personal API key.
- A call that the application itself pays, without a Cloud user, MUST declare `platformPermissions` and MUST use `appCaller()`. This grants no resource access.
- A route for public visitors MUST limit requests with `rateLimit({ keyBy: "ip" })` and `clientIp(c)`.
- Documentation: `/en/docs/identity/access-model`, `/en/docs/identity/background-mandates`.

## 9. Data and effects

- Domain records MUST live in the Postgres schema of the application.
- Product configuration MUST live in Cloud settings, one fixed credential in a `secret` setting. Environment variables hold infrastructure configuration only.
- Credentials that grow with Cloud users or resources MUST live in an encrypted application table. Secret values MUST NOT reach the browser or the logs.
- Queues, topics, schedules, and locks MUST use NATS JetStream through `@k2b/sync`. Caches and rate limits MUST use Valkey and MUST be bounded.
- Code MUST import `sql`, `redis`, `lazySync`, and `storage` from `@k2b/cloud`, never `sql` or `redis` from `bun`. Documents and public images MUST use `storage`.
- Code MUST check the permission before every storage operation, also before it presigns a URL.
- A service that stores a content image MUST strip the metadata with `stripImageMetadata()` from `@k2b/cloud/services/image-metadata`. It strips JPEG, PNG, WebP, and GIF. Other formats, Files originals, and Mail attachments keep their bytes.
- A schema migration MUST be short and repeatable, MUST run in lifecycle setup, and MUST NOT change platform-owned tables. A data-sized migration MUST run outside startup in bounded, resumable batches.
- A write with related statements MUST run in one transaction. Every helper that takes part MUST receive the transaction.
- Domain state MUST commit before any effect. An effect that has to survive a crash MUST be an outbox row in the same transaction (`createPgOutbox` from `@k2b/cloud/services/outbox`, `defineLive` from `@k2b/cloud/events`).
- A retryable effect MUST carry a stable key. An effect with an unclear outcome MUST be reconciled, not repeated.
- Every input size, page, batch, queue, buffer, concurrency, retry count, and loop MUST have a limit, derived from a public contract or an operational budget.
- Documentation: `/en/docs/data`, `/en/docs/data/migrations-and-transactions`, `/en/docs/platform/settings`, `/en/docs/platform/notifications`.

## 10. Background work and live updates

- Sync handles MUST be declared with `lazySync()`, used after `app.start()`, started in lifecycle startup, and drained before dependencies are released.
- Periodic and process work MUST start with `startRuntimeInterval()`, `createRuntimeTaskTracker()`, or `createRuntimeLifecycle()` from `@k2b/cloud/services`. An own loop MUST follow `backgroundWork`. Work with a lease MUST renew it with `startRuntimeHeartbeat()` and MUST stop the heartbeat in `finally`. The renewal write MUST have a limit and MUST ignore a finished lease.
- Work MUST be one job from `@k2b/sync` by default, with a validated payload. `@k2b/cloud/workflows` is only for a durable, inspectable, recoverable process.
- A log MUST use one topic per kind, with the entity ID as `tenantId`. After a topic retention gap, a consumer MUST reload an authorized snapshot.
- Live updates MUST use `defineLive()`. Collaborative text MUST use `@k2b/cloud/shared-text` and MUST save lazily in batches. Code MUST NOT add a second socket, presence, or document path.
- A page handler MUST read the live `cursor()` before it loads the authorized snapshot. The live cursor is not a pagination cursor.
- A live path MUST check access when the socket opens and when access changes, and MUST fan out over NATS.
- A live path MUST NOT run SQL, take a row lock, or load a stored document per message, keystroke, or delivery.
- Documentation: `/en/docs/automation`, `/en/docs/automation/live-updates`, `/en/docs/automation/lifecycle-background-work`.

## 11. Platform services

- Outgoing mail MUST use `mail.send` or `mail.enqueue` from `@k2b/cloud/services` with `platformPermissions: ["mail:send"]`, never application-owned SMTP.
- A request to a public URL that a Cloud user, an administrator, or remote content chooses MUST use `requestPublicHttps()` from `@k2b/cloud/services`, never `fetch()`.
- A request to an internal target MUST use an operator-controlled allowlist: `createAllowedNetworkFetch()` for HTTP, `resolveAllowedNetworkAddresses()` for other protocols. A Cloud user MUST NOT be able to widen it.
- For AI work, the agent MUST read `/en/docs/ai/structured-and-background-ai`, `/en/docs/ai/chat-turns-and-recovery`, and `/en/docs/ai/usage-and-feedback` before changing execution or accounting. Use the supported Cloud entry points so inference retains central accounting and recovery.
- An AI call SHOULD name a model class: `fast`, `balanced`, `thorough`, or `maximum`. Without a model, Cloud uses `balanced`. Source code MUST NOT fix a model of the operator.

## 12. CLI modules and Assistant Skills

- An application MAY declare CLI modules: `defineApp({ cli: { <name>: { module, references } } })`, with relative paths and an `index.md` in `references`. The module MUST `export default defineCliCommands({ name, … })` from `@k2b/cloud/cli` with that `<name>`.
- A command MUST support text, JSON, and JSONL output and MUST follow `/en/docs/platform/cli-modules`.
- An application MAY declare Assistant Skills (`/en/docs/platform/assistant-skills`): `defineApp({ skills })` with `skill({ markdown, references })` from `@k2b/cloud`. A Skill grants no permission.

## 13. Verification

- A test MUST cover a denied subject at every entry that the change touches.
- An integration test MUST gate on `CLOUD_TEST_*` variables and MUST use a database whose name ends in `_test`.
- Deployment follows `/en/docs/operations/deployment-requirements`. A review follows `/en/docs/conventions`.
- The documentation of the application MUST change when observable behavior changes.
