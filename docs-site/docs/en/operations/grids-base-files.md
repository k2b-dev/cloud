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

The file engine offers bounded cleanup operations; it does not schedule them or
choose an upload timeout. The owning service coordinates active uploads and
supplies the expiry cutoff and actual-block byte budget. For published files,
the cutoff also preserves the interval from publication or deduplicated claim
until the record is saved. Unused-file collection preserves locked files and
references in records or retained audit images. Audit-referenced attachments
follow audit-image retention. See [Grids v2 base files](/en/docs/reference/grids-base-files)
for the engine contract.
