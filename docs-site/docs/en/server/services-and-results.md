---
title: Services and Result
navTitle: Services and Result
section: Server
order: 230
description: Keep business rules reusable and return explicit failures.
tags: [server, services, result, errors]
updated: 2026-12-11
---

# Services and Result

A domain service owns business rules. It does not own HTTP parsing or Hono
responses.

Return `Result<T>` when an expected operation can fail.

## Keep services independent from Hono

New paths pass a [permission context](/en/docs/identity/permission-context)
and the target ID into the public domain operation. It chooses the required
level and gives an `Authorized` proof to its private reader or writer. The
context shares the decision across services. The checked
`server-permission-context.ts` example includes the route and service.

The following `PermissionSet` examples remain supported for existing paths
during migration:

Pass operation inputs and a required `PermissionSet` explicitly. Keep Hono,
HTTP parsing and resource permission resolution outside the service. Require
the operation's level from the snapshot with `requirePermission`, without SQL.
API, SSR, capability and CLI-over-HTTP handlers each resolve once before calling it.

## Resolve at entry and pass the set

This complete example shares one service between a user-backed route and a
job handler. The route admits people through its policy. The job runner must
verify its workload or mandate and the principal's current authority before
calling the handler, including credential scopes and exact resource binding.

```ts
import { sql } from "@k2b/cloud";
import {
  type AccessSubject,
  type AuthContext,
  auth,
  err,
  fail,
  ok,
  type PermissionLevel,
  type PermissionSet,
  type Result,
  requirePermission,
  resolvePermissionSet,
  respond,
  v,
} from "@k2b/cloud/server";
import { Hono } from "hono";
import { z } from "zod";

type Item = { id: string; name: string };

// Services require their operation's level from the snapshot without SQL.
export const readItem = async (input: { id: string; permissions: PermissionSet<"item"> }): Promise<Result<Item>> => {
  const allowed = requirePermission(input.permissions, "item", "read", err.notFound("Item"));
  if (!allowed.ok) return allowed;
  const [item] = await sql<Item[]>`SELECT id, name FROM inventory.items WHERE id=${input.id}::uuid`;
  return item ? ok(item) : fail(err.notFound("Item"));
};

// This route admits people, including delegated credentials. Validate the UUID before SQL.
export const itemRoutes = new Hono<AuthContext>()
  .use("*", auth.requireRole("authenticated"), auth.requireUser())
  .get("/:id", v("param", z.object({ id: z.uuid() })), async (c) => {
    const { id } = c.req.valid("param");
    const permissions = await resolvePermissionSet(
      { accessSubject: c.get("accessSubject") },
      { item: sql`SELECT access_id FROM inventory.item_access WHERE item_id=${id}::uuid` },
    );
    return respond(c, readItem({ id, permissions }));
  });

// The job runner supplies freshly verified authority, scope ceiling and exact binding.
// Persist the workload/mandate reference, never a PermissionSet or a session.
export const runItemJob = async (run: {
  itemId: string;
  accessSubject: AccessSubject;
  ceiling: PermissionLevel;
}): Promise<Result<Item>> => {
  const permissions = await resolvePermissionSet(
    { accessSubject: run.accessSubject, ceiling: run.ceiling },
    { item: sql`SELECT access_id FROM inventory.item_access WHERE item_id=${run.itemId}::uuid` },
  );
  return readItem({ id: run.itemId, permissions });
};
```

An SSR page resolves its own set before calling `readItem`; its JSON route did
not run. A capability handler and a CLI-over-HTTP handler follow the same rule.
The plain resolver input lets jobs and workflows use the same contract without
a Hono context.

When an entry has checked ownership or current owner administration itself,
it can resolve a key with `{ grants, atLeast: "write" }`; omit `grants` if
there are no share grants. `atLeast` belongs only to entry adapters and must
never come from a client or queued input. The resolver takes the higher of
that minimum and the matching grants in the same statement, then applies the
credential ceiling. An owner with a read-scoped credential remains at `read`.
See [rights established at entry](/en/docs/identity/authorization#include-rights-established-at-entry)
for the ownership example. Services still require their operation's level
from the resulting set.

Resolve again for each job or workflow run and for each batch of a long run.
Never persist or cache the set across runs, requests or batches. A system job
that fans out to many recipients filters them in one batched query; a job
acting for one principal resolves a `PermissionSet` per run or batch.

A set is a best-effort snapshot. A grant revoked while a request is running
may take effect only at the next entry or batch. Services keep domain invariants
in the database or transaction: for example, issue a document once and keep
at least one manager with `ensureManagerRemains()`. Do not add a second grant
lookup inside the service.

Lists, search and discovery still filter rows and counts in SQL, preserving
the caller's subject, credential ceilings, resource binding and the application's
permission precedence. The snapshot never authorizes other resource keys implicitly.

See [Resource authorization](/en/docs/identity/authorization) for grants,
credential ceilings, denial semantics and transaction ordering.

## Return success

Use `ok()` for success:

```ts
return ok(item);
```

An operation with no response data uses:

```ts
return ok();
```

`okMany()` creates the stdlib in-memory pagination shape. SQL-backed HTTP lists
usually use the contracts pagination instead.

See [Pagination and filtering](/en/docs/server/pagination-and-filtering).

## Return expected failures

Use `fail()` with one `err` helper:

| Helper | Status | Code | Default behavior |
| --- | --- | --- | --- |
| `err.badInput(message)` | `400` | `BAD_INPUT` | Uses the supplied message |
| `err.unauthenticated()` | `401` | `UNAUTHENTICATED` | `Authentication required` |
| `err.forbidden()` | `403` | `FORBIDDEN` | `Insufficient permissions` |
| `err.notFound(subject)` | `404` | `NOT_FOUND` | Adds `not found` |
| `err.conflict(message)` | `409` | `CONFLICT` | Uses the supplied sentence, such as `Email already exists` |
| `err.internal()` | `500` | `INTERNAL` | `Internal server error` |

Example:

```ts
const allowed = requirePermission(permissions, "item", "write");
if (!allowed.ok) return allowed;
```

Use expected failures for conditions a caller can encounter. Do not throw for a
missing item or denied permission.

Return `err.unauthenticated()` only before the operation changes anything. A
`401` tells the caller that nothing was applied: on a page of the Cloud app,
the typed browser client renews the app session and sends such a request once
more.

## Convert a Result to HTTP

`respond()` maps the result to JSON:

```ts
return respond(
  c,
  inventory.read({
    id: c.req.valid("param").id,
    permissions,
  }),
);
```

Successful data uses status `200` by default.

Use `201` for a create operation:

```ts
return respond(c, inventory.create(input), 201);
```

The success status accepts `200` or `201`.

A failed result becomes:

```json
{
  "message": "Inventory item not found",
  "code": "NOT_FOUND"
}
```

The HTTP status comes from the `ServiceError`.

`respond()` also accepts a function that returns `Result<T>`.

When a failed operation needs to return recovery information, pass selected fields
through `errorDetails`. This overload accepts the legacy error shape with an
explicit HTTP status:

```ts
return respond(
  c,
  { ok: false, error: "Published but not saved", status: 500, code: "save_failed" },
  { errorDetails: { accepted: true, cursor: result.cursor, receipt: result.receipt } },
);
```

The response keeps these fields beside `message` and `code`, so the client can
recover a published change without submitting it twice. The error result owns
`message` and `code`; details cannot override them. Select only fields that the
caller may read. Do not spread an entire service result into the response.

## Return a success message

Use `respondMessage()` for `Result<void>`:

```ts
return respondMessage(
  c,
  inventory.delete({
    id,
    permissions,
  }),
  "Inventory item deleted",
);
```

It returns:

```json
{
  "message": "Inventory item deleted"
}
```

## Handle unexpected failures

`respond()` does not catch a thrown exception.

Catch infrastructure failures in the service when the operation can map them
to a safe domain error:

```ts
import { err, tryCatch } from "@k2b/cloud/server";

return tryCatch(
  () => repository.create(input),
  () => err.internal("Inventory item could not be created"),
);
```

Always provide an error mapper when an exception may contain SQL, file paths,
tokens, or upstream response details. The default `tryCatch()` mapper uses the
original exception message.

Log the private diagnostic separately. Return a safe public message.

Do not return SQL statements, constraint names, file paths, tokens, cookies,
upstream response bodies, or stack traces.

See [Logging](/en/docs/platform/logging).

## Keep entry authorization and domain invariants separate

A route policy decides who may enter. The entry resolves resource grants once
and passes its `PermissionSet` to the domain service. The service requires the
operation's level from that snapshot without SQL and enforces domain invariants.
It does not resolve area or resource grants again.

Use `actor` separately when the operation needs audit context. Never manufacture
a set from a user ID, accept one from an HTTP body, or reuse one for an
unresolved resource.
