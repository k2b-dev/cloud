---
title: App capabilities
navTitle: Types, Queries, Actions & Commands
section: Platform services
order: 555
description: Publish a small, versioned RPC surface for cross-app calls, agents, CLI, and MCP.
tags: [capabilities, rpc, agents, mcp]
updated: 2026-12-30
---

# App capabilities

Capabilities are an application's small, versioned machine interface. An app
publishes addressable resource **Types**, read-only **Queries**, and mutating
**Actions**, and interactive **Commands** from one `defineCapabilities()` declaration.

The declaration exists so a separately deployed provider can describe a stable
operation once while Cloud projects it into cross-app calls, AI tools, the
authenticated Cloud MCP server, HTTP, and CLI. Consumers discover the current
live contract; they do not import the provider's source code or private DTOs.

Use capabilities only for stable operations that should work through several
of those consumers. Keep complete administrative APIs, bulk transfers,
specialized transport behavior, and unstable internal operations in REST and
app-specific CLI modules.

> A capability is discoverable, not authorized. The owning application must
> authenticate the request and check current resource access for every call.

For protected Mail summary writes, explicit work status, exact-message changes,
unassigned claims, and reference allocation, see
[Mail conversation actions](/en/docs/platform/mail-conversation-actions).

## Choose what to publish

Publish an operation when it is:

- stable enough to name and version;
- bounded in input, output, and work;
- useful to more than one machine client;
- clear from its title, description, and field descriptions;
- safe after the owning app performs its normal authorization.

Do not mirror every REST endpoint. Capabilities are a curated semantic surface,
not a second complete application API.

| Surface | Use it for |
| --- | --- |
| Capabilities | Stable cross-app reads and mutations, agent tools, generic RPC |
| REST API | Complete application behavior and specialized HTTP contracts |
| App CLI module | Full application-specific terminal workflows |
| Generic capability CLI | Discovering and invoking the curated capability surface |
| [App events](/en/docs/platform/app-events) | Versioned facts that subscribing applications react to asynchronously |

## Declare the surface

Keep capability definitions in `src/capabilities.ts`, next to modules such as
`src/notifications.ts`. This example publishes one resource Type, one Query,
and one Action. The sample store keeps the example complete; a real application
performs these reads and mutations in its service layer.

**`src/capabilities.ts`**

```ts
import { defineCapabilities } from "@k2b/cloud";
import type { AccessSubject } from "@k2b/cloud/contracts";
import { ok } from "@k2b/stdlib";
import { z } from "zod";

type Item = {
  id: string;
  ownerId: string;
  name: string;
  quantity: number;
};

const items = new Map<string, Item>([
  [
    "k3P9xQ",
    {
      id: "k3P9xQ",
      ownerId: "user-42",
      name: "USB-C adapter",
      quantity: 4,
    },
  ],
]);

const visibleItem = (id: string, subject: AccessSubject): Item | null => {
  const item = items.get(id);
  return item && subject.type === "user" && subject.userId === item.ownerId
    ? item
    : null;
};

export const inventoryCapabilities = defineCapabilities({
  protocolVersion: 2,
  types: {
    item: {
      title: "Inventory item",
      description: "One item in the inventory catalog.",
      icon: "ti ti-package",
      reader: "item.read",
    },
  },
  queries: {
    "item.read": {
      title: "Read inventory item",
      description: "Read one visible inventory item by stable ID.",
      input: z
        .object({
          id: z.string().regex(/^[A-Za-z0-9]{6}$/).describe("Stable inventory item ID."),
        })
        .strict(),
      data: z
        .object({
          id: z.string().regex(/^[A-Za-z0-9]{6}$/),
          name: z.string(),
          quantity: z.number().int(),
        })
        .strict(),
      openWorld: false,
      run: async ({ id }, context) => {
        const item = visibleItem(id, context.accessSubject);
        if (!item) {
          return {
            ok: false,
            error: {
              code: "NOT_FOUND",
              message: "Inventory item not found",
              status: 404,
            },
          } as const;
        }
        return ok({
          data: { id: item.id, name: item.name, quantity: item.quantity },
          refs: [{ type: "inventory.item", id: item.id, title: item.name, icon: "ti ti-package" }],
          links: [{ rel: "open", href: `/app/inventory/items/${item.id}` }],
        });
      },
    },
  },
  actions: {
    "item.rename": {
      target: "item",
      title: "Rename inventory item",
      description: "Rename one inventory item the caller may edit.",
      input: z
        .object({
          name: z.string().trim().min(1).max(120).describe("New item name."),
        })
        .strict(),
      data: z.object({ id: z.string().regex(/^[A-Za-z0-9]{6}$/), name: z.string() }).strict(),
      destructive: false,
      openWorld: false,
      idempotency: "none",
      approval: "rememberable",
      review: async ({ name }, context) => {
        const itemId = context.target?.type === "inventory.item" ? context.target.id : "";
        const item = visibleItem(itemId, context.accessSubject);
        if (!item) {
          return {
            ok: false,
            error: {
              code: "NOT_FOUND",
              message: "Inventory item not found",
              status: 404,
            },
          } as const;
        }
        return ok({
          message: "This inventory item will be renamed.",
          details: [
            { label: "Current name", value: item.name },
            { label: "New name", value: name },
          ],
          links: [{ rel: "open", href: `/app/inventory/items/${item.id}` }],
          approvalScope: "inventory",
        });
      },
      run: async ({ name }, context) => {
        const itemId = context.target?.type === "inventory.item" ? context.target.id : "";
        const item = visibleItem(itemId, context.accessSubject);
        if (!item) {
          return {
            ok: false,
            error: {
              code: "NOT_FOUND",
              message: "Inventory item not found",
              status: 404,
            },
          } as const;
        }
        const renamed = { ...item, name };
        items.set(itemId, renamed);
        return ok({
          data: { id: renamed.id, name: renamed.name },
          summary: `Renamed inventory item to ${renamed.name}`,
          refs: [{ type: "inventory.item", id: renamed.id, title: renamed.name, icon: "ti ti-package" }],
          links: [
            { rel: "edit", href: `/app/inventory/items/${renamed.id}/edit` },
          ],
        });
      },
    },
  },
});
```

Import the declaration where the application starts:

**`src/config.ts`**

```ts
import { defineApp } from "@k2b/cloud";
import { Hono } from "hono";
import { inventoryCapabilities } from "./capabilities";

const app = defineApp({
  id: "inventory",
  name: "Inventory",
  description: "Track inventory items.",
  icon: "ti ti-package",
  baseUrl: "http://app-inventory:3000",
  routes: ["/app/inventory"],
});

const router = new Hono().get("/app/inventory", (c) =>
  c.html("<h1>Inventory</h1>"),
);

export default await app.start({
  capabilities: inventoryCapabilities,
  fetch: router.fetch,
});
```

`app.start()` compiles the declaration before registration. The application
service still owns durable reads and writes, permission checks, and audit
records. Retry safety is not an application concern: Cloud claims every
`idempotency: "required"` Action for you.

### Write titles and descriptions for people

See [Write titles and descriptions for people](/en/docs/platform/capability-presentation#write-titles-and-descriptions-for-people).

### Localize catalog presentation

See [Localize catalog presentation](/en/docs/platform/capability-presentation#localize-catalog-presentation).

### Say what a Query did

See [Say what a Query did](/en/docs/platform/capability-presentation#say-what-a-query-did).

### Word Actions for people

See [Word Actions for people](/en/docs/platform/capability-presentation#word-actions-for-people).

## Understand Types, Queries, and Actions

### Types name resources

A Type may supply `codeAccount: { name, description }` as final generic Code
account labels, with translations in `presentation.translations.<locale>.types`.
For example, Mail uses “Code eines Postfachs” and “Dienstkonto eines Postfachs”.
These labels identify the type without naming a private resource. See
[Code account handles](/en/docs/identity/code-service-account-handles) for the
authorized title and rename contracts.

A Type gives an addressable resource a stable identity such as `item`. Cloud
qualifies local IDs with the application ID:

```text
item        -> inventory.item
item.read   -> inventory.item.read
item.rename -> inventory.item.rename
```

Applications declare only the local part. Cloud derives the qualified ID from
the registered application ID and uses it as the stable operation identity for
Skills, Assistant discovery, loaded-tool state, CLI, and transport metadata.
Provider-safe function names are generated later and are not capability IDs.

An application that publishes Capabilities uses a lowercase kebab-case ID
matching `[a-z][a-z0-9-]*` (maximum 80 characters). This keeps qualified IDs,
CLI commands, and MCP tool names aligned.

Types connect operation targets, result references, Universal Search results,
and client presentation. Declaring a Type does not create CRUD operations.

Declared [app events](/en/docs/platform/app-events) also name a local Type as
their subject and may name a place Type with a reader and a
[group](/en/docs/platform/app-events#say-what-belongs-together) Type. Define them with
`events` and consume qualified event types with `subscribes` in the same
`defineCapabilities()` surface. Cloud currently delivers service events only; resource event
subscriptions remain blocked with `resource_events_unsupported`.

`cld capabilities catalog --json` and `--jsonl` preserve the full manifests,
including `events` and `subscribes`. The text table shows their counts per app.
Use `cld events ls` for the event-focused catalog and `cld events subscriptions`
for delivery readiness. MCP clients can [discover declared events](/en/docs/platform/mcp#discover-declared-events)
with `cloud__events__list` and `cloud__events__read`.

A Type may name one canonical reader Query:

```ts
types: {
  item: {
    title: "Inventory item",
    description: "One item in the inventory catalog.",
    reader: "item.read",
  },
}
```

A Type may also name a `color` for its icon from the palette `blue`, `emerald`,
`violet`, `orange`, `red`, `amber`, `zinc`, `cyan` and `rose`. Consumers such as
Chat's element cards show the icon in a chip of that colour, so a card says at a
glance what it stands for. Choose one colour per kind of resource and keep it
stable; omit it and consumers show a neutral chip.

`reader` is the Query's local ID inside the same app. Its presence tells a
consumer that a `CloudResourceRef` of this Type can be read programmatically.
The referenced Query is the only read implementation; do not publish a second
`item.get` or an app-specific reader for the same operation. Omit `reader`
only when the resource has neither a page nor a useful bounded machine
representation.

When an application lets a user copy or paste this identity, use Cloud's
versioned resource clipboard format instead of embedding an ID in app-specific
JSON or inferring it from text. See
[Copy and paste Cloud resources](/en/docs/platform/resource-references).

### App status providers

The `appStatus: { summary, detail, forget }` role supplies administrator-only
traffic summaries, paged failed requests, and offline listing removal. Use the
shared schemas and authority rules in
[App status providers](/en/docs/platform/app-status).

### Message draft providers

The `messageDrafts: { senders, create }` role lets other applications draft a
message for people without naming the provider. Use the shared schemas and
discovery in [Draft messages for people](/en/docs/platform/message-drafts).

### Shared resource types and discussions

A Type may declare a local `container` Type and an optional
`access: { readable }` function. Its reader can add a standard `data.view`
using `CloudResourceReaderViewSchema`, alongside its existing domain data.
The top-level `discussions: { item, containers, activity? }` role selects the
item Type and compatible Queries. See
[Resource types and discussions](/en/docs/platform/resource-types-and-discussions)
for schemas, semantics, startup checks, and provider tests.

Cloud generates app-only reader checks from `access.readable`. Their Query
entries carry `appOnly: true`; older readers omit them, and person catalogs
hide them. New Type facts live in top-level `resourceTypes` metadata so older
readers keep the Type and ordinary reader. The group Types of events live in
top-level `eventGroups` for the same reason. Calling applications declare
`platformPermissions: ["resources:readers"]`; admission, workload credentials,
and limits are described in
[App-to-app reader checks](/en/docs/platform/app-to-app-queries).

### Code access at the target

A Code service account receives ordinary View or Edit shares through the
target's normal share dialog. No Code adapter or Code declaration is required
for the target. Keep the same permission-aware domain services for API,
capability and background calls. Each call checks the account's current
grants. Its own grants count, and a public grant lets Code read, also when the
grant allows more. Grants to groups or to all signed-in people give Code
nothing, and it never receives Manage. See
[Code with access](/en/docs/identity/authorization#code-with-access)
for the shared editor, exact handle lookup and transactional manager checks.

`access.readable` remains independent: it supplies app-to-app reader checks.
An app that owns Code declares `code: { owners: ["item"], pages: { item:
"/app/inventory/{id}/code" } }`. `owners` names local Types with a canonical
reader; the reader supplies `codeResourceTitle(tx, id)` for the read-only owner
existence check. `pages` maps those owner Types to their shared Code page:
a path on this Cloud that contains `{id}`; a pattern starting with `//` is
refused.
The manifest publishes only `owners`, optional `pages` and optional
`publicRoutes`. See [Code lifecycle](/en/docs/platform/code-lifecycle).

`code: { publicRoutes: false }` keeps the app's data off public Code routes: a
public route never calls one of its Queries, not even with
`audience: "owner-data"`. The checker refuses such a version and Core refuses
such an answer. An app without Code owners may declare it alone; `owners` then
stays empty. See
[Who may see what a page read](/en/docs/platform/code-sdk#who-may-see-what-a-page-read).

Activation creates a version entry and switches versions. It never grants
permissions, chooses a permission level from source, or restores access. The
[checker](/en/docs/platform/code-checker) keeps `manifest.permissions` as
non-binding review evidence. Rights changes use the ordinary grant, update
and revoke services with current manager authority.

Core retains a title-only owner projection. `signCodeOwnerRead` and
`verifyCodeOwnerRead` from `@k2b/cloud/capabilities/server` use invocation-purpose
RS256 keys with `typ: "cloud-code-owner+jwt"`, `token_use: "code_owner_read"`,
an exact Code-account `principal` and target-app audience. Lifetime and clock
tolerance match invocation tokens. The framework's
`/api/_internal/capabilities/v1/code-owner/queries/code.owner.title` endpoint
checks the active account's exact owner binding before reading the supplied
read-only transaction. It returns only `{ data: { title } }`, with null for a
missing owner. It grants no resource permission and exposes no target rights.
Applications implement the projection and never issue these tokens themselves.

### Resource links

The owning application returns a root-relative semantic link with `rel: "open"`
for each resource it exposes. Its canonical reader returns that destination
in top-level `links`. Choose a page the current caller may open: a reader's
Mail draft opens a read view, while a writer's draft opens the composer. A
resource without its own page can open its containing page, such as a comment's
conversation. Never build another application's page route.

A reader may additionally return `rel: "frame"` for a provider-owned
`PanelLayout` route. Keep its authorization identical to the normal path; it
must not render another shell. A host without frame support follows `open`.
`frame` belongs only to the result's top-level `links`; links inside data, such
as Universal Search results, keep the earlier relations, so manifests compiled
by earlier releases keep their schema hashes.
See [Resource presentation](/en/docs/ai/chat-interface) for `present({ref})`
and [Frame hosts](/en/docs/platform/panels#host-a-provider-owned-resource-page).

Cloud supplies a permanent entry through `cloudResourceHref(ref)` from
`@k2b/cloud/contracts`: `/open/<type>/~<encoded-id>`. The required `~` prefix keeps
IDs such as `.` and `..` intact during URL normalization; the helper supports
the full 512-character resource ID limit. For example,
`{ type: "mail.draft", id: "AbC123" }` produces `/open/mail.draft/~AbC123`.
Core invokes the Type's live reader under the signed-in user's authority and
redirects to its first top-level `open` link. Signed-out users return to the
permalink after signing in. Missing access, unavailable apps and missing
readers or destinations show the same 404 page. Links without `~` also return 404.

These fields serve different boundaries:

| Field | Author and meaning |
| --- | --- |
| Provider `links[].rel: "open"` with `href` | The owning app's root-relative, permission-aware destination |
| Consumer `refs[].href` | Assistant adds the canonical `/open` link for refs with live readers; MCP makes it absolute using the installation's `app.url` |
| CLI `permalink` | An absolute `/open` URL on the selected profile's server, added by `cloudResourceUrl(ctx, ref)` or `withCloudResourcePermalink(ctx, type, resource)` |

Providers keep the strict ref shape and root-relative semantic links. MCP's
advertised output schema accepts its added `refs[].href`; that consumer field
is optional and does not become a provider field. Assistant's
`read_cloud_resource` and MCP's `cloud__resource__read` accept a ref with its
`href` unchanged. A ref whose ID is not well-formed Unicode gets no `href` or
`permalink`. Generic `cld capabilities
read`, `query` and `action` add permalinks for refs with live readers and make
returned semantic links absolute, including links inside resource lists. They
read the catalog for this only when a result names refs; if the catalog is
unavailable, the command warns and still prints the successful result.
Assistant CLI JSON, JSONL, terminal and ACP output make supplied Cloud-relative
Markdown links absolute. Models use supplied links and never construct URLs.

A permalink identifies a resource; it grants no access and contains only its
Type and ID. A CLI must omit a canonical link if its reader requires access the
caller lacks.
See [CLI modules](/en/docs/platform/cli-modules).

### Declare pages for pasted links

Add `pages` to a Type with a canonical reader so Cloud can recognize a pasted
application page as that resource:

```ts
types: {
  note: {
    title: "Note",
    description: "A note in a notebook.",
    reader: "note.read",
    pages: ["/app/inventory/:notebook/notes/:id"],
  },
},
```

Each Type accepts up to eight patterns, each at most 300 characters. Exactly
one `:id` captures the reader's ID, as a whole path segment or query value
(`"/app/inventory/:notebook?note=:id"`). Other `:name` captures match one
non-empty segment or query value. Literal segments and values must match
exactly. Captures are percent-decoded once; malformed escapes are rejected.
All listed query keys must occur once. Extra query keys, a trailing slash,
and fragments do not affect matching.

The match with the most required query keys wins, then the most literal path
segments. Equal best matches for different refs return no result. This lets
an item query override its containing page without guessing between items.

Every pattern must lie under one of the app's declared route prefixes.
Startup validates this, and Core rechecks the live registration. The gateway's
`/app/<id>` ownership and more specific live route owners also apply; an
ancestor prefix cannot capture another app's pages. Pages only
identify a candidate: Core invokes its reader with the caller's authority.
Unknown, missing, forbidden, and unavailable resources all return the same
result, so pasted links cannot bypass authorization or reveal existence.
See [Recognize a pasted Cloud link](/en/docs/platform/resource-references#recognize-a-pasted-cloud-link).
For declaration tests, pass your route prefixes as the third argument to
`compileCapabilityManifest(appId, capabilities, routes)`; without them the
helper checks syntax and reader contracts only.

### Test resource links

Give every Type with a page a reader. In the provider's tests, call each reader
for a caller of every access level that may read the resource. Check its
top-level destination with `assertResourceOpenLink(result)` from
`@k2b/cloud/capabilities/testing`.

A reader must return a page that caller may open: Mail drafts open the composer
for writers and the read view for readers. A denied read returns no link.
Actions that remove a resource or the caller's access to it do not name it in
`refs`.

Older owning-app readers that return only `edit` remain usable: Core accepts a
validated `edit` destination during rollout when no `open` is supplied. Readers
without any destination still work through capability calls but cannot open a
permalink. Update owning apps together with Core; see the
[rollout note](/en/docs/operations/deployment-requirements#enable-resource-permalinks).

### Queries read data

Queries do not mutate application state. Use them for bounded read, list,
filter, or search operations. Filtering, sorting, pagination, and authorization
stay in the application service.

Declare `openWorld` on every Query. Use `true` when it may interact with an
open world of external entities, even if it remains read-only. A web search is
open-world; a lookup limited to the app's own permission-scoped database is
closed-world.

Queries may opt into [Universal Search](/en/docs/platform/search). An app may
publish multiple focused search Queries when it owns distinct resource kinds.
Cloud caps merged results per app, so registering more focused Queries does
not give an app a larger share of the global result set.

A canonical reader is an ordinary Query named by its Type. Its input has one
required resource field named `id`. It may add optional fields for bounded
pagination or content windows, but no other required field. Every
provider-owned `CloudResourceRef` for that Type must use an `id` the reader can
resolve directly. The reader performs the same current authorization as every
other Query.

Use the resource's stable, app-owned public ID for `CloudResourceRef.id`, not
an internal database primary key. The app's canonical reader accepts that value
unchanged and resolves it at the application boundary. See
[Public resource identifiers](/en/docs/data/public-resource-identifiers) when
choosing between an existing domain identifier and a compact generated ID.

Consumers resolve a reader from the current live manifest: find the owning app
from the qualified `ref.type`, find the matching Type, then invoke the Query in
its optional `reader` field with `{ id: ref.id }`. They do not derive a Query
name, persist one beside the reference, or fall back to semantic capability
search.

### Design operations that machines can compose

Capability metadata is part of the machine contract. A person may infer that
two bare IDs belong to different resources from the surrounding UI; a generic
client or agent must not have to guess.

- Start titles with the concrete verb and resource, such as **Search mail** or
  **Read conversation**. Give overlapping operations distinct scopes instead
  of repeating generic words such as “get” or “update.”
- Make the description state the useful boundary: one known resource, one
  mailbox, all accessible mailboxes, or an advanced structured search. When
  one operation is the normal starting point and another is specialized, say
  so directly.
- Describe every opaque input by resource type and provenance. For example,
  write “Exact mailbox ID returned by List mailboxes,” not merely “Mailbox
  ID.” Do not advertise invented sentinel values such as `default` unless the
  schema and implementation actually accept them.
- Return qualified `CloudResourceRef` values for addressable results. A client
  can pass that ref unchanged to the Type's current canonical reader. It must
  never guess a reader name or pass an ID from one resource Type to a reader
  for another Type.
- Keep identity next to each independently usable list result. Prefer
  `CloudResourceView[]` when its fixed projection is sufficient; otherwise use
  clearly typed domain fields and semantic links. Do not make callers
  correlate parallel arrays or infer resource type from a bare `id`.

A common read flow should therefore remain short and typed:

```text
discover focused search -> search -> typed resource ref -> canonical reader
```

Use Universal Search as the normal cross-application or cross-scope search
when its bounded resource-view contract fits. Publish a separate app-specific
search only for materially different semantics such as structured filters,
exhaustive traversal, or a required domain scope. Its title, description, and
input descriptions must make that distinction visible during discovery.

### Design results around the next decision

Choose fields by the task they support, not by the database row they come
from. A mailbox selector may need a name, typed reference, unread count,
and action-needed count. Connection diagnostics and creation timestamps are
useful for administration, but need not appear in every selection result.
Define what counts include and whether they depend on the current actor.

Keep selection results compact. Return enough information to choose a resource
and perform the next operation without reading every candidate separately.
Load full content or specialist details only when the task needs them. Add a
separate browse or content operation only when it provides a useful boundary;
do not create one mechanically for every Type or replace its canonical reader.
Never present a preview as complete content.

Before changing a published result, inspect real consumers, including other
applications, workflows, CLI clients, and Assistant skills. A field that seems
irrelevant to an agent may still support a user-facing feature. Follow
[additive evolution](#evolve-published-local-ids-additively): do not remove
guaranteed fields from an existing operation to make its output smaller.

### Check complete task paths

Start with representative user tasks and trace the operations needed to finish
them. Check both discovery and direct access to a known resource. For example:

- An unknown mailbox needs selection before reading its conversations; a known
  mailbox ID should not require listing all mailboxes again.
- A reply needs the relevant conversation, a draft, and the applicable send
  approval. Return the identifiers needed for that handoff directly.
- Editing a note needs the intended content and a consistent revision, not a
  read of every note in its notebook.

Avoid redundant lookups, but retain resource authorization, necessary
current-state reads, and approval gates. Keep domain rules in the owning
service so HTTP, capability, and UI callers retain the same behavior.

Assistant skills should explain these short task paths and route to specialist
references only when needed. Do not copy the complete operation inventory or
schemas into a second manual. Keep capability descriptions, skill instructions,
and tested workflows consistent.

### Preserve completeness within bounded results

Pagination and content windows must distinguish a complete result from a
bounded part of one:

- Budget the serialized JSON envelope, including metadata, refs, and links,
  against the [contract limits](#write-valid-contracts). Account for UTF-8 and
  JSON escaping, not just character count or the size of `data`.
- Follow `page.hasMore` and `page.nextCursor`, not the number of returned items.
  A byte-limited page can be short; a filtered source page can even be empty
  while more source data remains. Document whether pagination advances through
  source records or emitted results. Never skip records omitted only because
  the output budget was reached.
- Keep cursors scoped to the query and require forward progress. Consumers
  should detect repeated cursors or cycles, not assume a fixed page count.
  If a traversal stops at a work budget, report it as incomplete rather than
  claiming all results were read. A failed read is not an empty result.
- Bound internal scans and fan-out independently of the returned item count.
  Permission filtering or recurrence expansion can require much more work than
  the visible page suggests.
- Mark partial content explicitly. A whole-document replacement needs complete
  source content from one consistent revision or hash. Do not assemble windows
  from different revisions or overwrite from a preview. For partial updates,
  preserve omitted fields server-side and define what explicit `null` and empty
  collections mean. Reject revision conflicts rather than overwriting blindly.

### Review the provider and its consumers together

Before publishing or changing an operation, verify:

- Every retained field supports selection, interpretation, the next action,
  or an existing consumer contract.
- A representative result can feed the next operation's actual input schema,
  without guessing IDs, resource types, or hidden defaults.
- Real consumer projections still accept the result and preserve user-facing
  behavior; use the [manifest evolution check](#evolve-published-local-ids-additively)
  for published contracts as well.
- Focused tests cover the affected permission boundary, pagination progress,
  result limits including refs and escaped multibyte content, and partial-read
  or revision-conflict behavior where applicable.

### Actions change state

Actions declare the mutation's objective behavior:

| Field | Meaning |
| --- | --- |
| `destructive` | `true` when the effect is irreversible or externally visible; `false` for reversible in-Cloud state changes |
| `openWorld` | `true` when the Action may interact with an open world of external entities; `false` when its interaction domain is closed |
| `idempotency` | Retry contract: `none` or `required` |
| `approval` | Optional Cloud client policy: omitted asks each time in a chat; `"rememberable"` offers scoped approval; `"none"` allows autonomous closed-world, non-destructive execution |
| `review` | Optional read-only description of the concrete effect for human review |

Query and Action kinds project to the MCP `readOnlyHint`; `destructive` and
`openWorld` project to the matching MCP hints. `openWorld` is independent of
mutation: a read-only web search is still open-world.

**`destructive` means irreversible or externally visible.** Deleting a record,
sending a message, publishing, sharing outside Cloud, and overwriting content
without an undo path are destructive. A reversible state change the same user
can set back — marking read, marking a favorite, editing tags, changing a status,
or reassigning an owner — is **not** destructive. Choose the label from the
consequence for the user, not from the SQL statement.

Cloud enforces the mechanical part of that rule when it compiles a manifest, so
a violating app fails to start rather than shipping a misleading catalog:

- every `destructive: true` Action must declare `review()` and
  `idempotency: "required"`;
- every `openWorld: true` Action must declare `review()` and
  `idempotency: "required"`, and must not use `approval: "rememberable"`;
- `approval: "rememberable"` must not be combined with `destructive: true`.

An Action that creates a record should also require idempotency. That one is
guidance rather than a compile check, because Cloud cannot tell a create from
an update.

Queries are always retry-safe. An Action with `idempotency: "required"` is
retry-safe because Cloud enforces it (see
[Retry an Action safely](#retry-an-action-safely)); `none` means callers must
not send a key and must not retry after an ambiguous transport failure.

Do not rely on MCP's conservative defaults. Declare these fields explicitly so
the live Cloud catalog remains deterministic. MCP defines annotations as
untrusted hints and does not prescribe an approval policy. Cloud clients may
use trusted app metadata for confirmation, warning, retry, or untrusted-content
treatment, but that behavior belongs to the client. See the official
[MCP ToolAnnotations schema](https://modelcontextprotocol.io/specification/2025-11-25/schema#toolannotations)
and [AI tools and approvals](/en/docs/ai/tools-and-approvals).

`approval` is deliberately optional. Without it, AI Core
asks for every Action call in a chat. `approval: "rememberable"` lets a supporting client
offer an explicit **Approve for this chat** or **Always approve** choice after
showing the Action review. That review must return an opaque, app-owned
`approvalScope`. A remembered choice matches the current actor, qualified
Action, and exact scope, and a chat choice also the chat. Mail now uses per-call
reviews, with a mailbox scope on silent calls. Choose the smallest stable domain in which repeated
calls have the same understandable consequence. A review may omit
`approvalScope` for arguments whose consequence should be confirmed every time,
for example a Files copy into another storage base or into a publicly shared
folder or a Spaces task with assignees. Mail moves to Trash use a silent shared
policy because the conversation can be moved back.
Cloud rejects this policy on `openWorld` Actions, on `destructive` Actions, and
on Actions without a `review`. It does not weaken app-side authorization, input validation, audit,
or concurrency checks, all of which still run for every invocation.

Personal Code versions check their mandate and the app's current policy and
review before running an Action. The review can narrow authority and require a
person's approval; a version mandate cannot override it. See
[Code version mandates](/en/docs/identity/background-mandates#code-version-mandates).

People decide [Action approvals](/en/docs/identity/approvals) in the chat,
an app, or Cloud's approval lists.

Use remembered approval only for bounded, repeatable changes where future
calls of the same Action are an understandable extension of the user's choice,
such as editing a draft, marking a conversation, or updating a task. Do not use
it for deletion, external communication, permission changes, financial or
legal commitments, or other effects whose target and consequence should be
confirmed every time.

None of the metadata replaces application-side authorization. The owning app
must authorize both an optional review and the eventual Action against current
state.

Record security-sensitive mutations with [Audit events](/en/docs/platform/audit-events).

The [Code SDK](/en/docs/platform/code-sdk) generates target-specific handles
from these contracts, with typed refs and idempotency keys.

### Name the resource an operation acts on

Declare `target` when an Action acts on a resource. It names a local Type of
this application. The caller supplies a resource ID for that fixed type;
it cannot choose another type or containment level. A Query may also declare a
target when it reads exactly one container. An operation without a target acts
at application level. Every Action with resource ID input must declare a target,
except Actions implementing a shared provider role, which keep that role's input
contract, and the platform-generated access Actions described below. Foreign
provider-owned refs and selectors inside an application-wide document also stay
in input: they do not select a resource owned by the Action provider to mutate.
The platform's `core.code.owner.project.install` uses its shared owner reference
in input: the foreign provider owns that resource, and Core checks its live
manager permission before creating or reading the Code project.
Third-party application authors follow the same contract; `code: false` alone does not
exempt a resource Action.
Canonical resource readers, Universal Search, Action outcome checks and shared
file, calendar, app-status and discussion provider contracts supply only their existing
domain input. They cannot declare `target` or `refs`; publish a separate Query
when an explicit caller needs a container target. Consumer contracts may name
a fixed local `CapabilityContract.target`; the provider must match it exactly
without additional refs. The contact directory's create Action uses `book`.

```ts
actions: {
  "contact.move": {
    target: "book",
    refs: { targetBookId: "book" },
    title: "Move contact",
    description: "Move a contact to another book.",
    input: z.object({
      contactId: z.string().describe("Contact in the source book."),
    }).strict(),
    data: z.object({ id: z.string() }).strict(),
    destructive: false,
    openWorld: false,
    idempotency: "required",
    run: async (input, context) => {
      // target and refs have been checked against this declaration.
      if (!context.target || !context.refs?.targetBookId) {
        throw new Error("Contact move requires source and destination books");
      }
      return moveContact(input.contactId, context.target.id, context.refs.targetBookId.id, context);
    },
  },
},
```

The main resource ID belongs beside `input`, not inside the domain input.
Keep IDs for contained objects in `input`, and check in the owning service that
they belong to `context.target`. Check every member of a batch. A Type's
existing `container` describes containment; it does not perform this check or
grant access.

Use `refs: { fieldName: "localType" }` only for additional targets. Each field
is exactly one required resource, never a list. Both `target` and every ref
type must be declared in the same application. References grant no permission;
the owning service must authorize all affected resources.

Declare `code: false` on an Action whose domain effect reaches another
application. It records that the Action is unavailable to resource-owned Code;
personal Code retains its person's authority. Code consumers enforce this
marker when offering operations. It does not change ordinary person calls or
replace the Action's service authorization.

A Query may declare `code: false` too: the Code SDK leaves it out and the bridge
refuses it for every Code.

An app-wide Query that takes the resource it reads in its input declares
`inputRefs: { baseId: "base" }`: each named top-level string field holds the ID
of a resource of that local Type. Code page hosting checks those resources for
each visitor like a target
([Who may see what a page read](/en/docs/platform/code-sdk#who-may-see-what-a-page-read)).
The declaration grants nothing; the Query still authorizes its caller. Pulse
declares it on `sql.run`, `source.list`, `alert.list`, and `alert.read`. Pulse
also offers target forms such as `base.sql.run`.

Call the public client with explicit coordinates:

```ts
await invokeCapability({
  appId: "contacts",
  capabilityId: "contact.move",
  kind: "action",
  target: { type: "contacts.book", id: sourceBookId },
  refs: { targetBookId: { type: "contacts.book", id: destinationBookId } },
  input: { contactId },
  idempotencyKey: `move:${contactId}:${revision}`,
}, caller);
```

HTTP uses the same `{ target, refs, input }` body. `reviewCapabilityAction`
accepts the same coordinates. `run`, `review`, and app-authorized handlers
receive validated `context.target` and `context.refs`. These context fields
are optional because application-wide operations have no resource target.
Supplying an undeclared target, the wrong resource type, extra ref fields, a
list, or a missing declared ref fails with `VALIDATION_FAILED`.

The generic CLI's `query`, `action` and `review` commands accept `--target`
as a resource-reference JSON object and `--refs` as a named reference map.
`--input` continues to contain only domain input:

```bash
cld capabilities action contacts contact.move \
  --target '{"type":"contacts.book","id":"source"}' \
  --refs '{"targetBookId":{"type":"contacts.book","id":"destination"}}' \
  --input '{"contactId":"contact"}' --idempotency-key move-contact-1
```

Chat and MCP tools remain flat: the example has `book`, `targetBookId`, and
`contactId` fields. The main field uses the declared Type name; refs retain
their field names. Collisions with another target field, a domain input field,
or reserved Action metadata (`idempotencyKey`, `approvalReason`) fail when the
tool schema is generated, including at application startup. Tool names such as
`contacts__action__contact.move` are transport encodings of
`contacts.contact.move`, never capability IDs in a normalized call.

#### Share a normalized call and digest

`NormalizedCapabilityCall<Input>` and `NormalizedCapabilityCallSchema` from
`@k2b/cloud/contracts` define the durable JSON contract:

```ts
{
  capability: "contacts.contact.move",
  target: { type: "contacts.book", id: sourceBookId },
  refs: { targetBookId: { type: "contacts.book", id: destinationBookId } },
  input: { contactId },
}
```

An application-wide call uses `target: null` and `refs: {}`.
`normalizeCapabilityCall(appId, operation, body)` from
`@k2b/cloud/capabilities/server` checks the coordinates against a live operation.
It leaves domain input validation to the operation's schema.
`capabilityCallFromTool(appId, operation, args)` converts flat tool arguments;
`capabilityToolInputSchema(operation)` generates their schema, and
`capabilityInvocationBody(call)` returns the HTTP body.

`capabilityCallDigest(call)` from the same server entry point returns a
SHA-256 hexadecimal digest of the complete normalized call. It sorts object
keys recursively, preserves array order, and excludes transport metadata.
Validate domain input before hashing. Changing the capability, target, a ref,
or domain input changes the digest. Review, approval snapshots, execution and
idempotency use these same coordinates. Approval services receive the complete
normalized call as their `input`, so `approvalArgsDigest(call)` equals
`capabilityCallDigest(call)`.

Application-wide operations with neither `target` nor `refs` retain their
input-only approval and idempotency hashes. The repository's
`capability-targets` rule now fails on ID-like input fields without a target;
there is no report-only mode. It checks declarations, not resource permissions.

The repository check reviews the following domain-input exceptions in this
workspace; this list does not replace shared provider role contracts:

- `gateway-ops.app-status.forget` keeps `appId`, as required by the shared
  [app-status contract](/en/docs/platform/app-status). The app being forgotten
  is not a resource Type owned by the status provider.
- `chat.discussion.post` keeps `ref.id`, whose Type is chosen by the foreign
  discussion provider. Chat cannot declare that Type locally. See
  [item discussions](/en/docs/platform/chat-discussions#action-targets).
- `spaces.calendar-invitation.response.commit` keeps `mailboxId`, `messageId`
  and `draftId` to correlate a foreign Mail response. Spaces resolves the linked
  event and rechecks its access before recording the draft; `code: false` keeps
  this cross-application workflow out of resource Code.
- `core.code.policy.update` keeps `definition.rules[].groupId`: these select
  rules in the installation-wide policy document, not groups to mutate.
  Code version and execution Actions instead target `core.code`.

All four declare `code: false`. The check exempts only those named fields on
those operations; another ID field or removal of `code: false` fails it.

The retired `code.access.` namespace remains reserved and unavailable to Code,
including when an old catalog still advertises it.
Shared provider contracts continue to use their published shapes. Do not
invent a local resource Type to re-label a foreign resource as the provider's.
See [Roll out capability targets](/en/docs/operations/capability-targets) for
upgrade order and existing-data migration.

### Retry an Action safely

Idempotency is a platform mechanism. Applications write no claim code, no
receipt table, and no replay branch: they implement the Action once and Cloud
guarantees that one `Idempotency-Key` produces at most one effect.

The caller sends a stable `Idempotency-Key` header with every
`idempotency: "required"` Action, and reuses the exact same key and input to
retry it. Before forwarding, the dispatcher claims
(app, capability, owner, key) together with a hash of the canonical
input, and resolves that claim once the outcome is known:

| Situation | Result |
| --- | --- |
| First call | Forwarded once; a definitive success is stored |
| Retry of a stored success | The stored status and body are replayed without forwarding, its view for the [level](/en/docs/platform/capability-views#view-levels) of the caller who retries |
| Same key, different input | `409 IDEMPOTENCY_CONFLICT` |
| A concurrent attempt is still running | `409 IDEMPOTENCY_IN_PROGRESS` |
| An earlier attempt lost its answer | `409 IDEMPOTENCY_UNCERTAIN` |

The owner is whoever's rights apply. A person in the browser, their personal API
keys and their OAuth sign-ins are one owner. So a request that began in the browser
and is repeated with a key runs once, also when both arrive at the same moment or
when the first key has ended. An account with rights of its own is an owner of its
own, also when it belongs to a person. An application that calls for itself is one
too.

A failure that proves nothing happened — a `4xx` from the app, or a dispatcher
rejection before forwarding — releases the key, so a corrected retry runs
normally. A timeout, transport failure, or unusable response freezes the key as
uncertain; the outcome is genuinely unknown, so Cloud never re-forwards it and
the caller must read the current state with a Query before deciding.

Stored responses larger than 256 KiB are not retained; replaying one returns
`IDEMPOTENCY_UNCERTAIN` with a "result not retained" message. A caller gets the
same answer when the first call came with a stronger credential of the same
owner, for example the browser or a full API key, and the retry with an OAuth
sign-in or an older key that has only the scope `write`. Cloud does not run the
call again. Claims expire 24
hours after they are created, pruned by the same maintenance that prunes
execution history. Reuse a key only to retry the same call.

An upload that an Action reserves stays with the sign-in that reserved it. Another
sign-in of the same person gets the stored result, but cannot use its upload
address.

In versions before this one, the browser and the API keys of a person had claims of
their own. In the first 24 hours after the update, such a claim still counts for the
person. If the browser and a key both ran the same key before the update, a repeated
request gets `IDEMPOTENCY_CONFLICT`, runs nothing and returns neither result.

### Describe an Action before it runs

Use one test: if a client chooses to ask before execution, can a person identify
the target, change, and consequence from the parsed Action arguments alone? If
not, add `review`.

A review is normally useful when:

- opaque IDs need current names, labels, or values;
- an update needs a before-and-after comparison;
- external communication, publication, permission changes, or destructive
  work needs a concrete consequence;
- a bulk Action needs a bounded count and representative targets;
- large or encoded input such as a document, attachment, or calendar payload
  needs a readable summary.

Cloud's built-in providers add a review to every `destructive` or `openWorld`
Action so a client can present concrete targets and consequences before asking
for approval. Third-party apps may opt into reviews independently, but should
follow the same rule when their Actions need human approval. Do not add reviews
to closed-world, exclusively additive Actions merely to repeat the title or
serialize the same arguments differently; that creates confirmation fatigue
without adding useful context.

An Action can explicitly declare `approval: "none"` for autonomous execution.
The compiler accepts this only for non-destructive, closed-world Actions. AI
execution then skips review and confirmation; normal authorization, validation,
idempotency, and delegated mandate restrictions still apply. Only in
[the chat of a team agent](/en/docs/ai/tools-and-approvals#approve-capability-actions)
does such an Action ask as well. Omitting `approval`
keeps the default confirmation behavior. Use `rememberable` when users should
choose whether to approve future operations in the same scope.

Legacy Actions without a policy return this deprecated type:

```ts
type CapabilityActionReview = {
  message: string;
  details?: Array<{
    label: string;
    value: string;
    display?: "inline" | "block";
    format?: "date" | "date-time" | "markdown";
  }>;
  links?: CapabilitySemanticLink[];
  approvalScope?: string;
};
```

`message` states the consequence. `details` lists the concrete values a person
should check. Omit `display`, or use `inline`, for concise fields. Use `block`
for bounded long-form plain text such as a proposed message body. `links`
reuses the existing root-relative, same-origin semantic links so the person can
inspect or edit the resource in its owning app.

`approvalScope` is omitted for one-time approvals. When the Action declares
`approval: "rememberable"`, it is what a person can remember; a review without
it asks for that call every time in a chat. It is an opaque identifier interpreted by
the owning app, not a permission grant or a replacement for current access
checks in `review` and `run`.

The owning app chooses date semantics without pre-formatting for one locale:
use `format: "date"` with an exact `YYYY-MM-DD` calendar date or an RFC 3339
instant whose time should be hidden. Use `format: "date-time"` when both date
and time matter. Clients render those values in the viewer's locale and convert
instants to the viewer's timezone. Omit `format` for ordinary text, including
relative descriptions such as an undo window.

Block review details may use `format: "markdown"` for readable emphasis and
paragraphs inside the standard approval UI. Set `display: "block"` and escape
dynamic text before composing Markdown. Plain text remains the default.
Images are not loaded in approval details.

The shape is intentionally fixed. Reviews have no app-defined schema, title,
icon, severity, arbitrary JSON, HTML, refs, pagination, or executable
controls. `display` is only a layout hint, and `format` selects date formatting
or block Markdown; neither changes the value's trust. Clients derive
the title and app presentation from the live manifest and registry in the
reader's locale, and derive
warning treatment from `openWorld` and `destructive`. Treat every review value
as untrusted content; render plain text escaped and
Markdown through the shared safe renderer and keep semantic links as links rather than
flattening them into text.

Cloud bounds a review to a 1,000-character message, 20 details with a
120-character label and 10,000-character value, and 10 semantic links. For
larger content, return a useful bounded description and an `open` or `edit`
link to the complete resource.

The callback receives the Action's parsed input and normal
`CapabilityExecutionContext`. It must only read, validate, and authorize; it
must not mutate state, perform an external effect, manufacture approval, or
change the Action input. Return normal capability errors when the target is no
longer available or reviewable.

A successful review is presentation, not permission or proof of user intent.
The Action still revalidates its input, authorization, version or revision,
and domain invariants in `run`. If reviewed state changes before execution,
fail the Action rather than applying a different effect.

Cloud reviews an approved call again directly before it runs and compares the
result with the review the person approved; see
[Action approvals](/en/docs/identity/approvals). Return the same review for the
same input and unchanged state: no current time, counters, or random values.
Otherwise every approval of the Action asks again. The repeated review protects
only what it shows, so an Action that refers to changeable state, such as a
draft, also carries the expected revision in its input.

### Describe each call with policy and typed slots

New applications can declare `policy` and return `CapabilityActionCallReview`.
The old `approval`, `CapabilityActionReview`, and
`presentation.sentences` contracts are deprecated and will be removed with the
next major release. Existing applications keep working in this release.

Upgrade **Core and every application that calls Actions** (at least Assistant
and Capabilities) before an application returns new reviews or receipts. An
older Core can discover the Action through its derived `approval`, but older
Core and caller versions reject these new result shapes.

Choose the widest reach of a silent Action:

| Policy | Meaning |
| --- | --- |
| `{ silent: "you" }` | Only the person sees the result |
| `{ silent: "draft" }` | A private draft that takes effect through a later Action that asks |
| `{ silent: "shared" }` | Other people can see the result, including content later chats or routines read |
| `{ silent: "you", routines: false }` | A silent Action that routines must never receive as a grant |
| `{ ask: reason }` | Ask for every call in a chat, with a Cloud-owned reason line |

The reason codes are `sends`, `deletes`, `cannot_undo`, `involves_people`,
`changes_access`, `keeps_working`, `sensitive`, and `app_asks`. The app chooses
the code; Cloud supplies its English or German text. An unknown language uses
English frame words while retaining that review's locale for Intl formatting.

By default, `silent` asks on the first call and lets the person remember
approval for its scope. For low-risk, reversible changes such as creating
a calendar event, use `policy: { silent: "shared", chat: "automatic" }`.
In a signed-in personal Assistant turn, a live review with a `scope` and
no `ask` then runs without a prompt. A submitted form with fixed `input`
still asks, because the form did not show that value. The app still checks
access on every call. Return `ask: "involves_people"` when the same operation would notify
an assignee. In a chat, a review with `ask` always requires a decision, even for a
remembered scope. Use asking policies for sending and deleting. There, each
of these calls needs its own approval: no remembered choice, automatic chat
Action, [submitted form](/en/docs/platform/capability-views#forms) or
unattended run replaces it. A person who manages an agent may still
[allow that agent to do it alone](#what-an-agent-may-do-alone).

If several reasons apply to one call, `review()` returns
[`changes_access`](#say-when-an-action-changes-access). It is the only reason
that always makes an agent ask.

Only silent policies on Actions with `idempotency: "required"` accept
`chat: "automatic"`. The key protects each call if the worker restarts.
The setting grants no background rights. [Upgrade manifest readers first](/en/docs/operations/deployment-upgrades#upgrade-assistant-action-policies).

Declaration rules apply at `app.start()`:

- Declare either `policy` or `approval`, never both. A policy requires `review`.
- `destructive: true` or `openWorld: true` requires an asking policy, a review,
  and `idempotency: "required"`.
- Asking with `sends` or `deletes` requires `idempotency: "required"` even when
  both effect flags are false.
- `routines` may only be the literal `false`, and only on a silent policy.
- Unknown policy fields, reasons, and reaches fail startup.

A policy review contains `locale`, `sentence`, and `slots`. Its five required
forms are `action`, `running`, `done`, `confirm`, and `decline`. Optional
`rejected`, `notRun`, and `short` forms override Cloud's defaults. The `action`
form omits the question mark; Cloud supplies it. Keep the forms in the app's
localized message catalog and return the locale actually used for all forms.

Slots are typed values:

| Kind | Fields and bounds |
| --- | --- |
| `object` | `title` (1–200), optional resource `ref`, `icon`, and `gone: true` after deletion |
| `place` | `title` (1–200), optional `ref` and `icon` |
| `person` | `people` (1–20); each has a name or address, optional UUID `userId`; optional `total` from the listed count to 100,000 |
| `time` | `start`, optional `end`, `format: "date"` or `"date-time"`; real calendar dates or RFC 3339 instants with offset, end not before start |
| `count` | Integer `value` (0–1,000,000,000) and localized `noun` forms; `other` required |
| `text` | `value` (1–200) rendered as ordinary text |

Person names have at most 200 characters, as long as a mail display name, and addresses 320. Icons use
`ti ti-<name>`. Each noun form has 1–40 characters. `gone` is valid only on an
object. A chip shows at most 40 characters, cut in the middle to preserve file
extensions. People show up to three names plus a count of the rest. Plain text
includes addresses and quotes object and place titles. Counts use the review's
plural rules. Calendar days never shift with time zones; instants use the
reader's explicit time zone. Plain text is bounded to 400 characters.

`actionReview` is available from `@k2b/cloud/capabilities` and its `/server`
entry point. It builds and validates the review without performing I/O. Literal
forms enforce exactly the slot names in `sentence.action`: a missing slot,
an extra slot, or another form introducing a new name is a type error. A
catalog typed as plain `string` falls back to a string-keyed slot record.

```ts
import { actionReview } from "@k2b/cloud/capabilities";

const forms = {
  locale: "en",
  sentence: {
    action: "Transfer {amount} {item} to {to}",
    running: "Transferring {amount} {item} to {to}",
    done: "Transferred {amount} {item} to {to}",
    confirm: "Transfer to {to}",
    decline: "Keep item",
  },
} as const;

const review = actionReview(forms, {
  amount: { kind: "count", value: 2, noun: { one: "unit of", other: "units of" } },
  item: { kind: "object", title: "Dock" },
  to: { kind: "person", people: [{ name: "Lea Berg", address: "lea@example.com" }] },
});
```

Optional review fields describe this call:

| Field | Purpose |
| --- | --- |
| `view` | The thing being changed, as view blocks; see [Capability views](/en/docs/platform/capability-views#approvals) |
| `consequences` | Up to six `{ text, slots?, mark? }` sentences; mark a consequence `added` or `removed` |
| `ask` | Ask for this call with a reason, on either policy; overrides the declared reason |
| `reach` | Narrow a silent policy's reach, in order `you < draft < shared`; invalid on an asking policy |
| `effects` | Integer 1–1,000 for the number of changes in a batch; callers otherwise assume one |
| `check` | `{ query, input }`: a same-app Query that returns `CapabilityActionCheckSchema`, with valid Query input |
| `scope` | Stable app-owned domain (1–200 characters) for remembered approval; grants no permission |
| `links` | Up to ten semantic links to inspect the reviewed revision |

After an unknown Assistant Action outcome, Core runs the review's `check` Query
once: `done` shows its receipt, `not_done` shows not run, and `pending` keeps the
unknown line. A failed check also stays unknown; **Check again** repeats only
the Query, never the Action, and without `check`, no repeat button is offered.

The `view` shows the complete thing the person approves: a `Draft` for a
message or page the person may still change, or `Detail`, `Table`, and `Text`
blocks for an event, a task, a file, a rule, or changed fields. The mapping
from the former preview shapes, the limits, and the `Draft` rules are in
[Capability views](/en/docs/platform/capability-views#approvals).

A **sends review must be complete**: its view shows the effective sender,
every recipient class and attachment, a scheduled send time, and the app's own
safety warnings. The application is responsible for supplying them
truthfully. A `Draft` in a `sends` review must carry the sender as a `From`
(or `Von`) context row.

Both the application and Core use the same validation function. Invalid reviews
or receipts follow the existing `INVALID_APP_RESPONSE` path; a dispatched
Action without retry safety retains the unknown-outcome behavior. Validation
also checks:

- Placeholders use `{name}` matching `^[a-z][A-Za-z0-9]{0,31}$`; other braces
  are invalid. Every `{name}` names a slot; `action`, `running`, and `done`
  each name every slot.
- At most six slots and three chip occurrences in `action`. Templates have at
  most 200 characters; `short` has at most 60. Each button names at most one
  slot and renders to at most 40 characters. Button object titles and the
  name of a single person are cut to 24 characters; a group of people renders
  as a count.
- Sentence forms, slot strings and consequences reject controls, invisible
  format characters and line separators, except zero-width joiners (U+200D)
  in `text` slot values. These strings must be well-formed
  Unicode: do not split a surrogate pair when shortening one. A view preserves
  the original code units of its text.
- The review locale is canonical BCP 47 and belongs to the app's presentation
  locales or falls back to one through its locale ancestors.
- The serialized review is at most **32 KiB of UTF-8 JSON** without its
  `view`, including all slots and consequences.

#### Supply the complete proposed content

When the proposal is unsaved, or a resource link cannot reproduce exactly what
the person approves, put the complete proposed value in the review's `view`.
The view is bounded to **16 MiB of serialized UTF-8 JSON** (a view with a
`Draft` to 256 KiB). An oversize view fails before approval; never shorten it
or substitute a saved older version. Attachment bytes do not belong in a view.
Cloud displays control and invisible characters visibly, without changing the
stored value or digest. The view participates in the approval digest.

Review responses have a dedicated bound of 16 MiB plus the 32 KiB review and
JSON structure. Ordinary Query and Action results retain their 256 KiB limit.
Direct `reviewCapabilityAction()` calls return the full bounded review without
creating an approval or application object. `cld capabilities review <app-id>
<action-id> --input <json>` prints the review as JSON.

Cloud persists the full snapshot in its existing approval and chat records.
Lists, chat history and streams carry a view of at most 32 KiB inline; a larger
one is replaced by a Cloud-generated `contentRef: { href, digest }`, which
providers must not supply. Read that exact bound view with
`readCapabilityReviewContent(ref, options)` from `@k2b/cloud/capabilities`. The helper accepts the normal HTTP client options and
an abort signal, validates the route and response, and disables caching.
The reference grants no access. See [approval readers](/en/docs/identity/approvals#approval-routes)
for authorization and [storage and upgrades](/en/docs/operations/deployment-requirements#store-complete-action-review-content).

Use `assertCapabilityReview(review, context?)` and
`checkActionReviewMessages({ locales, forms, slots })` from
`@k2b/cloud/capabilities/testing` in one test per locale. The first throws with
the issue list; optional context also checks the declaration, locale set, and
check Query. The catalog check reports missing required forms, sentence-rule
violations, and questions longer than 80 visible characters, counting chip
labels and the question mark. The 80-character bound is a catalog check, not a
runtime rejection rule. Keep fixtures deterministic with fixed dates.

`capabilityReviewRememberScope(review, approval)` and
`capabilityReviewView(review, { timeZone })` are transitional helpers for
surfaces that still read the legacy shape, available from
`@k2b/cloud/capabilities` and `@k2b/cloud/capabilities/server`.
The former resolves a rememberable scope and the latter supplies legacy
message, detail, and link fields; both will be removed with the next major.

#### Result forms for automation history

An app can word confirmed automation effects with `presentation.results`, keyed
by Action local ID. A form has `text` (up to 200 characters), an app-local
`targetType`, and `kind`, the localized resource noun (up to 80 characters).
Only the optional `{target}` token is supported. Core replaces it with
that noun and the current authorized title, or the noun alone when the reader
cannot see the target. Raw input, response titles and identifiers never fill it.

```ts
presentation: {
  baseLocale: "en",
  results: {
    create: { text: "Created {target}", targetType: "task", kind: "task", countText: "Tasks created" },
  },
  translations: {
    de: { actions: {
      create: { result: { text: "{target} angelegt", targetType: "task", kind: "Aufgabe", countText: "Aufgaben angelegt" } },
    } },
  },
},
```

The target must be unambiguous among the successful result's `refs` and the
call's target, matching the declared Type. Translations retain that Type.
Core snapshots the forms and identities in the call's settlement write; it
resolves names and open links through the reader's identity each time history
is read. Use a result form only when a successful call proves that outcome.
Queued or scheduled work must say that, rather than claim completion. Missing
forms or ambiguous targets produce the Action title and its invocation count.
This metadata does not change approvals, authority, or the result envelope.
An optional `countText` supplies a translated plural result label, such as
“Tasks created”, beside a separate weekly count. It is plain text without
tokens or target names and is stored with the same effect evidence. Older
records without this label retain the explicit “Action · n times” fallback;
Cloud does not infer plural outcome wording from an Action title.
Third-party applications use the same contract as built-in applications.

#### Receipts and outcome checks

An Action result may return `receipt: { text, slots? }`, reusing the same slot
and sentence rules; a result shows what it did in its own `view`. Every receipt slot must appear in its
text; its slots belong to the receipt itself. Receipt completeness uses the
result's top-level links. A Query result must not contain `receipt` in its
envelope. Query data may use `CapabilityActionCheckSchema`, returning
`{ outcome: "done" | "not_done" | "pending", receipt? }`. Mail uses the dedicated
`draft.send.check` Query to read the delivery state for an exact draft revision;
queued or accepted delivery does not claim that the email has been sent.
Mail send reviews link to a revision-checked read view of the complete rendered
message, including its signature and generated attachments. A changed draft
returns a conflict instead of substituting newer content.

The five `CapabilityActionOutcome` states are `running`, `done`, `rejected`,
`not_run`, and `unknown`. A done result uses its receipt when supplied, otherwise
the review's `done` form. Rejected and not-run outcomes use the corresponding
forms or Cloud's fallback; an unknown outcome uses Cloud's uncertainty frame.
A queued message's receipt says “queued” or “scheduled”, never “sent” before
that is known. The check contract lets a later consumer settle an unknown
outcome; declaring it does not itself run a reconciliation or retry.

#### Mixed versions and Code grants

Manifests publish policies in an optional top-level `policies` map keyed by
Action local ID, with sorted keys. Action entries carry derived approval:
`silent` becomes `rememberable`, `ask` omits `approval`, and both advertise
`review: true`. A manifest without policies keeps its earlier hash. Older
readers ignore the new top-level map and keep discovering every Action.

This release drops an Action whose policy is unreadable, disagrees with its
derived approval or review flag, or declares silent destructive/open-world
work. A policy for an unknown Action is dropped. Producers remain strict.
Consumers use `capabilityActionPolicy(manifest, localId)` from
`@k2b/cloud/contracts` to resolve the policy.

Code versions require an explicit silent policy that permits routines; legacy
`approval: "rememberable"` alone is insufficient. Their provider repeats the
review before the Action runs and refuses per-call `ask` or failed reviews.
Version approval never overrides `ask` or `unattended: false`. See
[Code version mandates](/en/docs/identity/background-mandates#code-version-mandates).

#### Migrate an application

1. Upgrade Core and the applications that call Actions (at least Assistant and
   Capabilities) first, then rebuild the app with this release of `@k2b/cloud`.
2. Replace `approval` with `policy`, choosing the widest reach or the reason
   why the Action asks. Keep the existing effect flags and retry safety.
3. Move catalog sentences into the review forms for every supported locale.
   Return typed slots and, where useful, a `view`; delete the migrated
   `presentation.sentences` entries.
4. Replace `approvalScope` with `scope`. On silent Actions, use per-call `ask`
   where a chat always needs confirmation and `reach` where the call is narrower.
5. Add a receipt or use the review's `done` form. Set `effects` for batch work
   and add a check Query for sending or deleting when the outcome can be read.
6. Test each locale with the helpers above. The manifest evolution check
   accepts the one-time move from rememberable approval to silent or asking
   policy, and from omitted approval to asking policy.

For the `item.transfer` Action, the review callback changes from:

```ts
approval: "rememberable",
review: async (input) => ok({
  message: `Transfer ${input.quantity} × ${input.itemName}`,
  approvalScope: "inventory",
}),
```

To an asking policy using the forms shown above (the rest of the Action stays
in its declaration):

```ts
policy: { ask: "involves_people" },
review: async (input) => ok(actionReview(forms, {
  amount: { kind: "count", value: input.quantity, noun: { one: "unit of", other: "units of" } },
  item: { kind: "object", title: input.itemName },
  to: { kind: "person", people: [{ name: input.recipient }] },
})),
```

For a multilingual app, resolve `forms` once from the app's catalog using
`context.locale`. The German action form would be
`"{amount} {item} an {to} übergeben"`, with matching running, done, confirm,
and decline forms.

### Say when an Action changes access

Ask for each Action: is there a person, a group, a service account, or a visitor
without an account who can see or change something afterwards and could not
before, or the other way round? Only your app knows. Cloud cannot see it, and
without your answer an agent may do it alone.

| Changes access | Does not change access |
| --- | --- |
| Somebody gets or loses access through a grant or an assignment | New content at a place that others can already read, such as a comment, an upload, or a copy |
| Something that exists moves to a place with other readers | A move within a place where everything has the same readers |
| Something can be read without signing in, or a public link stops working because of a move or a new name | Deleting, which has a reason of its own, and restoring to the old place |
| A page, a form, a feed, or a link opens or closes because of a state, such as when paused Code resumes and its pages can be opened again | A state that changes only what the same people see, such as a task marked as done |

For example, moving a contact to a book that other people can read changes
access. Adding a note to that contact does not: whoever reads the contact can
already read its notes.

Declare the answer in one of two ways:

- **Every call changes access:** `policy: { ask: "changes_access" }`.
- **Some calls do:** give the Action the policy that fits the other calls, and
  let `review()` compare who has access before and after. Return
  `changes_access` before every other reason:

```ts
const ask = change.access ? "changes_access" : change.notified ? "involves_people" : undefined;
return ok(actionReview(forms, slots, ask ? { ask } : { scope }));
```

Only a review with a `sentence` can name a reason, and it needs a `policy`. If
your app cannot tell whether the readers differ, return `changes_access`.

Say in `consequences` who gains and who loses access. A `person` slot shows up to
three names and counts the others. Every sentence has to be true for each person.
Somebody in a group can keep access through another group, so compare people or
say with whom something is shared before and after. Name people only to somebody
who may already see who has access. Otherwise say only that access changes. Cloud
runs `review()` again before the call. When its answer differs from the one the
person approved, Cloud asks again.

In this repository, `scripts/checks/capability-access-changes/actions.ts` holds
the answer for every Action of the built-in applications. The rule
`capability-access-changes` compares it with what the application declares.

### What an agent may do alone

For each Action and Query of your app, an agent gets one of three answers:

| Answer | What the agent does |
| --- | --- |
| `auto` | It does it alone |
| `ask` | It asks a person first |
| `never` | It never does it |

Your app suggests the answer through what it already declares, and you need no
new field. A person who manages the agent can set another answer for an
operation. The setting holds for the whole agent, not for single places,
recipients, or amounts.

| Your app declares | Suggestion | A person can set |
| --- | --- | --- |
| A Query | `auto` | Every answer |
| An Action with a silent policy | `auto`, but `ask` if `review()` returns `ask` for this call | Every answer |
| An Action with `{ ask: reason }` | `ask` | Every answer |
| An Action without a policy, also with the old `approval` | `ask` | Every answer |
| An Action with `{ ask: "changes_access" }` | `ask` | `ask` or `never` |
| An Action with `unattended: false` | `never` | Nothing |

**A person may let an agent send or delete without a question.** The answer
`auto` replaces every reason for asking except `changes_access`, also a reason
that `review()` returns for one call. If your app must prevent this, declare
`unattended: false`. Then no agent ever does the Action, and no Code version or
background mandate runs it.

**A call that changes access always asks.** Your app has to
[say so](#say-when-an-action-changes-access).

**A call without a review asks.** If the Action has a `review()` and it fails,
the agent asks even if a person has set `auto`. A review in the old form, with
only a `message`, counts as a review without an objection. It cannot say that a
call changes access, so give such an Action a policy.

**A new meaning ends `auto`.** When you
[raise the `revision`](/en/docs/platform/capability-contracts#reuse-a-local-id-with-a-new-meaning), `auto` no longer
counts and your suggestion applies again. The settings `ask` and `never` stay.
A new Action has no setting and follows your suggestion.

## Write to a Gustav chat

See [Write to a Gustav chat](/en/docs/platform/capability-contracts#write-to-a-gustav-chat).

## Write valid contracts

See [Write valid contracts](/en/docs/platform/capability-contracts#write-valid-contracts).

### Keep contracts at the owning boundary

See [Keep contracts at the owning boundary](/en/docs/platform/capability-contracts#keep-contracts-at-the-owning-boundary).

### Evolve published local IDs additively

See [Evolve published local IDs additively](/en/docs/platform/capability-contracts#evolve-published-local-ids-additively).

### Reuse a local ID with a new meaning

See [Reuse a local ID with a new meaning](/en/docs/platform/capability-contracts#reuse-a-local-id-with-a-new-meaning).

### Read manifests from other Cloud releases

See [Read manifests from other Cloud releases](/en/docs/platform/capability-contracts#read-manifests-from-other-cloud-releases).

## Return structured results

See [Return structured results](/en/docs/platform/capability-contracts#return-structured-results).

### Show the result to people

See [Show the result to people](/en/docs/platform/capability-contracts#show-the-result-to-people).

### Result envelope

See [Result envelope](/en/docs/platform/capability-contracts#result-envelope).

### Refuse a caller that is not a person

Some operations exist only for people, such as a personal reminder. When a
service account without a person calls one, no grant changes the outcome, so
do not answer 403 or 404: Cloud reads those from an operation as a missing
right, and the Code page then offers **Give access**. Answer with status 400
and code `ONLY_FOR_PEOPLE`, before you look up any resource:

```ts
return fail({ code: "ONLY_FOR_PEOPLE", status: 400, message: "Personal reminders are only for people" });
```

Translate `message` for direct callers. Code receives only the code and the
status, and the Code page shows the refused call as **Only for people**.

## Deadlines and cancellation

See [Deadlines and cancellation](/en/docs/platform/capability-invocation#deadlines-and-cancellation).

## Invoke capabilities

See [Invoke capabilities](/en/docs/platform/capability-invocation#invoke-capabilities).

### Read from another capability handler

See [Read from another capability handler](/en/docs/platform/capability-invocation#read-from-another-capability-handler).

### Call Core from server-side code

See [Call Core from server-side code](/en/docs/platform/capability-invocation#call-core-from-server-side-code).

### Call as the application

See [Call as the application](/en/docs/platform/capability-invocation#call-as-the-application).

### Cloud MCP

See [Cloud MCP](/en/docs/platform/capability-invocation#cloud-mcp).

### Execution history

See [Execution history](/en/docs/platform/capability-invocation#execution-history).

## Open an interactive flow with Commands

See [Open an interactive flow with Commands](/en/docs/platform/capability-invocation#open-an-interactive-flow-with-commands).

### Where Commands appear

See [Where Commands appear](/en/docs/platform/capability-invocation#where-commands-appear).

### Calendar Command entry points

See [Calendar Command entry points](/en/docs/platform/capability-invocation#calendar-command-entry-points).

### Chat Command entry point

See [Chat Command entry point](/en/docs/platform/capability-invocation#chat-command-entry-point).

## Binary streams

See [Binary streams](/en/docs/platform/capability-invocation#binary-streams).

### Transfer a file from Code

See [Transfer a file from Code](/en/docs/platform/capability-invocation#transfer-a-file-from-code).

### Assistant code mode transfers

See [Assistant code mode transfers](/en/docs/platform/capability-invocation#assistant-code-mode-transfers).

## Ask a decision model

See [Ask a decision model](/en/docs/platform/capability-invocation#ask-a-decision-model).

## Assistant context at a resource

See [Assistant context at a resource](/en/docs/platform/capability-invocation#assistant-context-at-a-resource).

## Code run contents

See [Code run contents](/en/docs/platform/capability-invocation#code-run-contents).
