---
title: Budget Grids v2 attachment storage
navTitle: Grids attachment storage
section: Operations
order: 547
description: Account for record attachments in Grids base quotas, backups and import work.
tags: [grids, files, storage]
updated: 2026-12-29
---

# Budget Grids v2 attachment storage

## Before upgrading

Connect the default Cloud S3 bucket and allow private reads, writes,
listing, and deletion. Check both `grids.max_file_size_mb` and
`storage.max_object_bytes`. The lower limit constrains an upload.
Include attachments that predate a lower setting when sizing the store.
Allow space for the original databases and the new objects during migration.

Make a [complete backup](/en/docs/operations/back-up-and-restore) first. It holds
Postgres, RSQL, and the private Grids objects from the same moment. Stop every
old Grids process, including readers and background workers, before starting the
new version. An older
reader can try to reinstall the previous storage layout when it opens a
base. New and converted bases reject this attempt before it can change
the layout. A mixed rollout can therefore leave some requests unavailable.

To roll back after conversion, stop Grids and restore the matching backups
together. To recover one base on another installation, import a portable
export that contains the attachment bytes. Verify the records and download
the attachments before resuming writes.

Opening an old base copies each published attachment into a private
object and checks it against its original length and SHA-256. A failure
leaves the old blocks intact. Retry after correcting the storage problem.
The next attempt verifies checkpoints and replaces any missing copy.
One transaction switches the layout and drops the embedded blocks only
after every published file has a verified location. Incomplete staging
without a published header expires at the switch. RSQL can reuse freed
pages even when the file on disk retains its previous allocation.

The hourly job also converts old retained copies, including those in
the trash. Check for remaining rows with
`SELECT count(*) FROM grids.bases WHERE NOT attachments_external`.
Inspect the Grids attachment maintenance logs on repeat failures.
A base without attachments can still operate without S3. Attachments
have no database storage fallback.

## Capacity

The upload budget includes RSQL usage and staged and published objects.
The settings page counts published content once per hash. Each backup
reserves its logical size, while copies from the same base share the
immutable S3 objects. A portable export includes all published bytes.
Allow temporary disk space for both the SQLite snapshot and its rebuild.
A new import receives fresh object IDs in the destination base.

The `file.upload` capability uses the same upload limit and storage as HTTP
uploads. Its reservation and completed receipt live in Postgres for 24 hours;
the hourly attachment job removes expired rows in pages of 1,000. It does not
keep a database transaction or base lock while receiving or storing bytes.
The receiver buffers at most the declared file size, bounded by the installation
limit; assembling the file can temporarily hold a second copy in memory.
The receipt commits under the base lock after checking current access,
generation, and schema again. Refused or interrupted writes can leave unused
files, which follow the existing attachment cleanup lifecycle.
Code requires its ordinary explicit Write grant; this capability creates no
access grant.

## Cleanup

Grids schedules attachment cleanup hourly, at minute 41 UTC, through the Sync
scheduler `grids:v2-file-sweep` (schedule `grids:v2-files:cleanup`). After downtime,
only the latest missed slot runs. Each pass uses a cutoff of its start time
minus the engine's `FILE_STAGING_IDLE_MS` (48 hours). The cutoff measures
inactivity: every successful staging write, including a retry of the same file,
renews the upload's activity time. Resuming an old upload therefore protects its
content. Unfinished uploads exactly at the cutoff or newer stay. Published files stay
until both publication and their latest deduplicated claim are older than the
cutoff.

The job reads the base directory in pages of 100 and processes one base at a
time. Its starting anchor advances by the schedule's UTC hour modulo the base
count; it then walks to the end and wraps once through that anchor. Slot-based
rotation needs no persistent cursor and moves later bases to the front even
when deployments repeatedly interrupt a pass.

Each engine transaction considers at most 100 file hashes. Its initial byte
budget is `grids.max_file_size_mb` MiB.
If an old file exceeds a lowered upload limit, the engine reports its required
bytes. The job retries that page once with the required bytes and keeps that
larger budget for the rest of the base. This budget covers existing blocks;
`grids.base_bytes` only sets the quota of new bases and does not cap cleanup
of older bases that retain a larger quota.
It continues through
byte-limited staging batches and published-file pages with lease heartbeats.
Locked files and references in records or retained audit images stay.
Audit-referenced attachments follow audit-image retention.

Grids records each private area before writing to it so the job can also
locate objects left behind after an interrupted import or a failed upload. It checks up to 100 object keys
at a time against the active database, retained generations, backups, and
working copies. An unreadable or busy inventory defers deletion. Only
unreferenced objects older than the cutoff qualify. An authorized permanent
base purge removes the complete private area in pages of 20 objects.
A failed page leaves the purge intent for retry.

A failed base logs a warning and the pass continues with the next base.
The next scheduled run retries the failed work. Shutdown cancels active
database requests and drains the worker.

See [Grids v2 base files](/en/docs/reference/grids-base-files) for the engine
contract.
