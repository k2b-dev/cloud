---
title: Resolve resource permissions at entry
navTitle: PermissionSet upgrade
section: Operations
order: 1191
description: Adopt request-scoped resource permission snapshots without changing stored grants.
tags: [operations, upgrades, identity]
updated: 2026-12-11
---

# Resolve resource permissions at entry

The next Cloud release adds `PermissionSet`, `resolvePermissionSet` and
`requirePermission` to `@k2b/cloud/server`. Application authors resolve resource
permissions once at API, SSR, capability, CLI-over-HTTP, job and workflow entry
and pass the branded set to services as a required input. Existing grant rows
and junction tables need no migration.

Venue uses this contract across its API, SSR pages and capabilities. Other
built-in applications migrate separately. The existing permission
evaluator remains available for SQL-backed record and recipient filtering.

Chat also uses request snapshots for conversation reads and mutations. System
conversations continue to use their owning application's permissions. Live
delivery and notification recipients retain batched filtering. Revoking a grant
does not interrupt an admitted request; its next request resolves access again.

When adopting it:

1. Keep route policy, credential scope ceilings, exact resource bindings and
   the endpoint's existing not-found-versus-forbidden responses at entry.
2. Resolve one set for all requested resources using fixed keys, such as `venue`. Grant values are
   `auth.access.id` UUIDs or subqueries selecting them, not resource IDs.
3. Make service inputs require the exact set key and operation level with
   `requirePermission`, without SQL. Remove repeated grant resolution and area
   checks. Lists and counts retain their existing SQL permission filtering.
4. Resolve again on each job or workflow run and each batch of a long run.
   A system fan-out job filters its recipients in one batched query.
5. Keep database and transaction invariants, including last-manager protection
   and single issuance. Check the statement count at the affected entry with
   the SQL meter.

Authorization is best effort. Revocation during a running request may leave
that already-authorized request able to finish. The next request, run or batch
resolves current grants again. Do not retain sets in a cache, queue payload or
stored workflow state.

See [Resource authorization](/en/docs/identity/authorization) and the complete
[route, service and job example](/en/docs/server/services-and-results#resolve-at-entry-and-pass-the-set).

## Entry-established minimums

The next Cloud release also accepts `{ grants?, atLeast }` for each resolved
key. Application entry adapters may use it for rights they have already
verified, such as ownership or current owner administration. The credential
ceiling caps both that minimum and matching grants. Existing bare grant arrays
and subqueries keep their behavior; no database migration or operator setting
is required. Deploy the supporting Cloud package before application code uses
the new input. See [rights established at entry](/en/docs/identity/authorization#include-rights-established-at-entry).
