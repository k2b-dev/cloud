---
title: Grids v2 base files
navTitle: Grids base files
section: Reference
order: 546
description: Store record attachments inside a Grids v2 base and retain their bytes through finalisation, backup and import.
tags: [grids, sqlite, files]
updated: 2026-12-03
---

# Grids v2 base files

A Grids v2 base owns its record attachments. The SQLite database stores both
metadata and BLOB chunks, so its storage quota, snapshots and backups include
the file bytes. There is no separate external file object to back up.

A file field refers to `file:<sha256>:<name>`. The hash uses 64 lowercase
hexadecimal characters. Identical bytes are stored once per base, while
references may use different display names. Names exist only in those references.
Metadata keeps the media type, byte size, chunk count, creation time and request actor.

## Write through the engine

After the owning service checks Write on the base, it computes SHA-256 from
the upload bytes and calls these methods on its open `GridsBase`:

- `stageFileChunk(actor, { sha256, n, bytes })` writes one unpublished block.
- `publishFile(actor, { sha256, type, size, chunks })` publishes its
  metadata only after every block is present and the lengths match.
- `readFile(sha256)` reads published metadata; `readFileChunk(sha256, n)`
  reads one published block as bytes. Both return `null` when absent.
- `discardFileChunks(actor, { sha256, limit? })` removes only unpublished
  blocks of that upload, returning the removed count. Batches default to 100
  and permit at most 1,000 blocks, matching the engine page limits. Repeat
  after a full batch; zero means no unpublished blocks remained in that turn.

Pass the request identity as `actor`; the access subject decides grants.
These methods establish the engine transaction context and enforce schema
and restore fences. File services must not create their own tables or bypass
this context with direct storage writes.

The engine exports `FILE_CHUNK` from `engine/files.ts`: 393,216 bytes.
Hex encoding fits one chunk inside the 1 MiB RSQL request and 4 MiB response
limits. All blocks except the last are full. An empty file has one empty
block. A partial upload can leave blocks without a published header; those
blocks count toward the base quota but are not a readable file. Cleanup
protects published files in the same transaction. The upload service coordinates
cancellation and cleanup for its hash; chunk rows carry no age or upload lease,
so this API does not infer a retention period or sweep active uploads.

The upload service owns the file-size setting, filename cleanup and media
type normalization. A read service checks Read through the base, record and
file field before streaming blocks. Knowing a hash grants no access.

## Finalisation and immutable data

Published content and metadata cannot be replaced under the same hash.
Changed bytes need a new file and a changed field value on a draft.
Finalisation locks every managed file the record references in the same
SQLite transaction as its record, audit and sequence number. SQL writes
enforce the same rule.

A managed reference to a missing or unpublished file refuses any record write
with `FILE_MISSING` and the field identifier, including drafts and SQL writes. A refusal changes neither the
record nor its next number. Locked metadata cannot be deleted or unlocked,
and its chunks cannot be replaced, changed or deleted. Multiple finalised
records can share the same bytes. Removing a field or table does not release
an existing file lock.

## Snapshot and import

Snapshots and backups include metadata, chunks and locks. An import copies
published files one bounded block at a time, verifies their SHA-256 and
structure, and reconstructs any lock omitted from a finalised record's file.
It rejects missing or altered file content and discards unpublished orphan
blocks. The import output budget includes file bytes and rebuilt indexes.

New databases initialize in transactions of at most 100 statements, RSQL's
limit. Their format and schema marker is written last; a partial bootstrap
cannot open as a usable Grids base.
