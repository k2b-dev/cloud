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
- The `cloud-ui` skill owns pages, browser code, and locale. The `cloud-cli` skill owns the use of `cld` and the command shape.
- The rules apply to built-in and third-party applications alike. Inside the Cloud monorepo, its `AGENTS.md` applies in addition.

## 2. Sources

- The agent MUST read the documentation through the MCP server `cloud-dev-mcp`: `list_collections`, then `search_docs`, then `read_doc`.
- If the server is absent, the agent MUST ask the application author to configure `cloud-dev-mcp` with `https://cloud.k2b.dev/_fibel/mcp` and to restart the agent session.
- If the server cannot connect, the agent MUST state that reduced documentation mode is in use and MUST read the public documentation, exports, types, and tests.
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
- **`actor`**: the identity of the caller, for audit and credential limits. **`accessSubject`**: the subject whose grants decide access.
- **`PermissionSet`**: a branded, read-only snapshot of permission levels on named resources, valid for one request, run, or batch.

## 4. Patterns

Each pattern has one canonical form. The exports come from `@k2b/cloud/server`.

- **Service function**: a service operation MUST be a named function of its input and the permission context. Exports: `PermissionSet`, `requirePermission`. Shape: `(input: { id: string; permissions: PermissionSet<"item"> }) => Promise<Result<Item>>`.
- **Result value**: a service MUST return an expected failure as a `Result` value and MUST NOT throw it. Exports: `Result`, `ok`, `fail`, `err`, `tryCatch`. Shape: `return item ? ok(item) : fail(err.notFound("Item"))`.
- **Entry**: an entry MUST resolve the `PermissionSet` once, MUST pass it to the service, and MUST convert the result. Exports: `resolvePermissionSet`, `v`, `respond`. Shape: `respond(c, readItem({ id, permissions }))`.
- **Stateless module**: a module MUST export named functions. It MUST NOT define a class or mutable module-level state.
- **Module scope**: it MAY hold clients and bounded caches. It MUST NOT hold request state, sessions, jobs, locks, or domain records.
- **Plain data**: data that crosses a boundary MUST be a validated plain value.

## 5. Application

- An application MUST declare itself with `defineApp()`, serve requests with one Hono router, and register with `app.start()`.
- An application MUST use `/app/<id>` for pages, `/api/<id>` for the HTTP API, `/admin/<id>` for administration, and `/public/<id>` for static files.
- The declared `routes`, the Hono mounts, the browser client `baseUrl`, and the OpenAPI mount MUST name the same paths.
- A running process does not prove that a route is ready. The agent MUST request each prefix through the gateway.
- An application SHOULD declare `access`. Cloud applies it before application code and in discovery.
- An application has no permissions of its own on resources. It acts for the calling account, or alone through an agent account or a resource API key that a setting stores.
- `src/index.ts` MUST start the application. `src/service/index.ts` MUST export the facade object `<name>Service`. `src/api/index.ts` MUST export `ApiType`, the type of the final composed router.
- `src/capabilities.ts` MUST hold the one `defineCapabilities()` declaration, `src/skills.ts` the Assistant Skills, and `src/migrate.ts` the schema migrations.
- Files that the server reads at run time MUST be in `src/assets/` and MUST resolve through `appAssetPath()`.

## 6. Service

- Every entry MUST reach domain data and domain effects only through the service.
- A service MUST NOT depend on Hono, a request context, or HTTP parsing.
- An operation on one protected resource MUST check the level with `requirePermission()`, without SQL.
- A service MUST NOT resolve grants, build a `PermissionSet` from a user ID, or accept one from client or queued input.
- A list operation MUST take the `accessSubject` and MUST apply the access predicate, search, filters, sorting, and pagination in SQL. Rows and counts MUST describe the same authorized collection.
- A list order MUST end with a unique tie-breaker. A pagination cursor MUST always advance.
- A service MUST map infrastructure exceptions with `tryCatch()` and an error mapper. It MUST log the private diagnostic separately.
- A public error message MUST NOT contain SQL, constraint names, file paths, tokens, upstream bodies, or stack traces.
- Documentation: `/en/docs/server/services-and-results`, `/en/docs/server/pagination-and-filtering`.

## 7. Entries and API kinds

| Kind | Callers | Form |
| --- | --- | --- |
| Service call | SSR page handlers, capability handlers, jobs, workflow steps, and live handlers of the same application | A direct function call |
| HTTP API | Browser code and the CLI module of the same application, and external HTTP clients | A typed Hono route below `/api/<id>` |
| Capability | Other applications, the Assistant, MCP clients, Code, and generic HTTP and CLI clients | A Type, Query, Action, or Command that Core dispatches |
| App event | Applications that subscribe | A versioned fact, delivered asynchronously |

Every entry:

- A route policy (`auth.requireRole()`, `auth.requireUser()`) admits the caller. It does not authorize a resource.
- An entry MUST resolve the `PermissionSet` again for each request, each job or workflow run, and each batch of a long run. It MUST NOT change, persist, or cache the set.
- Navigation visibility, UI visibility, and page context references MUST NOT count as authorization.
- An SSR page handler MUST call the service directly, not the HTTP API. API middleware does not run for that call.

HTTP API:

- Browser code and CLI commands MUST use the HTTP API. They MUST NOT contain domain rules or permission checks.
- A handler MUST validate every request value with `v()` before it calls the service.
- A handler MUST convert the `Result` with `respond()` or `respondMessage()`, not with `c.json()`. It MUST NOT define a separate response type.
- An API MUST mount middleware before routes and MUST mount `rateLimit()`. OpenAPI metadata MUST match the mounts, policies, statuses, and bodies.
- GET, HEAD, and OPTIONS handlers MUST be read-only. A read-only POST route MUST put `auth.readOnly` first in its handlers.
- A cookie-authorized mutation requires the canonical public Origin. A route in `sessionlessRoutes` MUST validate its own credentials and MUST NOT act on a Cloud session.
- A route MUST address a resource by its one canonical public ID. The same ID MUST appear on every public surface.
- A handler MUST pass `c.req.raw.signal` to costly work.
- A handler that answers after more than 10 seconds MUST raise the idle timeout with `setRequestTimeout()` (maximum 240 seconds) and MUST restore it in `finally`. Longer work MUST stream or run as a job.
- Documentation: `/en/docs/server/http`, `/en/docs/identity/route-policies`, `/en/docs/reference/route-conventions`.

Capability:

- An application MUST publish a capability only for a stable, bounded operation that more than one machine client uses. It MUST NOT mirror the HTTP API.
- Server code MUST call another application through the capability client: `context.query()` in a capability handler, `invokeCapabilityWithDataSchema()` from `@k2b/cloud/capabilities/server` elsewhere.
- Server code MUST send an interactive credential only to Core. It MUST NOT forward a cookie, an OAuth token, or an API key to another application.
- A consumer MUST NOT import the source or data types of a provider. It MUST keep a local projection that accepts unknown fields.
- Every resource Action MUST name its `target`. A `destructive` or `openWorld` Action MUST declare `review()` and `idempotency: "required"`.
- A handler MUST return `data` for the model and a `view` of declarative blocks for the Cloud user, never HTML.
- Documentation: `/en/docs/platform/capabilities`, `/en/docs/platform/capability-views`, `/en/docs/platform/app-events`.

## 8. Identity and access

- Code MUST use `actor` for identity, audit, and credential limits, and `accessSubject` for grants.
- Credential scopes lower grants. They never create access.
- Durable background work that calls another application MUST store one revocable mandate per workload, never a session or a personal API key.
- A call that the application itself pays, without a Cloud user, MUST declare `platformPermissions` and MUST use `appCaller()`. This grants no resource access.
- A route for public visitors MUST limit requests with `rateLimit({ keyBy: "ip" })` and `clientIp(c)`.
- Documentation: `/en/docs/identity/access-model`, `/en/docs/identity/authorization`, `/en/docs/identity/background-mandates`.

## 9. Data and effects

- Domain records MUST live in the Postgres schema of the application.
- Product configuration MUST live in Cloud settings, one fixed credential in a `secret` setting. Environment variables hold infrastructure configuration only.
- Credentials that grow with Cloud users or resources MUST live in an encrypted application table. Secret values MUST NOT reach the browser or the logs.
- Queues, topics, schedules, and locks MUST use NATS JetStream through `@k2b/sync`. Caches and rate limits MUST use Valkey and MUST be bounded.
- Code MUST import `sql`, `redis`, `lazySync`, and `storage` from `@k2b/cloud`, never `sql` or `redis` from `bun`. Documents and public images MUST use `storage`.
- A schema migration MUST be short and repeatable, MUST run in lifecycle setup, and MUST NOT change platform-owned tables. A data-sized migration MUST run outside startup in bounded, resumable batches.
- A write with related statements MUST run in one transaction. Every helper that takes part MUST receive the transaction.
- Domain state MUST commit before any effect. An effect that has to survive a crash MUST be an outbox row in the same transaction (`createPgOutbox`, `defineLive`).
- A retryable effect MUST carry a stable key. An effect with an unclear outcome MUST be reconciled, not repeated.
- Every input size, page, batch, queue, buffer, concurrency, retry count, and loop MUST have a limit, derived from a public contract or an operational budget.
- Documentation: `/en/docs/data`, `/en/docs/data/migrations-and-transactions`, `/en/docs/platform/settings`.

## 10. Background work and live updates

- Sync handles MUST be declared with `lazySync()`, used after `app.start()`, started in lifecycle startup, and drained before dependencies are released.
- Periodic and process work MUST start with `startRuntimeInterval()`, `createRuntimeTaskTracker()`, or `createRuntimeLifecycle()` from `@k2b/cloud/services`.
- Work MUST be one job from `@k2b/sync` by default, with a validated payload. `@k2b/cloud/workflows` is only for a durable, inspectable, recoverable process.
- A log MUST use one topic per kind, with the entity ID as `tenantId`. Code MUST NOT declare a Sync resource per entity.
- After a topic retention gap, a consumer MUST reload an authorized snapshot.
- Live updates MUST use `defineLive()`. Collaborative text MUST use `@k2b/cloud/shared-text`. Code MUST NOT add a second socket, presence, or document path.
- A live path MUST check access when the socket opens and when access changes. It MUST fan out over NATS and save lazily in batches.
- A live path MUST NOT run SQL, take a row lock, or load a stored document per message, keystroke, or delivery.
- Documentation: `/en/docs/automation`, `/en/docs/automation/live-updates`, `/en/docs/automation/lifecycle-background-work`.

## 11. Platform services

- Outgoing mail MUST use `mail.send` or `mail.enqueue` from `@k2b/cloud/services` with `platformPermissions: ["mail:send"]`, never application-owned SMTP.
- A request to a URL that a Cloud user, an administrator, or remote content chooses MUST use `requestPublicHttps()` from `@k2b/cloud/services`, never `fetch()`.
- A request to an internal target MUST use an operator-controlled allowlist with `createAllowedNetworkFetch()`.
- A bucket that an administrator connected MUST be a `storage_bucket` setting with the bucket ID, opened with `storage.bucket(id)`.
- An AI call MUST name a model class (`fast`, `balanced`, `thorough`, or `maximum`), never a fixed model.

## 12. CLI modules and Assistant Skills

- A CLI module MUST be declared with `defineApp({ cli })` and MUST export `defineCliCommands()`.
- A command MUST implement the command shape of the `cloud-cli` skill, section 3, in text, JSON, and JSONL output.
- A command MUST parse resource addresses with `parseCliAddress()` and MUST add `permalink` to readable resource objects with `withCloudResourcePermalink()`.
- Each Assistant Skill MUST live in `src/skills/<name>/SKILL.md`. `defineApp()` MUST receive the declaration of `src/skills.ts`. A Skill grants no permission.
- Documentation: `/en/docs/platform/cli-modules`, `/en/docs/platform/assistant-skills`.

## 13. Verification

- A change MUST be the smallest complete behavior through its public seam. The fastest check that can disprove it MUST run first.
- A test MUST cover a denied subject at every entry that the change touches.
- An integration test MUST gate on `CLOUD_TEST_*` variables and MUST use a database whose name ends in `_test`.
- Before a release, the application MUST pass its tests against the target Cloud version with the production package version.
- Container health does not prove feature readiness. Deployment follows `/en/docs/operations/deployment-requirements`. A review follows `/en/docs/conventions`.
- The documentation of the application MUST change when observable behavior changes.
