---
title: Move Mail files to object storage
navTitle: Mail file storage
section: Operations
order: 1164
description: Check the target bucket, move Mail files, verify every copy and rehearse a restore before reclaiming disk space.
tags: [mail, operations, storage, database]
updated: 2027-01-01
---

# Move Mail files to object storage

Mail can store its file bytes in a private [object store](/en/docs/operations/object-store).
Postgres keeps identities, permissions, search data, references and sync state.
This covers raw messages, text and HTML files, attachments, embedded images,
draft uploads, outgoing copies, recovery files and signature logos. The source
for the move is the local archive, including mail no longer on the provider.

Before upgrading an older installation, review the [internal notes migration](/en/docs/operations/mail-collaboration-actions).
That startup step records schema version 7 and moves earlier summaries to
internal entries even when all file bytes stay in Postgres. Back up the
database before the upgrade.

Deploying the readers leaves new writes in Postgres. Activation, copying,
verification and releasing the database blocks are separate decisions. Plan
for both copies, backups and temporary uploads to coexist. Never remove the
database copies to make space for the transfer.

## Inspect the installation

Use a Cloud administrator profile for the intended installation. Set
`PROFILE` to that profile's name. This first command reads live counts.

```sh
cld --profile "$PROFILE" --json mail admin storage objects
```

Compare `databaseOnly`, `both` and `objectsOnly` with `totalFiles`.
These count complete, distinct file records. A shared file can serve many
messages. `databasePayloadBytes` includes the database side of both copies.
`databaseBlocksBytes` measures allocated space including indexes and TOAST.
Track legacy logos separately with `pendingLogos` and `logoCopies`.
`pendingUploads` counts incomplete database files. Check `copyErrors` and
`integrityErrors` even if the storage totals look right. A reference does
not prove the bytes are still intact.

The same report includes the current size, index size, active runs and expired
rows for [sync history](/en/docs/operations/mail-background-database-work).
Moving message files does not shrink that relation.

## Prepare a bucket

1. Configure the private bucket and its backup. Set `mail.storage_bucket`
   to `default` or the ID of a connected bucket. Administration > Storage
   shows the ID of each bucket. The value is JSON, so keep the double quotes:

   ```sh
   cld --profile "$PROFILE" admin settings set mail.storage_bucket --app mail --value '"default"' --yes
   ```

   This stores the setting and nothing else. It moves no file and does not
   activate the bucket. After [activation](#activate-new-writes), Mail keeps
   writing to the active bucket, also when you choose another one here.
   Check the effective destination and retain access to it across
   configuration changes. Do not repoint the bucket.
2. Compare `maxBytes` with `requiredBytes`. Mail needs the larger of the
   biggest existing file and the 512 MiB import limit. The installation-wide
   `storage.max_object_bytes` default of 32 MiB can even be smaller than a
   25 MiB attachment encoded as MIME. Review the impact on other applications
   before changing it. The transfer never raises limits.
3. Set `storage.deleted_object_retention_days` at least as high as the
   oldest database backup you might restore. The default is 30 days.
   Mail schedules unused objects for deletion at retirement. Configure a
   lifecycle for abandoned multipart uploads.
4. Make a [complete backup](/en/docs/operations/back-up-and-restore). Rehearse
   restoring it in isolation. Disable all external deliveries and provider
   connections during the rehearsal.

The following probe creates a temporary multipart upload, reads it in full,
checks a byte range and deletes it. A failure can leave a cleanup reservation.
Resolve failures and confirm `supported` before proceeding.

```sh
cld --profile "$PROFILE" --json mail admin storage check
```

## Activate new writes

Upgrade every Mail process first. Schedule a maintenance window, stop new Mail
work and drain all writers. Keep an upgraded administration endpoint available.
Confirm the exact bucket ID printed by the check in place of `default` below.

```sh
cld --profile "$PROFILE" --json mail admin storage activate --bucket default --yes
```

This records the active bucket at schema version 8 and blocks legacy file
inserts. Restart every Mail process to load the active bucket before reopening
traffic. Check `activeBucket` and exercise a draft attachment, a download and
a range read. Existing uploads can finish in their original format. Wait for
them to complete or expire. New draft uploads use the chunk size returned by
the server.

**Recovery boundary.** Before activation, a rollback requires a reader that
supports the internal notes migration. To return to an earlier schema, restore
the pre-upgrade backup. After activation, every reader must also understand object references.
Changing the setting does not move existing data. Repair storage access or
deploy a compatible reader. Removing the version marker or restoring only
an old database can lose new messages or repeat deliveries.

## Copy existing files

```sh
cld --profile "$PROFILE" --json mail admin storage transfer --operation copy
cld --profile "$PROFILE" --json mail admin storage objects
```

The minute worker starts up to 100 files per pass, with a 512 MiB budget
and a 45-second window to start work. A larger legacy file can run alone.
Each file lease expires after 15 minutes.
It streams the source, checks its length and SHA-256 digest and reads the
object back before publishing a reference. It keeps existing file IDs,
database blocks and logo bytes. Active reads use a published object. A storage
outage is visible and does not silently redirect new data to Postgres.

Use `--operation pause` to stop publishing copies and `--operation resume`
to continue. A paused or interrupted worker can leave a lease in place
for up to 15 minutes. A late response cannot publish into a resumed run.
For a failed run, inspect `copyErrors`, `integrityErrors` and the storage
service. Mail blocks reads and reuse of a known damaged object until it
passes verification. When the next message or draft brings the same file,
Mail stores that copy, reads it back and uses it for the older messages too.
`integrityErrors` then goes down without your help, and only the failed run
still needs `--operation resume`. Otherwise restore the object from a trusted
copy and resume the failed verification or start a new `verify` run. Do not
mark the file as verified by hand. The hourly cleanup worker retries abandoned writes
and due deletions. `cleanupPending` also includes future deadlines.
Investigate persistent `cleanupFailed` counts.

While the bucket is full or the storage does not answer, mailboxes wait. No
message counts a failed attempt, and loading goes on by itself once the
storage takes files again. If the storage refuses only one file, for example
because it is larger than `storage.max_object_bytes`, only that message counts
a failed attempt and the others load.

## Verify and restore

After `copy` completes, confirm zero `databaseOnly`, `pendingUploads`,
`pendingLogos` and `copyErrors`. Run another copy if a legacy upload
finished late. Then run an independent full read.

```sh
cld --profile "$PROFILE" --json mail admin storage transfer --operation verify
cld --profile "$PROFILE" --json mail admin storage objects
```

Wait for `run.operation` to be `verify`, `run.state` to be `complete`
and `run.remaining` and error counts to be zero. Back up both stores again.
Restore to an isolated database and bucket, keeping workers and outbound
network access disabled. Verify every restored length and digest. Exercise
authorized and denied downloads, ranges, draft attachments, embedded images
and sent messages. Compare message, draft, outbox and pending command counts
before and after. Reconcile any pending delivery with the provider before
enabling workers on a restored installation.

## Release database space separately

No worker deletes the legacy blocks of a live file. The following **destructive
maintenance transaction** requires a separate decision after a successful
restore rehearsal. Drain all Mail readers, writers, uploads and workers.
Recheck the target database, backups, latest verification and free disk space.
The locks exclude concurrent access. On a timeout or failed guard, roll back
and investigate. Never bypass the guard.

```sql
BEGIN;
SET LOCAL lock_timeout = '2s';
LOCK TABLE mail.object_transfer, mail.mailbox_logo_versions,
  mail.message_part_blobs, mail.message_part_chunks IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE checked timestamptz;
BEGIN
  SELECT started_at INTO checked FROM mail.object_transfer
    WHERE operation = 'verify' AND state = 'complete' AND stopped_at IS NOT NULL;
  IF checked IS NULL
    OR NOT EXISTS (SELECT 1 FROM mail.schema_migrations
      WHERE version = 8 AND name = 'mail_object_storage')
    OR EXISTS (SELECT 1 FROM mail.message_part_blobs
      WHERE NOT complete OR object_id IS NULL OR object_bucket IS NULL
        OR object_verified_at IS NULL OR object_verified_at < checked
        OR copy_claim IS NOT NULL OR copy_error IS NOT NULL)
    OR EXISTS (SELECT 1 FROM mail.mailbox_logo_versions l
      LEFT JOIN mail.message_part_blobs b ON b.id = l.blob_id
      WHERE b.id IS NULL OR l.byte_length IS DISTINCT FROM b.byte_length
        OR l.sha256 <> b.content_hash OR l.copy_claim IS NOT NULL OR l.copy_error IS NOT NULL)
  THEN RAISE EXCEPTION 'Mail verification or upload drain incomplete';
  END IF;
END $$;
UPDATE mail.mailbox_logo_versions SET content = NULL WHERE content IS NOT NULL;
UPDATE mail.message_part_blobs SET database_copy = false, chunk_count = 0
  WHERE database_copy;
TRUNCATE ONLY mail.message_part_chunks;
COMMIT;
```

Compare `databaseBlocksBytes`, `databasePayloadBytes`, `logoCopies`,
`objectsOnly` and filesystem usage with the baseline. Verify representative
reads again before reopening traffic. Old logo pages can remain allocated
for reuse. Follow the [database work guide](/en/docs/operations/mail-background-database-work)
for a separate decision on sync history and indexes.
