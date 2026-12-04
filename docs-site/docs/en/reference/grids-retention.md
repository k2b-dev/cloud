---
title: Grids v2 retention groundwork
navTitle: Grids retention
section: Reference
order: 549
description: Understand the stored table policies and preservation holds before integrating destruction guards.
tags: [grids, retention, holds]
updated: 2026-12-03
---

# Grids v2 retention groundwork

Grids v2 stores table retention policies and preservation holds separately
from a base's SQLite file. This is groundwork for the engine integration:
there are no mounted retention HTTP routes, hold controls or destruction
jobs yet. The production schema Hold guard protects destructive schema changes;
the record, base, audit-image and backup destruction guards are not installed.
Enable retention controls only after every affected path uses the shared guards.

Policies and table holds use the engine's persistent table-incarnation UUID,
scoped to their base. Names remain display and route keys. Removing a table
and creating another with the same name gives the new table a new UUID; it
inherits no policy or hold history. Backup restore and verified import retain
the incarnation catalog. A restore selects the policy for the restored UUID;
an import into another base does not copy that base's policies or holds.
Use a base-wide hold for historical contents of removed tables once
enforcement is integrated. Unknown historical provenance never permits
destruction; see [Table incarnations](grids-table-incarnations.md).

## Store one period per table

A table has one minimum period of 1–36,500 days. There is no default. An
absent policy or `minimumDays: null` means destruction must stay blocked.
Changing a policy requires its current revision; a stale revision returns
409. Disabling a policy keeps the row and increments its revision, so an older
request cannot overwrite a later disable/re-enable cycle.

Policy DTOs include `tableId` and the stored table name. Reads address the
UUID; policy mutations also supply the route name and verify their match
against the current engine under the base lock. A stale UUID returns 409
if a replacement table has the same name, even if its revision matches;
if the name no longer exists, the mutation returns 404. Removed
incarnations retain their stored policy, but cannot receive a new policy
until they are active again. An unavailable identity reader refuses the
mutation with 503.

A backup without a complete incarnation catalog cannot be restored while
an active table hold exists (`BACKUP_IDENTITY_UNKNOWN`, 409). The check and
restore hold the same base lock. A base in the trash currently returns 404
from these retention services; placing or changing holds there awaits the
guard integration.

The engine integration must apply this single period to draft records from
their authoritative deletion time, historical audit images from the event
that superseded them, and backups from creation. A backup can qualify only
after every included table qualifies and no hold applies. Expiry only makes
contents selectable; an administrator must confirm the concrete destruction
selection. Audit IDs, times, actors, actions, tables and record IDs remain.

## Keep preservation history

A hold covers a base or one table. Holds have no automatic expiry. Creation
and release require Manage and a nonempty reason of at most 1,000 characters.
The caller supplies a UUID for repeatable creation. Replaying the same
creation returns that hold, including its released state; it never creates
a replacement or reactivates a released hold. Reusing the ID for a different
request, including a different table UUID, returns 409. Table scopes contain
both `tableId` and the table name; creating one verifies the active UUID under
the base lock. Replaying a historical hold retains its original incarnation.
A new Hold is refused with `PURGE_IN_PROGRESS` (409) while the base purge
or an affected record-purge intent is pending. This check and the Hold write
share the base lock. The refused Hold has not taken effect; finish the removal
and then request the Hold again. A table Hold conservatively includes unresolved
record-removal intents for an older incarnation with the same name.
Release keeps the original actor, time and reason and
adds its own. Its history survives physical removal of the base or actors.

Read grants allow listing policies and holds. Manage is checked again after
locking the base for every change. Grants follow `accessSubject`; stamps
and audit identify `actor`, including delegated service accounts. Credential
scopes and resource binding still cap access.

## Integrate through the services

The internal `v2/retention.ts` services own validation and authorization.
Changes lock platform authority first, then `grids.v2_bases`, then their
dependent rows. Future purge and content-destruction guards must use the
same lock order and hold the base lock through their protected mutation.
Failure to evaluate a guard must refuse destruction.

Grids installs `retentionSchemaHoldGuard` through `installSchemaHoldGuard`
when its runtime starts. Removing a table, field or list column, or converting
stored values, checks active base and affected table Holds in one Postgres
statement using the caller's transaction and base lock. A Hold returns
`PURGE_HELD` (409); a missing or unavailable schema guard returns
`PURGE_GUARD_UNAVAILABLE` (503). Refusal preserves data, schema and backups.
Label changes and additions remain available. Table Holds use incarnation
UUIDs, so a Hold on another table does not block the change.

Changing a reference field's target also uses this guard: a retained numeric
ID would otherwise identify a different record. The change keeps existing
IDs and empty values, and replaces the foreign key in the same schema
transaction. If an ID is absent from the new table, the whole change is
refused with `SCHEMA_REFERENCE` (409); references are never cleared by
`clearFailing`. Finalised reference values refuse retargeting too. Non-empty
references in the source table’s trash block retargeting with `SCHEMA_TRASH_SCHEMA`
(409) until those records are restored or removed. The preview reports their
count, missing target IDs and duplicates in a new self-reference. Retargeting
writes no record audit rows or events; history resolves old IDs against the new target.

The schema binding is separate from the overall purge guard because the
complete base and backup destruction fences are not installed yet. Backup
restore and cleanup keep their current behavior. This binding does not
authorize record removal or audit-image erasure.

The internal record guard is implemented but is not bound at startup yet.
When bound for integration tests, it checks active base and matching-table
holds and the current policy in one Postgres statement under the base lock.
It uses the engine's deletion timestamp, with each day equal to 24 hours;
removal becomes eligible exactly at the end of the period. A pending removal
checks the policy again on retry, including an extension or disable.
`PURGE_HELD` (409), `RETENTION_POLICY_REQUIRED` (409) and `RETENTION_PENDING`
(409) refuse removal. Missing request authority or an unknown deletion time
returns `PURGE_GUARD_UNAVAILABLE` (503). This record-only guard also refuses
base and backup operations with 503 while their complete fences and external
destruction state are unavailable. It never schedules removal or erases audit
images, and does not establish protection on the remaining engine paths.

Domain state, audit and the `v2.retention.changed` live invalidation commit
in one transaction. The invalidation carries no reasons or policy contents.
A broker outage leaves the durable outbox pending. A failed audit or outbox
write rolls back the domain change.

Lists default to 100 entries and accept at most 1,000. They return an opaque,
exclusive `next` cursor and read one extra entry to detect another page.
Policy pages sort by incarnation UUID; hold pages sort by `(created_at, id)`.
Hold cursors retain Postgres timestamp precision, including microseconds,
and remain usable after the cursor hold is released. A `tableId` hold filter
matches only that incarnation and includes base-wide holds. Authorization and
filtering precede the page limit. Each authorized policy read or list uses
two Postgres statements; ordinary live delivery adds no SQL.

Existing Grids retention data is not copied into these v2 tables. Exported
SQLite files contain neither these policies nor holds, and importing a file
does not recreate protection held outside that file.

If a retry is refused by the current policy or a hold (409), the service
removes its pending intent under the base lock only after verifying that the
same revision and deletion UUID still exist in the trash. Hold admission and
restoration are then available again. Storage failures keep the intent for retry.
