---
title: Grids v2 retention
navTitle: Grids retention
section: Reference
order: 549
description: Understand table retention policies, preservation holds and removal of drafts from trash.
tags: [grids, retention, holds]
updated: 2026-12-05
---

# Grids v2 retention

Grids v2 stores table retention policies and preservation holds separately
from a base's SQLite file. Internal services manage these policies and holds;
there are no retention HTTP routes or hold controls. Production guards protect
destructive schema changes, backup restore and cleanup, and removal of
drafts from trash. Removal of a draft preserves its historical audit images.

Policies and table holds use the engine's persistent table-incarnation UUID,
scoped to their base. Names remain display and route keys. Removing a table
and creating another with the same name gives the new table a new UUID; it
inherits no policy or hold history. Backup restore and verified import retain
the incarnation catalog. A restore selects the policy for the restored UUID;
an import into another base does not copy that base's policies or holds.
Table holds retain their original scope after a table is removed. Unknown
historical provenance never permits destruction; see
[Table incarnations](grids-table-incarnations.md).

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

A backup cannot be restored while any preservation hold is active
(`PURGE_HELD`, 409). The check and restore hold the same base lock.
A base in the trash returns 404 from these retention services.

For a draft record, the period starts at its authoritative deletion time.
Expiry makes the draft eligible for removal from trash; a manager must still
confirm the removal with its current revision. Removal preserves historical
audit images and their metadata, including IDs, times, actors, actions,
tables and record IDs. Expiry erases nothing automatically.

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

## Authorization and guard checks

The internal `v2/retention.ts` services own validation and authorization.
Changes lock platform authority first, then `grids.v2_bases`, then their
dependent rows. Record-removal and schema Hold decisions use the caller's
transaction and hold the base lock through the protected mutation.
Failure to evaluate a guard refuses the operation.

Grids installs `retentionSchemaHoldGuard` through `installSchemaHoldGuard`
when its runtime starts. Removing a table, field or list column, or converting
stored values, checks active base and affected table Holds in one Postgres
statement using the caller's transaction and base lock. A Hold returns
`PURGE_HELD` (409); a missing or unavailable schema guard returns
`PURGE_GUARD_UNAVAILABLE` (503). Refusal preserves data, schema and backups.
Label changes and additions remain available. Table Holds use incarnation
UUIDs, so a Hold on another table does not block the change.

The runtime also installs `retentionBackupHoldGuard` through `installPurgeGuard`.
Holds cover restore and backup cleanup under the same base lock and transaction
as Hold changes. An active base or table Hold refuses restoring the whole base.
Cleanup checks the exact bounded removal selection against held incarnation
UUIDs, including historical tables. A base Hold or a matching table Hold
preserves the selection. Unknown attribution preserves it while a table Hold
exists. Cleanup conservatively preserves the whole selected batch if any
selected copy is held. Unrelated copies in that batch wait too; cleanup
does not skip past a held copy to later candidates. An unbound or unavailable
guard refuses restore with `PURGE_GUARD_UNAVAILABLE` (503) and preserves backups.
Hold-free cleanup keeps its existing behavior; retention deadlines for backups
follow separately. The backup binding does not authorize base purge or
audit-image erasure; record retention keeps its separate binding.

Destructive schema changes also check backup capacity under that lock before
creating a copy. The budget permits three full objects (active base, previous
backup and new backup). `BASE_BACKUP_CAPACITY` (409) refuses further growth
while cleanup is deferred; replacing the same failed version's copy consumes
no additional slot. Existing excess copies remain preserved. Additions and
label edits remain available. Capacity refusals attempt best-effort cleanup,
so a later retry can proceed once space is available. The localized capacity
message directs people to a Cloud administrator to review kept copies and Holds;
the refusal can also occur without an active Hold.
Deferred cleanup warnings report listing counts only, without byte inspections.
The administrator report includes copy count and storage bytes with completeness
flags; see [operating trash](../operations/grids-trash.md) for lower-bound semantics.
Cloud administrators can read those values, active Hold count and the object
budget at `GET /api/grids/admin/v2/bases/:baseId/backup-usage` without base grants.
The service also enforces administrator authority; base Manage alone is refused.
The report includes trashed bases, performs no locking and is a live inventory
rather than a frozen snapshot. Completeness covers its bounded listing and size
reads; concurrent changes can affect the result. Invalid IDs return 400.

Grids installs `retentionPurgeGuard` through `installRecordPurgeGuard` at
runtime startup, separately from the schema guard. It checks active base and
matching-table holds and the current policy in one Postgres statement under
the base lock.
It uses the engine's deletion timestamp, with each day equal to 24 hours;
removal becomes eligible exactly at the end of the period. A pending removal
checks the policy again on retry, including an extension or disable.
`PURGE_HELD` (409), `RETENTION_POLICY_REQUIRED` (409) and `RETENTION_PENDING`
(409) refuse removal. Missing request authority or an unknown deletion time
returns `PURGE_GUARD_UNAVAILABLE` (503). The trash screen explains these
refusals without offering a retry for an unchanged policy or hold. This guard
never schedules removal or erases audit images.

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
same revision and deletion UUID still exist in the trash. A `grids.v2_record.purge`
audit event with outcome `denied` records the refusal reason and deletion UUID
in the same transaction. The original `allowed` event remains evidence of the
earlier authorization. If the denial audit cannot be saved, intent cancellation
rolls back. Hold admission and restoration are available again once cancellation
commits. Storage failures keep the intent for retry.
