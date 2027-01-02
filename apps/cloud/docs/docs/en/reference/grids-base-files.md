---
title: Grids v2 base files
navTitle: Grids base files
section: Reference
order: 546
description: Store private attachments in S3 and keep references intact through finalisation, backup and import.
tags: [grids, sqlite, files]
updated: 2026-12-30
---

# Grids v2 base files

Grids keeps record attachments in the application's private area of the
default Cloud object store. The installed RSQL database holds metadata
and an immutable object UUID for each content hash. Backup copies within
the same base share these objects. Each portable SQLite export embeds
the bytes so it can move between installations.

A file field refers to `file:<sha256>:<name>`. The hash uses 64 lowercase
hexadecimal characters. Identical bytes are stored once per base, while
references may use different display names. Names exist only in those references.
Names contain 1–255 Unicode characters, with no C0/C1 control characters, slash,
backslash or bidi overrides/isolates (U+202A–202E and U+2066–2069).
`parseFileRef` in `engine/files.ts` decodes this format; SQL writes
enforce the same names. Download services encode the name as RFC 6266 `filename*`.
Metadata keeps the media type, byte size, chunk count, creation time and request actor.

## Write through the engine

The service checks Write on the base, enforces the upload limit and
computes SHA-256 from the bytes. A new upload follows three steps.

1. `stageFile(actor, { sha256, bytes, maxBytes, signal? })` writes to
   a fresh private object. It reads the object back and verifies the size
   and digest before recording its UUID in `grids_file_objects`.
2. `readFileUpload(sha256)` returns the current proof of staging with
   its time and actor. A later upload of the same content can replace
   the proof before publication.
3. `publishFile(actor, { sha256, type, size, chunks, uploadId })`
   validates the matching proof inside the write transaction.
   A stale proof returns `file_changed`. The service retries up to
   three attempts and then asks the caller to retry.

For an existing hash, the service verifies the object and calls
`claimFile(actor, sha256)` to renew the save window. A draft can set
only an attachment claimed by its own actor, or by the same person in the
browser or with a personal key, for this base, table and
field. The record write redeems the claim. Keeping the same reference
on an existing record needs no new claim.

## Cleanup

- `discardFileChunks` invalidates an unpublished upload.
- `sweepStagedFiles(actor, { olderThan, maxBytes, limit? })` removes
  expired staging references in batches and returns the count.
- `collectUnusedFiles(actor, { olderThan, maxBytes, after?, limit? })` examines one page of published
  hashes and removes only unlocked files with no active record, trash record or retained audit
  reference whose creation and latest claim both precede the cutoff.
  It returns `{ after, removed }`; continue with `after` until null.
  Both maintenance methods default to 100 hashes and allow at most 1,000.
  Their selected files' declared file sizes must also fit `maxBytes`. A single
  next file exceeding the budget throws `FileMaintenanceBudgetError` with code
  `file_budget`, `requiredBytes` and `details.bytes`, without deleting it. Both
  byte fields name the required maintenance budget. A maintenance service
  can retry that page with the required bytes. These bytes are already stored;
  a quota setting for newly created bases must not cap their cleanup.
  Each complete hash is removed
  atomically, and the budget applies across all selected hashes in that turn.
  Published-file collection also preflights the complete atomic SQL request,
  including its schema and actor fences. A schema-wide plan above rsql's
  statement or request-byte budget is refused before changing any files.
  New schemas have at most 2,912 file fields across all tables, derived from
  the collector's 100-statement budget, five fixed statements, four context
  statements and groups of 32 references. Long names can reach the request-byte
  limit earlier. Create, schema changes and upload import validate the cleanup
  request before mutation. Stored legacy schemas remain readable and can
  shrink; a refused scheduled cleanup logs the base ID and error code
  `file_collection_budget`, with guidance to remove file fields or shorten names.

Pass the request identity as `actor`; the access subject decides grants.
These methods establish the engine transaction context and enforce schema
and restore fences. File services must not create their own tables or bypass
this context with direct storage writes.

## Download

The service checks the caller's access to the record and resolves the
file field. The name and the digest alone grant no access. Each download
reads one private object and rechecks Read before each 393,216-byte
block. The stream withholds the final block until both size and SHA-256
match. Cancellation interrupts the object read.

## Storage layout

Layout 4 uses one private UUID per staged or published object, scoped
to a base. No live `grids_file_chunks` table exists after conversion.
The object ID stays internal. Portable SQLite files use layout 3 with
bounded blocks, including one empty block for a zero-byte file. Grids
reserves `stageFileChunk` for that embedded layout.

The inactivity cutoff is 48 hours (`FILE_STAGING_IDLE_MS`). See
[attachment storage](/en/docs/operations/grids-base-files) for
migration, backup and cleanup.

## Upload through a capability

`file.upload` targets `grids.base`. Its input names `table`, `field`
and `file: { name?, mediaType, size }`; send the bytes through the returned
write stream. Code passes a run-bound FileRef for `file` and receives the
completed receipt after transfer. This does not accept arbitrary sandbox bytes.
See [Binary streams](/en/docs/platform/capabilities#binary-streams).

The Action uses the shared silent policy and requires an idempotency key.
Preparation returns `{ uploadId, file: null }`; completed writes and status
return `{ uploadId, file: { ref, name, type, size } }`. The name defaults to
`file` when absent and follows the HTTP upload's cleanup and media-type rules.
The file is uploaded for that caller, table and field. Assign `file.ref` in a
record write within the normal 24-hour claim window. Uploading does not assign
a file to a record or change its revision.

An upload belongs to whose rights apply. A person can go on in the browser with
an upload that a personal key began, and the other way round. To go on, send the
same request again with the same idempotency key: it answers with the same
upload and a stream reference for the sign-in that asks. The reference of the
first sign-in does not work in the second one. Whoever goes on needs Write. A
sign-in that allows less than the first one gets no reference. See
[Binary streams](/en/docs/platform/capability-invocation#binary-streams).

Lasting Code can prepare a draft invoice: calculate VAT, generate PDF and XML
FileRefs, upload both files and attach their references with `record.update`.
A person then reviews and finalises the draft. In a chat, `record.finalize`
requires confirmation (`cannot_undo`); a Code version that declares it is refused with
`code_unattended_forbidden`. See [Code policy](/en/docs/platform/code-policy).

Write is checked during preparation, review and every stream verb, including
after receiving and storing the body. `grids.max_file_size_mb` is checked at
preparation, storage and receipt; lowering the setting can refuse an existing
reservation with `FILE_TOO_LARGE`. The receiver stops at the smaller of the
installation limit and the declared byte count; excess bytes cancel the body
immediately. A shorter body is also refused. The transport uses a write stream;
the receiver buffers the file before passing it to the existing storage service.
The static manifest uses the platform's safe-integer transport ceiling; the
installation's setting remains the effective upload limit.

Receipts and reservations expire after 24 hours. Retry the same metadata with
the same idempotency key after a lost preparation response; query stream status
after a lost write response. Concurrent writes can store independently; their
receipts serialize and return the committed result. Aborting a completed upload
preserves its receipt. Completed retries and status calls do not renew the
normal file claim. If it expires or is lost and a record write returns
`FILE_UNCLAIMED`, upload the FileRef with a new idempotency key before retrying
the record write; existing bytes deduplicate.
Cancellation stops further receiving and storage steps; it does not remove
a file already published. A schema change or generation switch before the receipt
commits returns `FILE_UPLOAD_CHANGED`; prepare a new upload. Unused files left
after a refusal follow the existing attachment cleanup lifecycle. A generation switch also
invalidates earlier stream receipts. While v2 is disabled or a base is trashed,
the capability finds no base.

## Finalisation and immutable data

Published content and metadata cannot be replaced under the same hash.
Changed bytes need a new file and a changed field value on a draft.
Finalisation locks every managed file the record references in the same
SQLite transaction as its record, audit and sequence number. SQL writes
enforce the same rule.

A managed reference to a missing or unpublished file refuses any record write
with `file_missing` and the field identifier, including drafts and SQL writes. Invalid names return `file_name`. A refusal changes neither the
record nor its next number. Locked metadata cannot be deleted or unlocked,
and every retained copy protects the corresponding object. Multiple finalised
records can share the same bytes. Removing a field or table does not release
an existing file lock.

## Snapshot and import

A schema backup includes metadata, UUIDs, and locks. An export builds
a private SQLite snapshot with verified bytes. An import copies
published files one bounded block at a time, verifies their SHA-256 and
structure, and reconstructs any lock omitted from a finalised record's file.
It rejects missing or altered file content and discards unpublished orphan
blocks. The import output budget includes file bytes and rebuilt indexes.
The audit-reference catalog is derived from imported audit images, not trusted
from an imported index. An authorized audit-image
destruction path must update this append-only catalog through the engine. Catalog
and collection recognize the hash prefix even if an older reference name no
longer passes current validation. Upload markers and unpublished blocks are not imported.

New databases initialize in transactions of at most 100 statements, RSQL's
limit. Their format and schema marker is written last; a partial bootstrap
cannot open as a usable Grids base.
Schema changes reserve five of those entries for context, migration and schema
writes, leaving at most 95 generated statements. Retargeting a reference reserves
two more for the transactional trash check, leaving 93. The complete transaction
is checked against the limit before backup or writes; save a larger change in
smaller parts.
Older preview files install missing file tables and guards before opening. The
upgrade tolerates another opener adding the same missing preview column;
other storage failures remain errors and leave installation resumable. The
upgrade replaces existing file triggers, rebuilds audit references in pages of 1,000 rows and records previously
unstamped blocks with the upgrade time. It does not invent an earlier upload age.
