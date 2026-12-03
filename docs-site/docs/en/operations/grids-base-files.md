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

Grids schedules attachment cleanup hourly, at minute 41 UTC, through the Sync
scheduler `grids:v2-file-sweep` (schedule `grids:v2-files:cleanup`). After downtime,
only the latest missed slot runs. Each pass uses a cutoff of its start time
minus 48 hours: the upload claim's 24-hour save window plus an extra day.
Unfinished uploads exactly at the cutoff or newer stay. Published files stay
until both publication and their latest deduplicated claim are older than the
cutoff.

The job reads the base directory in pages of 100 and processes one base at a
time. Each engine transaction considers at most 100 file hashes and deletes at
most `grids.max_file_size_mb` MiB of actual block bytes. It continues through
byte-limited staging batches and published-file pages with lease heartbeats.
Locked files and references in records or retained audit images stay.
Audit-referenced attachments follow audit-image retention.

A failed base logs a warning with its base ID; the pass continues with the next
base and tries the failed one at the next hourly slot. A file larger than a
subsequently lowered size limit cannot fit the cleanup budget and also produces
this warning. Maintenance quiesce and shutdown stop the worker and cancel its
in-flight directory and rsql requests before dependencies close. Cleanup never
walks backup objects; it follows the directory's current generation, whose
engine fences refuse writes if a restore retires it concurrently.

See [Grids v2 base files](/en/docs/reference/grids-base-files) for the engine
contract.
