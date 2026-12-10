---
title: Operate Grids v2 trash
navTitle: Grids trash
section: Operations
order: 822
description: Preserve deleted drafts and bases, and recover interrupted removals from trash.
tags: [operations, grids, sqlite, retention]
updated: 2026-12-10
---

# Operate Grids v2 trash

Deleting a draft or base retains its storage
and grants. Removing a draft from trash keeps its historical audit contents
and backups; include them in capacity planning. Finalized
individual records require a reversal; a whole base can retain finalized
records in its trash. The [trash contract](/en/docs/reference/grids-trash)
defines permissions, HTTP routes and services for recovery and purge.

Base hold routes and explicit review/removal of expired drafts are also
available under `/api/grids/bases/:id/retention`; see the
[retention reference](/en/docs/reference/grids-retention) for payloads and
per-item outcomes. Base Manage can set and release holds and remove reviewed
drafts; Read can list them. They do not change copy retention or enable destruction of copies.

Base managers can now set or clear each table's draft-trash period under
**Rules → Retention** on a computer, or through
`PUT /api/grids/bases/:id/retention/tables/:table/policy`.
Read the current table identity and policy revision with the matching GET
before writing. The period is 1–36,500 days from draft deletion; clearing it
blocks removal rather than allowing immediate removal. This setting does not
schedule deletion or apply a period to audit history or finalised records.

The v2 base sidebar opens **Trash** for deleted drafts. **Deleted bases**
opens base recovery and remains reachable from the empty Grids start page.
Restore requires Write for drafts and Manage for bases; removal from trash
requires Manage and confirmation. A failed guard evaluation leaves the entry
visible and returns `PURGE_GUARD_UNAVAILABLE` (503); the UI offers a retry
without claiming deletion.

Apply the Grids directory migration before starting code that reads the new
deletion columns. Earlier v2 preview files receive the SQLite trash guards
when opened. Installation blocks old writers until the generated guards are
ready; an interrupted installation resumes on the next open. An ordinary
open remains one storage read.

New snapshots preserve the table-incarnation catalog and record their own
creation time. Older preview history has explicitly incomplete attribution;
older backup copies may have no creation stamp. Retention guards must preserve
objects whose provenance or age cannot be established. See
[table incarnations](../reference/grids-table-incarnations.md) for the paged
inventory contract. Table removal and recreation never carry a previous
incarnation's policy to the new table merely because its name matches.

If backup restoration returns a retryable failure, the `grids:v2-restore`
warning records the base, requested versions and underlying engine error.
Use those details to diagnose the failure; the response keeps its retry advice.

Orphan collection and backup cleanup preserve trashed bases. Keep them in
capacity planning and backups. SQLite exports include record trash and the
base's attachment chunks; rebuilding an import keeps those records deleted.

A v2 base's Code is also retained in trash. Its owner is unavailable to new
runs there; restoring the base does not restore revoked Code-account grants.
Code may be paused as "owner not found"; after restoring the base, someone must
activate it again.
Only a completed physical base purge reports the owner deletion to Core for
durable Code and account cleanup. An interrupted purge leaves that report
pending until storage removal completes.

Record removal checks the table retention policy and active Holds. A failed
evaluation returns `PURGE_GUARD_UNAVAILABLE` (503). Base removal commits a
purge intent before touching storage. A failed removal retains
`purgeStartedAt` in the trash:
restore is then refused, and repeating purge with the same deletion UUID
finishes cleanup. `PURGE_PENDING` (409) asks for another bounded cleanup turn;
each turn removes at most 20 storage copies within five seconds.
The existing minute maintenance tick also resumes committed base-purge intents
after a 30-second grace period. Each pass visits at most 12 bases (one minute
divided by the five-second page budget), skipping bases locked by another
replica or a manual retry. A partial purge waits until the next minute.
Failures persist `purge_failures` and `purge_retry_at` on `grids.bases`;
retries back off from one minute to at most one hour. The
`grids:v2-purge-sweep` warning includes the base ID, failure count, error code,
error name and message, and next attempt. If retry state cannot be committed,
a separate warning identifies the base and the pass continues with later bases.
Maintenance quiesce finishes the current bounded page and leaves later bases
untouched; shutdown drains the pass.
Completion removes the grants and reports owner deletion in the same directory
transaction. Recovery continues the accepted intent without authorizing a new purge.
Hold mutations reject a started purge under the same base-row lock.
Audit metadata, historical contents and backups remain after record removal.
History keeps the previous values and referenced files under ordinary Read
access. Removing a draft from trash and retention expiry preserve these images.

New Grids bases enable RSQL's FTS overwriting at creation. Import candidates
also enable it before publication. This storage setting does not authorize
erasure or replace the retention checks. The storage-completion contract uses
RSQL's bounded `purge()` operation; retained audit images and backups remain.
New base files also contain an append-only, content-free receipt table for
the internal audit-image destruction entry. That entry upgrades older audit
guards atomically when invoked. It has no product route or scheduled worker;
this upgrade starts no destruction. Receipts survive export/import, but do
not establish deletion across copies or physical storage completion. See the
[retention reference](/en/docs/reference/grids-retention#authorization-and-guard-checks).
Earlier bases may contain FTS residue from before this setting was enabled.
Imported FTS contents have
unverified protection history; storage completion refuses them with
`fts_residue` until the affected derived indexes have been recreated under
protection.

Record removal also commits intent and audit first. Pending intents in
`grids.record_purges` block record and backup restoration; retry the same
record revision to finish. Hold writers must reject pending affected intents
under the base lock. Completion failures after rsql committed can be retried
without a second removal event or audit.

Grids installs the record-retention guard at runtime startup. Removing a draft
requires a table retention period that has elapsed since its deletion and no
active base or matching-table Hold. A missing or disabled policy returns
`RETENTION_POLICY_REQUIRED` (409). A period that has not ended returns
`RETENTION_PENDING` (409), and a Hold returns `PURGE_HELD` (409).
Expiry never schedules removal.

Permanently deleting a trashed base removes every table, backup and generation,
so the same runtime guard checks the whole base under its lock. Any active Hold,
on the base or on one of its tables, returns `PURGE_HELD` (409). Each table
incarnation that the base or one of its backups still holds and that has a
retention period must have reached it since the base was deleted; otherwise
`RETENTION_PENDING` (409). A disabled period returns `RETENTION_POLICY_REQUIRED`
(409). A table without a policy does not hold the base back. A guard that cannot
read the inventory returns `PURGE_GUARD_UNAVAILABLE` (503). Retention services
return 404 for a trashed base, so changing a period or a Hold needs a restore
first.

The runtime backup guard checks holds for restoration and cleanup while the
base lock is held, including cleanup without a request caller. An unbound
or unavailable guard returns `PURGE_GUARD_UNAVAILABLE` (503) for restore and
keeps every copy during cleanup. With the guard installed, any active Hold
refuses restore with `PURGE_HELD` (409), including backups with complete
incarnation catalogs. Hold-free cleanup keeps its existing behavior.
A selected batch containing a held copy is preserved as a whole, including
unrelated copies. Cleanup does not advance past that batch while the Hold
lasts. The `grids:v2-backup-cleanup` warning reports the base ID and refusal
or failure code when cleanup is deferred. Holds now cover restore and backup
cleanup; retention deadlines for backups follow separately.

Backup restore also checks `grids.content_destructions` in PostgreSQL before
touching the current file or a backup. A pending confirmation returns
`RESTORE_DESTRUCTION_PENDING`; cancel it only if its destructive step never
started. An unresolved result returns `RESTORE_DESTRUCTION_UNKNOWN`.
The internal reconciliation entry lets a current manager record exact engine
receipts without repeating destruction. If no receipts exist and a strictly
newer schema version fences the original selection, it records `superseded`
and removes that confirmation's restore barrier. Ambiguous evidence remains
unresolved; an absent file alone never clears the barrier. The confirming actor
may retry the exact destructive selection while authorized and while all
guards pass, or a current manager may reconcile after a real schema change
provides a newer version fence. Without conclusive evidence, restore stays blocked.
Confirmed image destruction returns `RESTORE_CONTENT_DESTROYED` and blocks
restoration of the whole base. No backup content is silently excluded or
restored. An unavailable state read returns `DESTRUCTION_STATE_UNAVAILABLE`
(503). Preserve this table with the application's PostgreSQL data: its
records outlive base removal and cannot be reconstructed from a restorable
SQLite file. The internal image entry requires this intent-first ordering;
it is not exposed as a product command or background worker yet.

Deferred cleanup warnings expose `backupCopies` and `backupCopiesComplete`,
excluding the active object. This is one listing of at most 200 objects within
the existing cleanup deadline; it performs no per-copy storage-size requests.
Cloud administrators can inspect copy counts and bytes through
`GET /api/grids/admin/bases/:baseId/backup-usage`, including for trashed bases.
The response adds `activeHolds` and
`maxObjects` (3), `backupBytes` and `backupBytesComplete`. Byte accounting runs
only for this explicit inspection, within five seconds and at most 200 listed
objects. A false completeness flag means the corresponding value is a lower
bound; zero measured bytes with `backupBytesComplete: false` is not zero usage.
The report takes no base lock and is a live inventory, so concurrent writes,
restores or cleanup may change the objects while it reads them. Completeness
describes coverage of that listing, not a frozen snapshot.
Base Manage alone does not grant this operator access. Invalid base IDs return 400.

Destructive schema changes reserve space for their new backup under the base
lock. The existing budget is three full objects: the active base, its previous
backup and the new backup during a change. If retained copies would exceed that
budget, the change returns `BASE_BACKUP_CAPACITY` (409) before creating another
copy or changing data. A retry of the same failed backup version may replace
its existing copy. Additions and label edits remain available. Existing copies
above the budget are preserved; the bound refuses further growth through
destructive schema changes, including when copies remain for reasons other than
a Hold. Fields and rules show a localized capacity message directing the person
to a Cloud administrator who can review kept copies and preservation Holds.
The capacity listing shares the existing five-second cleanup deadline.
A refused capacity check also
tries cleanup after releasing the lock; if it frees space, repeat the change.

Trash lifecycle markers contain only record identity, revision and deletion
stamps; historical record images remain separately stored.

Grids binds the schema Hold guard at runtime startup with the schema-content
contract. Active base or affected table Holds refuse the schema change
with `PURGE_HELD` (409).
A failed guard evaluation when removing tables, fields or list columns or
converting stored values returns `PURGE_GUARD_UNAVAILABLE` (503). Additions and
label edits remain available. A refused change leaves data and backups intact.
The guard checks base and affected table Holds under the same base lock as
the change; it uses the supplied transaction rather than another connection.

## Recover draft-removal jobs

Grids starts the `grids:v2-destruction` Sync job consumer and a bounded
recovery scan with its runtime. PostgreSQL keeps the confirmed selection
and each item's outcome after queue retention or a process restart.
Keep `grids.destruction_jobs` with the application's PostgreSQL data.
Maintenance stops new deliveries and drains accepted steps. An independent
heartbeat renews an in-flight claim even while a storage request is waiting.

The consumer processes one delivery globally at a time, with up to 20
selected records. Each claim lasts three 30-second storage budgets and is
renewed every third of that lease. Recovery reads at most 20 jobs per tick.
Three interrupted recoveries leave a visible failure rather than retrying
forever. A manual retry starts another attempt and keeps completed items.
Both PostgreSQL admission and the SQLite mutation check a per-job fence;
a delayed older claim cannot lower a newer fence.

Managers inspect results through `GET /api/grids/bases/:id/retention/jobs/:jobId`.
For `queue_unavailable`, restore queue availability and retry the job.
For a Hold, policy or changed-record refusal, resolve the reported reason;
review changed records again. For `step_unknown` or `claim_lost`, inspect the
per-item results and retry the exact job as its confirming identity.
An unresolved cancellation stays `cancelling` and recovery retries its
external fence. Repeating the cancellation request is also safe.
After a backup restore retires the original generation, cancellation can
settle without changing the new generation. Uncertain item results remain
visible. Start a fresh review for that generation.
A committed record-purge intent can still block backup restoration after
job cancellation; retry that exact removal to establish its outcome.

A successful job confirms removal of its selected trash rows. It does not
confirm destruction of audit images or copies in backups or old generations.
