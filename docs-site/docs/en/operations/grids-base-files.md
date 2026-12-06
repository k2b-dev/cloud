---
title: Budget Grids v2 attachment storage
navTitle: Grids attachment storage
section: Operations
order: 547
description: Account for record attachments in Grids base quotas, backups and import work.
tags: [grids, files, storage]
updated: 2026-12-03
---

# Budget Grids v2 attachment storage

Grids v2 stores attachment bytes in each base. The base quota includes complete
files and unfinished uploads. Set `grids.max_file_size_mb` for individual uploads
and allow room for SQLite indexes and other records in the base quota.

Each backup or retained generation includes its own attachment bytes. Retaining
several generations multiplies storage and copy costs; identical hashes deduplicate
within a base, not across generations. Import also reads, verifies and writes
attachment blocks, so plan temporary disk space and processing time for them.

The `v2.file.upload` capability uses the same upload limit and storage as HTTP
uploads. Its reservation and completed receipt live in Postgres for 24 hours;
the hourly attachment job removes expired rows in pages of 1,000. It does not
keep a database transaction or base lock while receiving or storing bytes.
The receiver buffers at most the declared file size, bounded by the installation
limit; assembling the file can temporarily hold a second copy in memory.
The receipt commits under the base lock after checking current access,
generation and schema again. Refused or interrupted writes can leave unused
files, which follow the existing attachment cleanup lifecycle.
Code requires its ordinary explicit Write grant; this capability creates no
access grant.

Grids schedules attachment cleanup hourly, at minute 41 UTC, through the Sync
scheduler `grids:v2-file-sweep` (schedule `grids:v2-files:cleanup`). After downtime,
only the latest missed slot runs. Each pass uses a cutoff of its start time
minus the engine's `FILE_STAGING_IDLE_MS` (48 hours). The cutoff measures
inactivity: every successful staging write, including an identical block retry,
renews the upload's activity time. Resuming an old upload therefore protects its
blocks. Unfinished uploads exactly at the cutoff or newer stay. Published files stay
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
`grids.v2_base_bytes` only sets the quota of new bases and does not cap cleanup
of older bases that retain a larger quota.
It continues through
byte-limited staging batches and published-file pages with lease heartbeats.
Locked files and references in records or retained audit images stay.
Audit-referenced attachments follow audit-image retention.

A failed base logs a warning with its base ID; the pass continues with the next
base and tries the failed one at the next hourly slot. Start and stop are
serialized, so shutdown during scheduler provisioning
finishes draining startup before a later restart. Maintenance quiesce and shutdown
stop the worker and cancel its
in-flight directory and rsql requests before dependencies close. Cleanup never
walks backup objects; it follows the directory's current generation, whose
engine fences refuse writes if a restore retires it concurrently.

See [Grids v2 base files](/en/docs/reference/grids-base-files) for the engine
contract.
