---
title: Adopt permission contexts
navTitle: Permission contexts
section: Operations
order: 1191
description: Move complete application paths to permission contexts and typed resource proofs without changing stored grants.
tags: [operations, upgrades, identity]
updated: 2026-12-12
---

# Adopt permission contexts

This release adds request-scoped permission contexts and resource-specific
authorization proofs to `@k2b/cloud/server`. Contacts uses them across HTTP,
SSR, capabilities and CLI-over-HTTP. The existing `PermissionSet`,
`resolvePermissionSet` and `requirePermission` exports remain supported while
other application paths migrate.

Deploy the supporting Cloud package before application code uses the new
exports. Stored grants, junction tables and operator settings need no migration.

## Replace one complete path

1. Define module-level rules in the application. Use `grantRule` for ordinary
   grants, or a private fact loader and separate rules for domain-specific
   decisions. Preserve exact bindings, grant floors, provider precedence and
   operation-specific exceptions.
2. Replace entry-side grant keys with one `createPermissionContext(authority,
   { signal })` after authentication. Pass it and the target ID to the public
   domain operation. Create separate contexts for capability executions and
   each event-reader authority. Bind transaction-local contexts to `{ db: tx }`.
3. Let the domain operation call `ctx.require(rule, id, minimum)`. Its private
   reader or writer accepts the resulting `Authorized` proof and derives the
   ID with `authorizedId`. Remove the old set from that entire path. Batch
   known target lists with `requireMany`; retain list and count predicates in
   SQL.

Before, entries resolve named keys and services accept the ID separately:

```ts
const permissions = await resolvePermissionSet(
  { accessSubject, ceiling },
  { document: accessIds },
);
await rename({ permissions, id, title });
```

After, the entry supplies its authority once and the operation owns the check:

```ts
const permissions = createPermissionContext(authority, { signal });
await rename(permissions, id, title);
// Inside rename: await permissions.require(documentRule, id, "write").
// Its private writer receives only Authorized<typeof documentRule, "write">.
```

Keep the existing forbidden-versus-not-found response and grant mutation
invariants. Pin the affected entry's total and grant statement counts. An
uncached batch uses at most one grant statement. Custom loader work and
failed-load retries count in addition. The context does not automatically
batch sequential first checks on different targets.

## Refresh at the right boundary

After changing grants, owners or bindings, discard the context and old proofs
before a subsequent step that needs the new state. Create a fresh context for
each request, job attempt, workflow step or bounded batch. Do not retain one
across waits, resumes or live messages. Revocation is best effort for already
admitted work; the next entry resolves current access.

See [Resolve resource permissions](/en/docs/identity/permission-context) for
the API and lifecycle rules. The supported snapshot API remains documented in
[Resource authorization](/en/docs/identity/authorization).
