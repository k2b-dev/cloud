---
title: Resolve resource permissions
navTitle: Permission contexts
section: Identity and access
order: 344
description: Share permission decisions within one entry and pass resource-specific proofs to private operations.
tags: [identity, access, permissions, services]
updated: 2026-12-31
---

# Resolve resource permissions

Create one `PermissionContext` after authenticating an API request, SSR page,
capability execution or bounded job attempt. Pass it to the public domain
operation with the target ID. That operation chooses the required level;
its private reader or writer receives an `Authorized` proof and derives the
target from `authorizedId(proof, rule, minimum)`.

The context shares pending and completed permission decisions across services.
A proof belongs to one rule, canonical resource ID and permission level. A
Read proof cannot authorize writing; Write and Admin proofs can satisfy reads.
`none` never produces a proof.

## Define a resource rule

Define rules once at module scope. Use a distinct literal name for each
operation family. TypeScript distinguishes rules by their literal names.
Two rules with the same name can have the same type. At runtime,
`authorizedId(proof, rule, minimum)` requires the original proof, the exact
rule object, and a minimum covered by the proof. Copies are rejected.

```ts
import { sql } from "@k2b/cloud";
import {
  type Authorized,
  authorizedId,
  createPermissionContext,
  grantRule,
  objectOfAccount,
  type RequestAuthority,
} from "@k2b/cloud/server";
import { ok } from "@k2b/stdlib";

const document = grantRule({
  name: "inventory.document",
  binding: (authority, id) => {
    const object = objectOfAccount(authority);
    return object?.type === "inventory.document" && object.id === id;
  },
  accessIds: (id) => sql`SELECT access_id FROM inventory.document_access WHERE document_id = ${id}::uuid`,
});

function inventory(authority: RequestAuthority, db: typeof sql, signal?: AbortSignal) {
  const permissions = createPermissionContext(authority, { db, signal });
  return { db, permissions };
}

export async function rename(request: ReturnType<typeof inventory>, id: string, title: string) {
  const allowed = await request.permissions.require(document, id, "write");
  if (!allowed.ok) return allowed;
  await renameAuthorized(request.db, allowed.data, title);
  return ok();
}

async function renameAuthorized(db: typeof sql, target: Authorized<typeof document, "write">, title: string) {
  await db`UPDATE inventory.documents SET title = ${title} WHERE id = ${authorizedId(target, document, "write")}::uuid`;
}
```

`grantRule` accepts grant UUID arrays or a per-ID subquery selecting one UUID
column. It uses at most one grant statement per uncached batch and includes
the junction in that statement. UUIDs are validated and lowercased before
SQL. A custom `canonicalize` may implement another ID format and returns `null`
for invalid IDs, which are denied without loading facts.

By default, `grantRule` denies resource-bound accounts even when they have
a direct or public grant. To admit them, supply a `binding(scope, id)`. If it
returns `true`, the usual grant check proceeds. If it returns `false`, the account
gets nothing, also not what is public. Your application decides what it asks:

- **The account stays at its own object.** Compare the application, resource
  type, and canonical ID with `objectOfAccount(authority)`, as above.
- **The account can also use other objects.** Use `binding: () => true`. Then the
  grants to exactly this account count, and the public ones.

`objectOfAccount()` only names the object that the account belongs to.

[The account with which an app signs in](/en/docs/identity/service-accounts#the-account-with-which-an-app-signs-in)
is resource-bound too, and belongs to `cloud.app/<appId>`. So the `binding` must admit it first, and
a comparison with an object of your application does not. What an admitted account gets depends on
the account:

| Admitted account | A grant to it | A public grant |
| --- | --- | --- |
| The account of an object | The level of the grant | `read`, also when the grant allows `write` or `admin` |
| The account with which an app signs in | Nothing | The level of the grant |

See
[Limit resource-bound credentials](/en/docs/identity/authorization#limit-resource-bound-credentials).
Custom loaders own their binding checks.

An optional `pre(scope, id)` returns either `{ deny: true }`, which ignores
grants, or `{ floor: level }`, which lets stronger grants win. The context
applies the credential's permission ceiling after the rule decides.

## Create the context at each entry

Inside the application's own Hono router, create the context after route
authentication using `createPermissionContext(auth.getAuthority(c), {
signal: c.req.raw.signal })`. Store it in an app-owned request variable and pass
that same context to every service participating in the operation. Variables
set in an outer platform router do not reach the application router.
For routers with read-only POST endpoints, wrap the context middleware in
[`auth.readOnlyMiddleware(handler)`](/en/docs/identity/route-policies#choose-a-policy).

By default, the service account ceiling considers only global scopes. If your
application accepts its own scopes, pass its ID in
`createPermissionContext(authority, { app: "mail" })`. The highest global or
matching application scope wins. For Mail, `mail:read` and `mail:write` allow
up to read and write respectively, and `mail:admin` and `mail:*` allow up to
admin. Scopes for other applications have no effect.

Capabilities create their own context from `context.authority` and
`context.signal`; a missing authority is an error. Review, execution, and stream
handlers each have their own entry. Event readers create a fresh context for
each projected authority, even when projections share a request ID. An app
caller with `accessSubject: { type: "none" }` is not a request authority and
must never become an anonymous resource reader.

Create a context per job attempt, step or bounded batch from its current
request-shaped authority. Do not retain it across waits or workflow resumes.
System recipient projection remains a separate batched path.

The route owns context creation; the domain operation owns the resource check.
[Route policies](/en/docs/identity/route-policies) still control who may enter
the handler. See [Services and Result](/en/docs/server/services-and-results)
for transport-independent service results.

## Batch known targets explicitly

`requireMany(rule, ids, minimum, denied?)` resolves missing IDs together and
returns proofs in input order, including duplicates. A later `require` for one
of those IDs reuses the result. For a closed set of named areas,
`defineFamily({ name, members, load })` loads every member on its first use;
`load` must return a level for every member, including denied members.

Sequential first checks of different targets can each issue a statement.
There is no automatic batching. Bound input lists and accumulated context
growth with the entry's existing page or batch limit. Lists and counts keep
their authorization predicates in SQL; do not check every returned row.

## Derive family access before applying the ceiling

A family loader can use the raw grants from `getEffectivePermissions` to
derive one member from another. For example, a write-only report requires
at least Write. A raw Write grant on `report` also gives Read on `customers`.
Return `none` for both when the raw grant is only Read. The context then caps
each member separately. A read-scoped credential can read the customers in
the first case and cannot write the report in either case.

## Combine a resource grant with an area grant

A register can allow its own grants or a sales area grant when it is the
active default. Put both alternatives in the same one-column subquery.

```ts
const register = grantRule({
  name: "inventory.register",
  accessIds: (id) => sql`SELECT access_id FROM inventory.register_access WHERE register_id = ${id}::uuid
    UNION ALL SELECT access_id FROM inventory.area_access WHERE area = 'sales'
      AND EXISTS (SELECT 1 FROM inventory.registers WHERE id = ${id}::uuid AND active AND is_default)`,
});
```

`requireMany` uses at most one grant statement per uncached batch. A separate
ledger rule can use the ledger area for every existing register by checking
only the ID in `EXISTS`. Each rule caches its own decisions.

## Choose who can manage grants

The application decides who may add or remove a grant. For example, require
Write on the inventory settings with `ctx.require(settings, inventoryId, "write")`.
Give the private adapter the resulting settings proof and restrict the
change to registers in that inventory. The context imposes no extra Admin
requirement on the register. Keep the existing locks and last-manager check.

## Share private facts between operation rules

For domain decisions beyond grants, use
`defineFactLoader<Id, Facts, Entry>()` and `defineRule({ name, loader, decide })`.
The loader receives `(scope, ids, db, entry, signal)`; `scope` is the frozen
authority snapshot. `decide(facts, scope)` is pure. Rules sharing a loader
reuse its facts while keeping separate authorization decisions. For example,
an execution exception belongs only to an execution rule, never an editing
rule.

Pass typed request metadata, such as a locale or invocation query callback,
through `createPermissionContext(authority, { entry, signal })`. A
`PermissionContext<Entry>` accepts rules and loaders with that entry type
as well as those that need no metadata, including grants and families.
The context keeps the entry object by reference so callbacks remain available. Treat it as immutable for the lifetime of the context.
Keep loaders module-private when their facts are private to the app.

Omit a map entry when an ID has no facts. A loader cannot return
`undefined`, a promise, or another thenable as a fact. Return strings, numbers, booleans,
bigints, null, arrays, or plain records with `Object.prototype` or a null
prototype. Use only enumerable string keys with data values. Symbol keys,
accessors, hidden fields, dates, proxies, and class instances are rejected. The context
validates each batch and deeply freezes the original objects in place before
a decision or accessor can observe them. `decide`, `facts`, and `factsMany`
expose deeply read-only values. Keep callbacks in entry metadata.
By default a loader accepts nonempty strings.
For a narrower ID type, supply a `canonicalize` function that validates the
input and returns a canonical ID or `null`.

`ctx.facts(loader, id)` and `ctx.factsMany(loader, ids)` reuse the same fact
cache, returning `undefined` or no map entry for missing facts. Facts are not
proofs. A domain operation must still call `require`; after admission it can
read an already loaded owner title without another statement. Raw discovery
rights can remain private facts when a domain decision needs them before the
credential ceiling applies.

## Handle denial, failure and cancellation

`require` and `requireMany` return the stdlib `Result`, with `err.forbidden()`
by default. Pass `err.notFound("Document")` when callers must not learn that
the target exists. The cache stores levels, including denials; it does not
store the first caller's minimum or chosen error. `ctx.level(rule, id)` is for
presentation, not an authorization proof.

Concurrent and overlapping requests share pending facts and levels. A missing
fact denies that ID. A failed load rejects its waiters and is evicted, so a
later call may retry. All five methods reject pending and future calls when the
signal aborts. No further SQL starts. Work already in progress may finish.
Loaders should pass their supplied signal to expensive work.
Custom loader work and retries add to the grant budget.

## Keep authority and transaction lifetimes explicit

A context permanently binds one authority snapshot and one executor.
Use the same executor for the permission check and the protected write.
For example, the operation above can run inside a transaction.

```ts
const result = await sql.begin((tx) =>
  rename(inventory(authority, tx, signal), id, title),
);
```

Outside a transaction use `inventory(authority, sql, signal)`. Never
retarget an existing context or borrow another pool connection from inside
a transaction. The cache reuses earlier decisions across checks and does
not provide a database snapshot across targets.

A proof stays inside the operation that required it. Never pass it across
authorities, executors, or transactions. The application enforces this
lifetime. The runtime validates the original proof, rule and requested
minimum without tracking the issuing context.

After the operation changes grants, owners or bindings, discard the context
and old proofs before a later step that needs the new state. Preserve
authority-lock order, resource locks and last-manager checks. Admitted work
may finish after revocation; the next entry resolves current access.

Contexts and proofs belong to one request, attempt or bounded batch. Never
persist them or place them in process caches, queue payloads or workflow state.
Live paths retain the [existing authorization and SQL
budget](/en/docs/automation/live-updates#keep-the-database-out-of-the-live-path).

See [Adopt permission contexts](/en/docs/operations/permission-set-upgrade)
for migration from the removed snapshot API.
