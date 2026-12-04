---
title: Operate Grids v2 trash
navTitle: Grids trash
section: Operations
order: 822
description: Preserve deleted drafts and bases, and recover interrupted removals from trash.
tags: [operations, grids, sqlite, retention]
updated: 2026-12-04
---

# Operate Grids v2 trash

With `grids.v2_preview` enabled, deleting a draft or base retains its storage
and grants. Removing a draft from trash keeps its historical audit contents
and backups; include them in capacity planning. Finalized
individual records require a reversal; a whole base can retain finalized
records in its trash. The [trash contract](/en/docs/reference/grids-trash)
defines permissions, HTTP routes and services for recovery and purge.

The v2 base sidebar opens **Trash** for deleted drafts. **Deleted bases**
opens base recovery and remains reachable from the empty Grids start page.
Restore requires Write for drafts and Manage for bases; removal from trash
requires Manage and confirmation. A missing purge guard leaves the entry
visible and returns 503; the UI offers a retry without claiming deletion.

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

Removal from trash requires the retention/Hold module's startup guard. An
absent or unreachable guard refuses deletion with `PURGE_GUARD_UNAVAILABLE`;
there is no permissive default. Base removal commits a purge intent before
touching storage. A failed removal retains `purgeStartedAt` in the trash:
restore is then refused, and repeating purge with the same deletion UUID
finishes cleanup. `PURGE_PENDING` (409) asks for another bounded cleanup turn;
each turn removes at most 20 storage copies within five seconds.
Hold mutations must reject a started purge under the same
base-row lock. Audit metadata always remains. Historical contents and backups follow the
table retention period; record removal alone does not erase them.
History keeps the previous values and referenced files under ordinary Read
access until the separate retention mechanism erases the images after the
period, hold checks and administrator confirmation. That erasure is still
an open retention slice.

New Grids bases enable RSQL's FTS overwriting at creation. Import candidates
also enable it before publication. This storage setting does not authorize
erasure or replace the retention checks. The storage-completion contract uses
RSQL's bounded `purge()` operation; retained audit images and backups still
need their separate authorized erasure path. Earlier bases may contain FTS
residue from before this setting was enabled. Imported FTS contents have
unverified protection history; storage completion refuses them with
`fts_residue` until the affected derived indexes have been recreated under
protection.

Record removal also commits intent and audit first. Pending intents in
`grids.v2_record_purges` block record and backup restoration; retry the same
record revision to finish. Hold writers must reject pending affected intents
under the base lock. Completion failures after rsql committed can be retried
without a second removal event or audit.

An installed guard checks holds for backup restoration and cleanup while the
base lock is held, including cleanup without a request caller. Before the
retention module installs a guard, those backup operations keep working;
removal from trash remains refused. An installed guard that cannot answer
preserves the backups. Trash lifecycle markers contain only
record identity, revision and deletion stamps; historical record images have
their separate retention contract.

Grids binds the schema Hold guard at runtime startup with the schema-content
contract. It is separate from the overall purge guard: backup restoration
and cleanup retain their current behavior until complete destruction fences
are installed. Active base or affected table Holds refuse the schema change
with `PURGE_HELD` (409).
Without an effective guard, removing tables, fields or list columns and
converting stored values returns `PURGE_GUARD_UNAVAILABLE` (503). Additions and
label edits remain available. A refused change leaves data and backups intact.
The guard checks base and affected table Holds under the same base lock as
the change; it uses the supplied transaction rather than another connection.
