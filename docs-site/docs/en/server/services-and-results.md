---
title: Services and Result
navTitle: Services and Result
section: Server
order: 230
description: Keep business rules reusable and return explicit failures.
tags: [server, services, result, errors]
updated: 2026-12-16
---

# Services and Result

A domain service owns business rules. It does not own HTTP parsing or Hono
responses.

Return `Result<T>` when an expected operation can fail.

## Keep services independent from Hono

Pass a [permission context](/en/docs/identity/permission-context)
and the target ID into the public domain operation. It chooses the required
level and gives an `Authorized` proof to its private reader or writer. The
context shares the decision across services. The checked
`server-permission-context.ts` example includes the route and service.

## Authorize in the service

Create the context with the verified authority at the entry point. Keep Hono
and request parsing outside the service. When the operation owns a transaction,
build a fresh context on its executor after acquiring the necessary locks.

```ts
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

A job stores the workload or mandate reference. On every attempt, resume or
bounded batch it resolves current authority and creates a new context. Discard
proofs and contexts after changes to grants, ownership or bindings. For a
system job with many recipients, filter recipients in SQL. Lists and counts
also keep their permission predicates in SQL.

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
const allowed = await permissions.require(item, id, "write");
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

A route policy decides who may enter. The service requires the operation's
level and enforces domain invariants such as retaining the last manager.
Use the actor separately for auditing. Derive proofs on the server and keep
them inside the current operation.
