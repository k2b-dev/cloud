---
title: Invoke capabilities and Commands
navTitle: Invoke capabilities and Commands
section: Platform services
order: 574
description: Invoke capabilities, open interactive Commands, and transfer binary streams.
tags: [capabilities, rpc, agents, mcp]
updated: 2026-12-12
---

# Invoke capabilities and Commands

Continue from [App capabilities](/en/docs/platform/capabilities).

## Deadlines and cancellation

Synchronous Queries have one **45-second** dispatch budget. It starts when
Cloud's shared dispatcher receives the invocation and includes the live
registry lookup, input validation, invocation authority, app request, and
complete JSON response read. Preparation consumes the same budget; an expired
invocation cannot start a later app request. Action reviews keep **15 seconds**
and Actions keep **30 seconds**. Short discovery and recent-resource reads,
and Command resolution, keep their separate 15-second budgets.

Cloud forwards caller cancellation and the dispatch deadline to the app's
`context.signal`. Pass it to downstream reads, queue admission, and expensive
work, and check it before starting work after an await. Stop cancelled work
and bound any cleanup. A caller cancellation returns HTTP 499
`REQUEST_CANCELLED`; an expired budget returns HTTP 504 `DEADLINE_EXCEEDED`.
A dispatched non-idempotent Action retains `ACTION_OUTCOME_UNKNOWN` when its
outcome is uncertain. Cancellation does not undo a committed effect.

The budget does not extend an application's own resource or execution limits.
Cloud's JSON invocation endpoints keep their HTTP connection open for the
operation budget plus transport headroom, then restore the normal idle timeout.
If your own SSR or HTTP handler awaits a server-side capability call, it owns
its request's idle timeout: use
[`setRequestTimeout()`](/en/docs/server/http#answer-slow-requests) and restore it
when answering. Streaming responses own their separate lifecycle.

## Invoke capabilities

Core reads the live capability registry and dispatches every generic client
through the same path:

```text
GET  /api/capabilities/v1/catalog?limit=10&cursor=<appId>
POST /api/capabilities/v1/queries/<appId>/<localId>
POST /api/capabilities/v1/actions/<appId>/<localId>
POST /api/capabilities/v1/actions/<appId>/<localId>/review
```

OAuth callers need `read` or `admin` for the catalog, Queries, and Action
reviews, and `write` or `admin` for Actions. Sessions and API keys keep their
existing application authorization behavior. Scopes only cap the operation
kind; the owning app still enforces its domain permissions.

The public catalog contains only revalidated live manifests plus current app
name, icon, and description. Core derives the internal endpoint from the live
app registry; providers cannot publish a dispatch URL or trusted app metadata
inside the Capability record. Raw registry records are internal and are not a
consumer API.

The POST body contains one `input` field:

```json
{ "input": { "id": "k3P9xQ" } }
```

The optional review route accepts the same body and is available only when the
Action manifest advertises `review: true`. It performs no mutation and needs no
`Idempotency-Key`.

Send `Idempotency-Key` only when invoking an Action whose manifest requires it.
Core pins the registered schema and replaces the source credential with a
30-second invocation JWT bound to the target app, operation, mode, and schema
hash. The target verifies that token locally, reloads the current principal,
reconstructs the normal actor and access subject, validates the input, and
authorizes the resource. Cookies, API keys, and OAuth tokens never reach the
target app. Reviewing an Action never authorizes its later invocation.

A valid invocation for an outdated provider schema returns HTTP 409
`SCHEMA_MISMATCH`, not a login failure. Invalid JWTs or unavailable live authority
still return HTTP 401. Core includes `x-request-id` only when it is 1–200 visible
ASCII characters; invalid optional tracing metadata is dropped rather than
preventing a capability, search, or widget call.

Core also forwards the caller's resolved locale as invocation metadata in the
internal `x-cloud-locale` header, next to authorization and tracing. Query,
Action, and review handlers receive it as `context.locale` in their
`CapabilityExecutionContext` without declaring it in an input schema; without
a caller preference it falls back to the operator's `app.locale` default. Use
it only for human-facing formatting or optional message catalogs — stable
error codes and result data must not depend on it, and callers never need to
interpret provider message codes. See
[Locale and time](/en/docs/server/locale-and-time) for the resolution
contract and [Internationalize an application](/en/docs/build/internationalization)
for the message and error boundary.

These invocation-metadata fields reach every Query, Action, review, and stream
handler on the same `CapabilityExecutionContext`:

| Field | Meaning |
| --- | --- |
| `context.requestId` | Correlation id of the originating Cloud request. The dispatcher reuses a valid incoming `x-request-id` and generates one otherwise, then forwards it to the app and stores it on the execution record. For a service account that sent an ID of its own, the app sees it with [an ending](/en/docs/platform/app-events#the-request-id-of-a-service-account). The execution record has the ID as it was sent, so you find the call with this ID |
| `context.origin` | Cloud surface that invoked the capability: `assistant`, `mcp`, `http`, or `app` |
| `context.via` | Content provenance derived by the framework: `assistant`, `mcp`, or `null` |

Write `context.requestId` into the app's own audit rows. That is the join
between an app's domain trail and the platform execution record, and it works
without either side sharing payloads. The framework derives `context.via` as
`"assistant"`, `"mcp"`, or `null` from this resolved origin. `CapabilityVia` and
`CapabilityViaSchema` are exported from `@k2b/cloud/contracts`. Callers cannot
supply `via` as execution metadata or through an Action's input.

Actions that create or change visible content must persist `context.via` with
that content and show its calling surface. This identifies the surface, not who
composed the text. Each application owns how later edits update this mark.
HTTP includes browser requests, scripts, and `cld`, so a `null` value does not
establish human authorship. A service account remains visible under its
own name.

Use `context.origin` and `context.via` only for provenance and diagnostics,
never for authorization. Permissions belong to the actor and access subject.

For throttling, providers can return status `429` with a positive integer
`details.retryAfter` in seconds. The public HTTP capability endpoint forwards
this value as `Retry-After`; other transports retain the structured detail.

Browser and client islands use the same-origin public client:

```ts
import { invokeCapabilityWithDataSchema } from "@k2b/cloud/capabilities";
import { z } from "zod";

const itemSchema = z.object({ id: z.string().regex(/^[A-Za-z0-9]{6}$/), name: z.string() }).passthrough();
const result = await invokeCapabilityWithDataSchema(
  {
    appId: "inventory",
    capabilityId: "item.read",
    kind: "query",
    input: { id: itemId },
  },
  itemSchema,
);
if (!result.ok) throw new Error(result.error.message);
```

Only **Core-owned** code may pass verified `authority` for in-process dispatch.
It invokes Core's permission, review, idempotency, signing, and audit machinery;
this is not a credential bridge for independently deployed application hosts.
Never construct authority from JSON, tool arguments, workers, or browser state,
and never mix it with credentials, a mandate or `transport`.

### Read from another capability handler

A Query, Action, or review handler can use `context.query()` to read one
resource from another application under its incoming authority. For example,
a discussion handler can ask the resource's owning application to authorize
and read the discussed item before returning messages or writing a reply.
Built-in and third-party applications use the same handler context:

```ts
if (!context.query) throw new Error("A live Cloud capability invocation is required");
const item = await context.query(
  { appId: "inventory", capabilityId: "item.read", input: { id: itemId } },
  z.object({ id: z.string(), name: z.string() }).passthrough(),
);
if (!item.ok) throw new Error(item.error.message);
```

The helper sends the incoming invocation only to Core. Core checks the active
parent, current principal and source credential, then signs a child invocation
bound to the parent, target application, Query and current schema. The target
still checks its application and resource permissions. No original session,
API key or OAuth token reaches either application.

Credential scopes, the mobile session restriction and the access subject stay
unchanged. A mandate must permit the target Query and its input. An Assistant
turn must still be active and its current `allowedTools` must include the
target Query. Calling a discussion capability does not implicitly allow its
resource reader: include both operations when configuring these restrictions.
Missing or revoked authority fails closed; do not fall back to a browser
session or an access cache.

The initial budget is one child Query per parent, including concurrent
attempts, and one application hop. This covers one resource-reader check.
The child cannot call another capability or return a stream, and it cannot
call the parent application. Actions are not supported as nested calls.
Do not retry a nested call automatically; another attempt needs a new parent
invocation. A consumed or unavailable exchange lease returns HTTP 503
`APP_UNAVAILABLE`; it must not be interpreted as a denial of resource access.
An invalid token, changed authority or forbidden operation still fails closed.

The child shares cancellation and the parent's remaining deadline. Its token
expires no later than the parent token or source credential. Core removes
the parent's exchange lease when dispatch ends or is cancelled; a child
presented after revocation is rejected. The helper requires the existing
`CLOUD_CORE_INTERNAL_ORIGIN` setting and an available shared Valkey service.
If lease storage is unavailable, the original call can still run, but its
nested Query fails closed. It is absent from manually constructed in-process contexts unless the host
provides it; an in-process authority alone does not enable this exchange.

The execution history preserves the original actor and adds `invocationId`,
`parentInvocationId` and `viaAppId` to join the two calls. Both share the
original `requestId` and `origin`. The target actor's invocation delegation
also contains `parentInvocationId` and the calling application's ID. For a
mandate child, `delegation.callingAppId` is this via-app, not the mandate's
owning application. Stream handlers do not receive `context.query`. These
fields describe the audit chain and grant no permissions.

### Call Core from server-side code

Framework-owned execution hosts can supply a server-only `transport(request)`
to the capability client. It handles Queries, Actions, reviews, and binary
continuations through Core. Managed Assistant execution uses a short-lived,
Core-issued callback bound to its conversation and foreground turn. Core checks
the current account, conversation ownership and active turn on every callback.
The host refreshes this credential through Core's polling requests; it never
passes it to user code or persists it with tool arguments. Closed, cancelled or
background turns cannot use this callback. Ordinary application callers use
request credentials as shown below; background jobs use revocable mandates.

This is a Core-only foreground-turn authority exchange: after verifying the
callback and live turn, Core resumes dispatch under that user's authority.
It does not create a session cookie. Application invocation tokens can request
only the bounded child Query described above. Core rejects a requested
cancellation immediately on subsequent callbacks. Stream continuations also recheck the conversation's
current `allowedTools`; the provider remains responsible for current resource
permissions.

Server-side app code uses the Core-backed adapter. Pass only credentials and
trace data from the current request. The adapter sends them to Core's private
origin, where Core resolves the authority and dispatches a target-bound
invocation. Configure `CLOUD_CORE_INTERNAL_ORIGIN` to avoid a public
Gateway/ingress round trip:

```ts
import { invokeCapabilityWithDataSchema } from "@k2b/cloud/capabilities/server";

const result = await invokeCapabilityWithDataSchema(
  {
    appId: "inventory",
    capabilityId: "item.read",
    kind: "query",
    input: { id: itemId },
  },
  itemSchema,
  {
    cookie: request.headers.get("cookie"),
    authorization: request.headers.get("authorization"),
    requestId: request.headers.get("x-request-id"),
    signal: request.signal,
  },
);
```

Both clients return `{ ok: true, data }` or `{ ok: false, error }`; ordinary
network and protocol failures do not require exception handling. The untyped
`invokeCapability()` variant returns `unknown`; use a small permissive runtime
data schema at every typed consumer boundary. Use
`reviewCapabilityAction()` from the same entry point for an advertised Action
review. App tests may compile a declaration without importing Cloud internals:

```ts
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
```

### Call as the application

Use `appCaller()` from `@k2b/cloud/server` when the application itself is
responsible for the call, including a public website or a background job with
no signed-in person. It works with `invokeCapabilityWithDataSchema()` and
typed clients such as `geoClient`:

```ts
import { appCaller, geoClient } from "@k2b/cloud/server";

// In defineApp: platformPermissions: ["geo:query"]
const result = await geoClient.autocomplete({ text: "Orleans" }, appCaller());
```

Create the caller after `app.start()` has bound the process identity, including
for workers running in that application process. A separate data process
started only with `@k2b/cloud/start` has no bound application identity. Its
optional `locale`, `requestId` and `signal` carry request metadata and
cancellation. The configured Ed25519 app key signs every transmission to
Core; this path accepts no legacy workload token or interactive credential.
Built-in and third-party app IDs follow the same rules.

A provider explicitly offers an app handler on each Query or Action:

```ts
address: {
  title: "Suggest addresses", description: "Suggest addresses within the geo budget.",
  input: addressInput, data: addressData, openWorld: true,
  run: (input, context) => suggestAddresses(input, context),
  app: {
    permission: "geo:query",
    run: (input, context) => suggestAddressesForApp(input, context),
  },
},
```

`app.permission` uses the platform permission catalog, and `app.run` returns
the same result schema as `run`. Core exposes it as `appPermission` in the
live manifest and checks it against the calling app's current
`platformPermissions`. Missing declarations return 403
`APP_CAPABILITY_NOT_ADMITTED`; a capability without an app handler refuses
app authority. Providers receive `actor: { kind: "app", appId, keyId }`,
`accessSubject: { type: "none" }`, and `user: null`. The app handler owns app
admission and effects; person-owned resource access still needs an interactive
caller or a [mandate](/en/docs/identity/background-mandates). App callers
cannot review person approvals, discover person catalogs, nest a person
invocation, or use binary streams. Actions keep their declared idempotency
and bounded result contract.

To let only named applications call, list them in `app.callers`, such as
`callers: ["core"]`. Core exposes the list as `appCallers`, refuses every
other app with 403 `APP_CAPABILITY_NOT_ADMITTED`, and refuses people, Code
and mandates for that operation altogether: its `run` never executes. The
provider checks the caller again before `app.run`. A Core release that does
not know `appCallers` leaves such an operation out of its registry instead
of opening it to everyone.

Core checks the app signature, current key and declaration on each request.
The provider checks the key again immediately before execution; revoking the
key rejects even an already-issued invocation. Execution history stores
`actorKind: "app"`, `actorAppId` and `actorKeyId`, alongside the request ID.
App IDs never occupy the UUID principal field.

Core limits aggregate calls per app, across all its keys and target
capabilities, using the existing `security.rate_limit_per_second` operational
limit. Signature ingress and per-key admission remain in force. Limit
exhaustion returns 429 `RATE_LIMITED` with `Retry-After`; unavailable admission
fails closed with 503. Paid providers also enforce their existing durable cost
budgets. All Geo callers share `geo.monthly_budget_credits` and the
installation-wide provider-plan request rate (`geo.custom_rps` for Custom).
There is no daily allowance per person, service account or app.
`GEO_BUDGET_EXHAUSTED` and `GEO_BUSY` return 429 with `Retry-After` and
structured recovery details.

Address autocomplete also has a narrowly scoped anonymous server entry:
`geoClient.autocomplete(input)` needs no caller, session, app key or
`geo:query` declaration. It requires `CLOUD_CORE_INTERNAL_ORIGIN` and calls
`POST /api/_internal/geo/v1/autocomplete` on Core. The body is the autocomplete
input; the result uses the same capability envelope. That route accepts only
the configured internal host and never trusts forwarding headers.
The gateway refuses the route before proxying, on Cloud and assigned domains.
Keep Core's listener private; the origin check is not network authentication.
No other Geo operation or public capability route becomes anonymous.
Execution history records `origin: "app"` with null actor and access subject;
monthly-budget audit transitions carry `caller: "anonymous", internal: true`.
Anonymous executions cannot identify the calling application.

Omitting the caller argument selects anonymous access. Supplying a caller keeps
the authenticated capability path, even when its credentials are missing.
Existing authenticated and app callers remain supported. They use their
normal authority paths and admission checks, plus the same global Geo limits.
For public forms, apply `rateLimit({ keyBy: "ip" })` and app-owned controls
using `clientIp(c)` before calling Core; see
[Public site](/en/docs/build/public-surface#call-platform-capabilities-without-a-person).

A durable worker uses the same server helper with an app workload credential
and its persisted mandate ID/revision. The helper sends both only to Core;
Core validates the current mandate, signs and dispatches the exact capability,
and returns the bounded result. It never returns the invocation JWT to the
worker. See
[Background authority mandates](/en/docs/identity/background-mandates) for the
complete lifecycle and example.

The generic CLI uses the same dispatcher:

```bash
cld capabilities catalog
cld capabilities read inventory.item k3P9xQ
cld capabilities query inventory item.read \
  --input '{"id":"k3P9xQ"}'
cld capabilities action inventory item.rename \
  --target '{"type":"inventory.item","id":"k3P9xQ"}' \
  --input '{"name":"Dock"}'
```

Use `cld capabilities catalog` to inspect the live catalog and the CLI commands
above to invoke operations. Administrators can also inspect registered
capabilities in **Administration → Observability → Capabilities**.

### Cloud MCP

The authenticated `/api/mcp/v1` endpoint projects the live catalog as MCP
tools:

```text
cloud__resource__read
cloud__events__list
cloud__events__read
inventory__query__item.read
inventory__action__item.rename
```

Queries become read-only tools. Query and Action `openWorld` values become
`openWorldHint`; Action metadata also becomes destructive and idempotent hints.
A generic client passes any returned typed ref unchanged to
`cloud__resource__read`; Cloud resolves the Type's current canonical reader
from the live manifest instead of requiring the client to discover or guess
the Query name.
A required idempotency key is a separate `idempotencyKey` tool argument. MCP
uses the same Core dispatcher and has no broader authorization or approval
contract.

> Cloud capability MCP exposes live application operations. Fibel MCP exposes
> read-only developer documentation. They are separate endpoints with separate
> purposes.

### Execution history

Every capability invocation is recorded once, by the dispatcher, in the
platform-owned `capabilities.executions` table. Assistant, MCP, CLI and
app-to-app mandate calls all produce the same row, so operators read one history
instead of one per surface. An Action review
is a read-only preview and is not an execution, so it is not recorded.

A row holds correlation and shape, never payloads: `request_id`, `origin`,
`app_id`, the qualified `capability`, `kind`, the declared `destructive` flag,
the acting principal and the access subject when they differ, `status`,
`error_code`, the input and output shape metadata, an optional
`idempotency_key`, whether the row was `replayed` from an idempotency claim,
and start, end, and duration.

| Status | Meaning |
| --- | --- |
| `succeeded` | The app returned a valid result |
| `invalid_input` | Input failed schema, idempotency, or envelope validation |
| `denied` | The caller was not authorized for this capability |
| `rejected` | A user declined the Action approval, so it never ran |
| `timed_out` | The app did not answer within the capability deadline |
| `failed` | Any other failure, including app errors and cancellation |

Origins are `assistant`, `mcp`, `http`, and `app`. Retention is bounded: Cloud
prunes execution rows older than 90 days.

Operators read this history at
[Observability](/en/docs/operations/observability). Applications never write to
this table; they record their own domain effects with
[Audit events](/en/docs/platform/audit-events) and correlate them through
`context.requestId`.

## Open an interactive flow with Commands

A **Query** reads, an **Action** changes domain state, and a **Command** opens an
application-owned interface. Declare Commands beside Queries and Actions. Their
local IDs share the same namespace, so use distinct IDs such as `task.compose`
for a form and `task.create` for a mutation.

```ts
const ComposeInput = z.object({
  spaceId: z.string().optional().describe("Optional destination Space ID."),
}).strict();

const capabilities = defineCapabilities({
  protocolVersion: 2,
  commands: {
    "task.compose": {
      title: "New task",
      description: "Create a task in Spaces.",
      icon: "ti ti-checkbox",
      keywords: ["todo"],
      input: ComposeInput,
      path: "/app/spaces",
    },
  },
});
```

The path must belong to the application's live registered routes. Resolution
validates the declared input and returns a URL based on the `app.url` setting
(`APP_URL`), never the caller's browser origin. It does not call an app handler,
create a record, or authorize a later mutation. The destination page and its
normal services still check access. Commands are not mutating AI tools.

Resolve a link from another application or an external client:

```ts
import { resolveCommand } from "@k2b/cloud/capabilities";

const result = await resolveCommand("spaces.task.compose", { spaceId: "AbCd12" }, {}, {
  baseUrl: "https://cloud.example/api",
  headers: { authorization: `Bearer ${token}` },
});
if (result.ok) console.log(result.data.href);
```

The HTTP equivalent is `POST /api/capabilities/v1/commands/:appId/:localId`
with `{ "input": {} }`, returning `{ "href": "https://…" }`. It requires an
authenticated caller with read scope. Invalid input returns 400, missing
Commands 404, and unavailable or mismatched route owners 503.

For an in-browser interaction, use `openCommand`:

```ts
import { openCommand } from "@k2b/cloud/browser/commands";

await openCommand("spaces.task.compose", {
  source: { type: "mail.conversation", id: "AbCd12" },
});
```

Register a handler in the island that owns the form. Use the same input schema
as the declaration and dispose registrations when their owner unmounts:

```ts
import { consumeCommandLink, registerCommandHandler } from "@k2b/cloud/browser/commands";
import { onCleanup, onMount } from "solid-js";

onMount(() => {
  onCleanup(registerCommandHandler("spaces.task.compose", ComposeInput,
    (input) => openTaskForm(input),
    (input) => !input.spaceId || input.spaceId === currentSpaceId(),
  ));
  void consumeCommandLink();
});
```

Pass an `AbortSignal` as the fourth argument when the request may outlive its
reason, for example `openCommand(id, input, { returnTo }, signal)` from a view
the person can leave. `openCommand` resolves `true` after a mounted handler
accepted the request and its promise resolved, or navigation started. It
resolves `false` when nothing opened because the signal aborted or its code
could not load; Cloud shows a reload notice when code cannot load.
The signal covers loading the code and resolving the link; an accepting mounted
handler takes over at once and runs its own interaction without receiving the signal.

`openCommand` offers the request to mounted handlers synchronously. Exactly one
accepting handler owns it; with no owner Cloud resolves the link and navigates.
If resolution fails, it throws an error with the resolver's message and the
capability error (`{ code, message, status }`) in `cause`.
Overlapping owners produce an error before either runs; use `accepts` to keep ownership unambiguous.
A rejected handler surfaces an error and never triggers fallback navigation.
Document events connect independent islands without a shared Solid context.
`consumeCommandLink` consumes the URL parameters before handing control to the
form, so reload and Back do not reopen a consumed interaction. It reports
invalid or unavailable entries and clears their parameters as well, so reloading
does not repeat the error. It never silently invokes a different Command.
An unhandled handler rejection is displayed once with its message. A handler
that presents its own inline error and retry should handle that failure itself.

Keep URL input to small public references and options. Links are limited to
8 KiB; do not put message bodies, calendar files, tokens, or secrets in them.
The receiving app reads referenced resources with the current user's authority
and shows the source visibly before submission.

An optional `{ returnTo: "/app/contacts?contact=AbCd12" }` may be supplied as the
third argument. Only internal root-relative paths are accepted, and a path
whose dot segments resolve to `//host` is rejected. The destination app
decides when returning makes sense, normally after completion or explicit
cancellation. This is a return link, not a webhook or cross-page callback.
Omit it when users should stay with their newly created content.

Localize titles, descriptions, and input field descriptions under
`presentation.translations.<locale>.commands`, keyed by local Command ID.
Follow the palette's [action wording guidance](/en/docs/platform/search#write-distinct-action-titles-and-useful-descriptions)
so users can distinguish actions by scope and understand what each one opens.

### Where Commands appear

The global palette and the composer's slash menu discover Commands that accept
an empty input (`{}`), from apps in the person's navigation. The slash menu
lists them in its last section, **Open in apps**, and leaves out its own app's
Commands. Navigation controls discoverability; the target page still checks
access.

Write a title with a verb and an object, such as **New task**. The description
is one sentence about what opens. Include German and English search words in
`keywords`; translate titles, descriptions, and keywords in
`presentation.translations.<locale>.commands`.

Before opening an app, the composer saves the draft, including references and
attachments. A failed save opens nothing. It supplies `returnTo` for the saved
chat, but the target app decides whether and when to use it and may ignore it.

### Calendar Command entry points

Mail and Spaces expose two context-dependent Commands. Neither accepts an
empty input, so they do not crowd the global action catalog.

| Command | Input | Interface |
| --- | --- | --- |
| `mail.draft.calendar` | `{ mailboxId, draftId }` | Attach an event to this existing Mail draft |
| `spaces.event.invite` | `{ itemId, method?: "request" \| "cancel" }` | Prepare an invitation, update or cancellation for this event |

IDs are public resource IDs. Opening a Command checks access and opens the
existing form; it does not send mail. Mail keeps the same draft, recipients and
attachments and uses its existing edit lease and revision checks. Spaces owns
the event and invitation sequence; Mail owns the resulting draft and sending.
Use `returnTo` only when there is a useful originating view to return to.

The Mail composer also offers its calendar action for an unsaved draft. It
saves through the existing composer flow before opening the inline event form.
A save or lease failure leaves the user in the composer. Incoming invitation
import, RSVP draft preparation and linking a conversation to an existing
Spaces item remain local context actions with their existing selectors and
confirmation steps.

### Chat Command entry point

Chat exposes `chat.conversation.compose` with one required `userId`, the user
UUID of the person to select in **New chat**. Use `openCommand()` and handle
its rejection so a missing or unavailable Chat leaves a visible error and a
way to retry. Pass only the UUID; names and source-application access are not
authority to contact someone.

Chat resolves the person under current permissions before showing the form.
Guests can select only direct co-members of a chat they can read. Opening the
Command creates no conversation and sends no message. **Start chat** uses the
existing service, which checks permissions again and offers the existing
chooser when several chats have the same people. Cancel stays in Chat, browser
Back returns to the originating page, and reload does not reopen a consumed
Command.

## Binary streams

A Query or Action can optionally return one `stream` alongside its ordinary
`data`, references and links. Use this for binary content that does not fit the
256 KiB JSON result budget. The same contract supports a file download, an
invoice PDF, audio or an archive import. Resource Types do not prescribe a
format, and consumers must discover the operation's input schema.

Declare `stream: { direction, maxBytes, ...handlers }` on the operation. A read
Query implements `read(descriptor, context): Promise<Response>`. A write Action
must require idempotency and implement:

- `write(descriptor, body, context)`: consume the `ReadableStream<Uint8Array>`
  completely, validate it, then publish and return a normal capability result.
- `status(descriptor, context)`: return `{state:"open"}`, `{state:"aborted"}` or
  `{state:"completed", result}` with the same result schema as the Action.
- `abort(descriptor, context)`: discard an unfinished transfer. Preserve an
  already completed result; the framework reads status after aborting.

The operation's `run` returns a descriptor with `id`, `direction`, `mediaType`,
`size` (exact byte count), `expiresAt` (ISO timestamp), and optional `name`.
The provider's ID identifies an authorized source revision or a durable upload
reservation. Core replaces it with an encrypted, caller-bound reference. The
manifest publishes direction and maximum bytes and includes them in the schema
hash. Expiry must be in the future and at most 24 hours away.

Handlers receive the original descriptor and a freshly authenticated execution
context, including framework-derived `via` provenance. Current Core versions
forward the original call’s `target` and `refs`. Retained references and older
Core versions can omit them; handlers then keep their previous context and
resolve resources from the descriptor. Supplied coordinates are validated
against the current operation contract. Check current resource permissions in
**every** handler. Keep source identity/revision and destination/conflict policy in the reservation, not in
caller-supplied transfer parameters. Serialize concurrent writes to the same
reservation and reconcile retries from its durable receipt. A write response
must not promise success before publication. Do not emit another stream from a
write receipt.

Consumers use `transferCapabilityStream(ref, "read" | "write" | "status" |
"abort")` from `@k2b/cloud/capabilities`; the server counterpart accepts the same
`CapabilityCaller` as ordinary invocation. Read returns binary bytes; the other
verbs return JSON. Writes supply `body` without encoding it as JSON or base64.
The HTTP endpoint is `POST /api/capabilities/v1/streams/{verb}` with the opaque
reference in `x-cloud-stream-id`. Never put it in a URL or log it.

Transfers preserve backpressure, propagate cancellation and enforce the exact
byte count even without `Content-Length`. Each request has a five-minute
transport deadline. No write is retried automatically: after a lost response,
inspect status before deciding whether to resume or prepare a new operation.
Expiry also limits status and abort; providers must reclaim abandoned
reservations independently. Keep receipts for their domain recovery period.

References require the same caller and credential scope, an unchanged live
operation schema and current provider access. Possessing a reference alone
cannot invoke a different operation.

A personal key and the browser of its person are different callers here, and so
are two keys. To go on with a write in another sign-in of the same person, send
the Action again with the same idempotency key. Core answers with the stored
result and a new reference for that sign-in. The reservation and its expiry stay
the same, and the first reference keeps working only in the first sign-in. The
application still checks on every transfer whether that sign-in may go on with
the reservation. See
[Retry an Action safely](/en/docs/platform/capabilities#retry-an-action-safely).

Interactive and service-account authority use this transport directly. Verified
Code runs also use it through run-bound FileRefs as described below. Other mandate-backed background invocations of
streaming operations fail before execution. Existing operations without streams
retain their contracts.

### Transfer a file from Code

A read stream is offered in the generated Code SDK as `Promise<FileRef>`.
For an import, declare a write stream and an ordinary input field
`file: CapabilityFileMetadataSchema`, imported from `@k2b/cloud/contracts`.
The schema contains optional `name`, `mediaType` and exact `size`. Core replaces
the FileRef with that metadata before invoking the Action. Its `run` checks
access and prepares a reservation of that size and media type; its `write`
handler checks access again, consumes the whole body, validates and publishes
it, then returns the final result. No app needs to know the source app.

The SDK replaces this input field's type with `FileRef` and returns the write
receipt's data only after transfer. Code cannot upload sandbox bytes through
this path. Core bounds transfers at both providers and enforces the exact byte
count with backpressure. Cancellation and the Code deadline stop the transfer;
publication already committed by an app remains committed.

References belong to one Code, version, run, generation and mandate, expire at
the earlier provider/run-token deadline and are consumed once before target
preparation. Failed attempts also spend them. Inspect the target's domain
receipt before recovering with a fresh reference and the same business
idempotency key. Current Code policy, mandate and provider access still apply.
The ordinary HTTP stream endpoint cannot redeem these references.

For mailbox-owned Code, replace `imports` with the destination app's discovered
SDK namespace and `Tag123` with a real mailbox tag ID:

Mail’s `message.read({ id, waitForHydration: true })` waits up to 30 seconds.
Repeat the waiting read while content is pending, within the original run deadline
and call budget. Terminal hydration returns `mail_message_hydration_failed`;
load the message again in Mail before running the handler again. Above 128 MB,
Mail never loads the attachments, and only the text can be read. The default read returns
the current state immediately. A handler that needs only the text can pass
`waitForText: true`; see
[Handle incoming messages](/en/docs/platform/mail-code-automations#handle-incoming-messages).

<!-- code-file-example -->
```ts
import { app, mail, owner, imports } from "@sdk";

const importedTagId = "Tag123";

app.on("mail.message.received", async event => {
  let { data: message } = await mail.message.read({ id: event.subject.id, waitForHydration: true });
  while (message.hydrationStatus !== "complete") {
    ({ data: message } = await mail.message.read({ id: event.subject.id, waitForHydration: true }));
  }
  if (message.attachmentsTruncated) {
    throw new Error("Message attachments are not ready or complete");
  }
  const attachment = message.attachments.find(item =>
    ["application/pdf", "application/xml", "text/xml"].includes(item.contentType)
  );
  if (!attachment || !message.conversationId) return;

  const file = await mail.attachment.content.read({ id: attachment.id });
  await imports.import({
    file,
    idempotencyKey: `invoice:${event.data.receiptId}:${attachment.id}`,
  });
  const { data: conversation } = await mail.conversation.read({ id: message.conversationId });
  await owner.conversation.tag.update({
    conversationId: message.conversationId,
    expectedRevision: conversation.collaboration.revision,
    addTagIds: [importedTagId],
  });
});
export default app;
```

The Mail reader is `mail.attachment.content.read`, bounded to Mail's existing
100 MiB attachment limit. It resolves current attachment access on issuance and
again while reading the immutable blob. `attachment.read` remains metadata-only,
and its `state` says whether Mail has the file: `complete`, `loading`, `failed`,
or `too_large`;
`attachment.text.read` returns inline extracted Markdown pages in `data.markdown`,
and `message.content.read` returns inline plain-text pages in `data.text`.
Continue either text reader with `data.nextOffset`. The bytes never enter
Code or its JSON bridge. See [Code SDK](/en/docs/platform/code-sdk#mail-invoices-to-an-app)
for recovery and permissions.

### Assistant code mode transfers

Assistant code mode exposes `cloud.capabilities.streams.read/write/status/abort`.
`read` returns a `File`, and `write` accepts a `Blob`, string, `ArrayBuffer` or
`Uint8Array`. It uses only references returned by that run's approved
`cloud.capabilities.run` calls. The existing runtime budget applies: 50 MiB per
payload and 250 MiB across transfers, with at most 64 references per run.
HTTP and CLI clients may use the provider's larger advertised limit.

Core binds code-mode stream references to their conversation and foreground
turn. They cannot be replayed through the ordinary HTTP endpoint or a different
turn, even by the same user. The host stops canceled turns and aborts their
network transfers. Files (`filesv2`) checks cancellation again before committing an
upload. Cancellation is not rollback: a write already committed remains
committed, and a cancellation racing that commit can still complete.

Managed hosts carry bytes over authenticated loopback HTTP with backpressure,
without serializing whole binary bodies through process IPC. Admission is
limited to eight simultaneous host requests per Assistant process; excess
requests return `operation_busy` before consuming the request body. The final
`File` returned to code still occupies memory within the runtime budget.

The turn-bound grant format replaces the previous alpha format outright.
Previously issued references are invalid after this upgrade; obtain new ones.


Provider IDs are limited to 2 KiB of UTF-8; use a stored reference for long
paths. Core's sealed reference is bounded to 8 KiB. Treat provider IDs as
untrusted selectors even on an authenticated invocation and authorize them
against the actor. Replaying an idempotent Action returns its original grant
and does not extend its lifetime. After expiry, use the app's recovery API or
prepare a new Action with the current conflict policy.

Stream read/write attempts have separate execution rows linked by the original
request ID. They record direction, outcome and byte count without recording the
content or stream reference. A read completes only when its body has been
consumed; canceling it records an interrupted transfer.


## Ask a decision model

Core publishes `core.ai.decide` as an app-wide query. Gustav loads it from the
capability catalog, `cld` invokes `capabilities query core ai.decide`, and Code
uses its generated SDK through the existing bridge. No dedicated tool or
binding is needed. Inputs, typed probabilities, caller accounting, limits and
provider-dependent images are described in
[Typed decision questions](/en/docs/ai/structured-and-background-ai#ask-typed-decision-questions).

## Assistant context at a resource

A Type can declare an `assistant` provider Query, allowed place Actions, and
Skills for the person’s chat at that resource. See
[Assistant at a place](/en/docs/ai/assistant-places) for the contract and limits.


## Code run contents

Code run contents, including sanitized console output, follow Code editor
permission on every capability surface. `core.code.run.read` returns
`contents: null` to readers; a Cloud administrator who cannot edit that Code
is also a reader. API, CLI and agents use this same service. See
[Follow calls and console output](/en/docs/platform/code-runs#follow-calls-and-console-output)
for the window, loss counters and replay contract.
