---
title: Operate Grids v2 trash
navTitle: Grids trash
section: Operations
order: 822
description: Preserve deleted drafts and bases, and recover interrupted removals from trash.
tags: [operations, grids, sqlite, retention]
updated: 2027-01-02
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
drafts; Read can list them. They do not change how long copies are kept.
Copies are destroyed only through a confirmed destruction job.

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
The base's own [service accounts](/en/apps/grids/guide#give-a-program-access-to-a-base)
do not reach it in the trash. They work again after a restore and end when the base
is removed permanently.
Only a completed physical base purge reports the owner deletion to Core for
durable Code and account cleanup. An interrupted purge leaves that report
pending until storage removal completes.

Record removal checks the table retention policy and active Holds. A failed
evaluation returns `PURGE_GUARD_UNAVAILABLE` (503). Base removal commits a
purge intent before touching storage. A failed removal retains
`purgeStartedAt` in the trash:
restore is then refused, and repeating purge with the same deletion UUID
finishes cleanup. `PURGE_PENDING` (409) asks for another bounded cleanup turn;
each turn removes at most 20 storage copies within five seconds. The answer is the
same when another request held the base or one of its service accounts.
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
guards atomically when invoked by a confirmed audit-image job target. The
guard upgrade alone starts no destruction. Receipts survive export/import, but do
not establish deletion across copies or physical storage completion. See the
[retention reference](/en/docs/reference/grids-retention#confirmed-content-targets).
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

The runtime backup guard checks Holds for restoration under the base lock. Automatic cleanup retains copies, including those without a Hold: it cannot supply an explicit destruction confirmation. `CONTENT_CONFIRMATION_REQUIRED` explains this refusal. Managers review exact obsolete copies and submit confirmed targets to the durable destruction job. Current content and its required backup remain protected. Copy removal requires complete attribution, an elapsed period for every contained table, and no matching Hold.


Backup restore also checks `grids.content_destructions` in PostgreSQL before
touching the current file or a backup. A pending confirmation returns
`RESTORE_DESTRUCTION_PENDING`; cancel it only if its destructive step never
started. An unresolved result returns `RESTORE_DESTRUCTION_UNKNOWN`.
The internal reconciliation entry lets a current manager record exact engine
receipts without repeating destruction. If no receipts exist and a strictly
newer schema version fences the original selection, it records `superseded`
and removes that confirmation's restore barrier. Ambiguous evidence remains
unresolved; an absent file alone never clears the barrier. Whoever confirmed the
destruction may retry the exact selection while authorized and while all
guards pass, or a current manager may reconcile after a real schema change
provides a newer version fence. Without conclusive evidence, restore stays blocked.
Confirmed image or copy destruction returns `RESTORE_CONTENT_DESTROYED` and blocks
restoration of the whole base. This includes destruction of an unrelated old
copy: backup restore remains blocked until restoration can exclude destroyed
content. This is a known limitation. No backup content is silently excluded
or restored. An unavailable state read returns `DESTRUCTION_STATE_UNAVAILABLE`
(503). Preserve this table with the application's PostgreSQL data: its
records outlive base removal and cannot be reconstructed from a restorable
SQLite file. The internal image entry requires this intent-first ordering;
the durable job invokes it only for explicitly confirmed image targets.

Deferred cleanup warnings expose `backupCopies` and `backupCopiesComplete`,
excluding the active object. This is one listing of at most 200 objects within
the existing cleanup deadline; it performs no per-copy storage-size requests.
Cloud administrators can inspect copy counts and bytes through
`GET /api/grids/admin/bases/:baseId/backup-usage`, including for trashed bases.
The response adds `activeHolds` and
`maxObjects` (3, the working budget), `backupBytes` and `backupBytesComplete`. Byte accounting runs
only for this explicit inspection, within five seconds and at most 200 listed
objects. A false completeness flag means the corresponding value is a lower
bound; zero measured bytes with `backupBytesComplete: false` is not zero usage.
The report takes no base lock and is a live inventory, so concurrent writes,
restores or cleanup may change the objects while it reads them. Completeness
describes coverage of that listing, not a frozen snapshot.
Base Manage alone does not grant this operator access. Invalid base IDs return 400.

Published backups and old generations are kept until retention policy permits
explicit confirmed destruction, subject to storage quotas. They do not consume
the three-object working budget. Normal field removals and type changes can
therefore continue while published history is retained.

`grids.retained_bytes` limits their combined bytes per base (default 2 GiB),
separately from the active file's quota. Admission scans storage in pages of
20 objects under the base lock and a 30-second deadline. It reserves the new
copy's bytes, then checks the actual result before publishing. Failed or
incomplete accounting refuses admission. Raising the budget permits retry;
lowering it keeps existing content and refuses further copies until space
is available. A restore also needs room for the generation it retires.

Automatic cleanup removes only provably unpublished working copies, using
the current directory and schema under the base lock. Future restore attempts
and the next schema attempt's backup can be discarded; existing published
copies stay protected. A pending reusable backup name is never offered as a
destruction target.

`BASE_BACKUP_CAPACITY` (409) means unpublished restore work fills the working
slots. Cleanup runs after the refusal; retry when it finishes. If storage
itself is full, `BASE_STORAGE_QUOTA` (409) asks a Cloud administrator to
increase storage before retrying. Do not remove published copies manually
to bypass retention or Holds.

Before removing an explicitly confirmed copy, the job archives its audit
identities and event facts in PostgreSQL, without record values or images.
It commits one page of at most 1,000 rows per delivery. Only a complete archive
permits removal. The same delivery commits the unknown result before sending
the removal request. A refusal before any request keeps a newly started
confirmation cancellable; an interrupted or ambiguous removal stays locked.
An authorized retry can confirm absence and record completion. Another
current manager can also reconcile absence when the archive is complete,
even if the original actor lost access. Presence alone proves no outcome.
Namespace absence is checked at storage itself; stale or missing placement
does not prevent recovery of a fully archived confirmation. While content destruction is unknown, new Holds
return `PURGE_IN_PROGRESS`; establish that outcome before requesting a Hold.
Use `POST /api/grids/bases/:id/retention/jobs/:jobId/items/:index/reconcile`
for the zero-based copy item in a failed or cancelled job. It checks current
Manage, records absence evidence and clears any stale storage placement. It
does not remove an existing copy. Other unfinished
items remain unfinished; only completion of every item settles the whole job.

For an audit-image item, the same endpoint checks the original confirmation's
receipts and finishes required storage cleanup. Any current manager can do this
after the confirming actor loses access. It never repeats image erasure. If
storage is unavailable, the item stays unknown and new Holds remain blocked.
Missing receipts do not permit completion. A superseded selection stays failed
and needs a new review.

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

## Recover destruction jobs

Grids starts the `grids:v2-destruction` Sync job consumer and a bounded
recovery scan with its runtime. PostgreSQL keeps the confirmed selection
and each item's outcome after queue retention or a process restart.
Keep `grids.destruction_jobs` with the application's PostgreSQL data.
Maintenance stops new deliveries and drains accepted steps. An independent
heartbeat renews an in-flight claim even while a storage request is waiting.

The consumer processes one delivery globally at a time, with up to 20
selected targets. Each claim lasts three 30-second storage budgets and is
renewed every third of that lease. Recovery reads at most 20 jobs per tick.
Three interrupted recoveries leave a visible failure rather than retrying
forever. A manual retry starts another attempt and keeps completed items.
Within that budget, an orderly shutdown requeues the same attempt even when
it interrupts storage. Recovery resumes it automatically; unknown items keep
their restore barrier until completion is proven. Storage failures without
worker shutdown remain failed and need an authorized retry or reconciliation.
Both PostgreSQL admission and the SQLite mutation check a per-job fence;
a delayed older claim cannot lower a newer fence.

Managers inspect results through `GET /api/grids/bases/:id/retention/jobs/:jobId`.
For `queue_unavailable`, restore queue availability and retry the job.
For a Hold, policy or changed-record refusal, resolve the reported reason;
review changed records again. For `step_unknown` or `claim_lost`, inspect the
per-item results and have whoever confirmed the job retry it.
For `DESTRUCTION_CONFIRMER_GONE`, the account or the API key that confirmed the
job may not run it any more. Whoever confirmed the job can retry it with a
sign-in that works. Another manager can cancel it and confirm a new one.

If a person confirmed the job, in the browser or with an account that acts with
all their rights, that person can retry it in the browser and with every such
account. This also works after the account that confirmed the job is gone. An
account with rights of its own can only retry its own jobs. See
[Durable destruction jobs](/en/docs/reference/grids-retention#durable-destruction-jobs).

An unresolved cancellation stays `cancelling` and recovery retries its
external fence. Repeating the cancellation request is also safe.
After a backup restore retires the original generation, cancellation can
settle without changing the new generation. Uncertain item results remain
visible. Start a fresh review for that generation.
A committed record-purge intent can still block backup restoration after
job cancellation; retry that exact removal to establish its outcome.

A successful job confirms completion of every selected target. Row targets cover only trash rows. Audit-image targets also require storage completion; copy targets archive content-free audit metadata in PostgreSQL before removing that exact obsolete object. Unselected copies, images, attachments and external exports remain. Keep `grids.copy_audit_metadata` and `grids.content_destructions` in PostgreSQL backups along with job state. Metadata archival advances at most 1,000 rows per delivery. An unknown copy result stays locked until a retry proves completion; cancellation does not declare it absent.

Restore refusals distinguish confirmed destruction (`RESTORE_CONTENT_DESTROYED`),
pending destruction (`RESTORE_DESTRUCTION_PENDING`) and unresolved outcomes
(`RESTORE_DESTRUCTION_UNKNOWN`). Confirmed destruction disables backup restore
for the whole base; reloading cannot enable it. Finish or cancel pending work.
For an unresolved outcome, retry the affected job or reconcile an eligible copy
item before trying restore again.
