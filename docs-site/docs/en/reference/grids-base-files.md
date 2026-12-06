---
title: Grids v2 base files
navTitle: Grids base files
section: Reference
order: 546
description: Store record attachments inside a Grids v2 base and retain their bytes through finalisation, backup and import.
tags: [grids, sqlite, files]
updated: 2026-12-06
---

# Grids v2 base files

A Grids v2 base owns its record attachments. The SQLite database stores both
metadata and BLOB chunks, so its storage quota, snapshots and backups include
the file bytes. There is no separate external file object to back up.

A file field refers to `file:<sha256>:<name>`. The hash uses 64 lowercase
hexadecimal characters. Identical bytes are stored once per base, while
references may use different display names. Names exist only in those references.
Names contain 1–255 Unicode characters, with no C0/C1 control characters, slash,
backslash or bidi overrides/isolates (U+202A–202E and U+2066–2069).
`parseFileRef` in `engine/files.ts` decodes this format; SQL writes
enforce the same names. Download services encode the name as RFC 6266 `filename*`.
Metadata keeps the media type, byte size, chunk count, creation time and request actor.

## Write through the engine

After the owning service checks Write on the base, it computes SHA-256 from
the upload bytes and calls these methods on its open `GridsBase`:

- `stageFileChunk(actor, { sha256, n, bytes, maxBytes })` writes one unpublished
  block and refreshes its activity time and actor in the same transaction. The
  service supplies its resolved file-size setting as `maxBytes`; the position
  and block must fit that budget. Identical retries also renew activity, keeping
  the publication marker. Different bytes at the same position return `file_conflict`
  and roll back the activity update.
- `readFileUpload(sha256)` reads `{ uploadId, startedAt, startedBy }`, or `null`.
  `startedAt` and `startedBy` describe the latest successful staging activity.
  Read this marker before verifying the stored blocks.
- `publishFile(actor, { sha256, type, size, chunks, uploadId })` publishes its
  metadata only after every block is present, the lengths match and the upload
  marker still matches the one read before verification. A changed marker
  returns `file_changed`; restart stored-block verification before retrying.
- `claimFile(actor, sha256)` refreshes an existing file's claim time in one
  transaction and returns whether it exists. The service checks reuse access
  before calling it for a deduplicated upload.
- `readFile(sha256)` reads published metadata; `readFileChunk(sha256, n)`
  reads one published block as bytes. Both return `null` when absent.
- `readStagedFileChunk(sha256, n)` reads one stored block for the authorized
  upload service to verify before publication. It is not a public download path.
- `discardFileChunks(actor, { sha256, limit? })` removes only unpublished
  blocks of that upload, returning the removed count. Batches default to 100
  and permit at most 1,000 blocks, matching the engine page limits. Repeat
  after a full batch; zero means no unpublished blocks remained in that turn.
- `sweepStagedFiles(actor, { olderThan, maxBytes, limit? })` removes a batch of expired,
  unpublished upload hashes and their blocks, returning the removed hash count.
- `collectUnusedFiles(actor, { olderThan, maxBytes, after?, limit? })` examines one page of published
  hashes and removes only unlocked files with no active record, trash record or retained audit
  reference whose creation and latest claim both precede the cutoff.
  It returns `{ after, removed }`; continue with `after` until null.
  Both maintenance methods default to 100 hashes and allow at most 1,000.
  Their selected files' actual block bytes must also fit `maxBytes`. A single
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

The engine exports `FILE_CHUNK` from `engine/files.ts`: 393,216 bytes.
It also exports `FILE_STAGING_IDLE_MS`, the 48-hour inactivity window for
unfinished uploads. The Grids scheduler derives its cutoff from this constant;
upload services must use the same constant when enforcing a staging lifetime.
Hex encoding fits one chunk inside the 1 MiB RSQL request and 4 MiB response
limits. All blocks except the last are full. An empty file has one empty
block. A partial upload can leave blocks without a published header; those
blocks count toward the base quota but are not a readable file. Cleanup
protects published files in the same transaction. The upload service coordinates
cancellation and cleanup for its hash. The service chooses `olderThan` from its
upload lifetime and excludes active uploads; the engine does not choose a timeout.
Published headers leave the staged-upload age index. Collection uses keyset pages,
an indexed audit-reference catalog and per-field record indexes. Trash
snapshots have their own indexed reference catalog, independent of audit images;
restore and purge remove only that snapshot's derived references. Import and
preview upgrades rebuild these references from the retained snapshots. References
in retained audit images keep their files, including after fields or tables disappear;
these contents belong to audit-image retention, not unused-file collection.
Publication and deduplicated claims reserve a service-defined interval before
the first record save. Choose `olderThan` to preserve this interval; a claim is
not a permanent record reference. Discard and sweep invalidate the active upload
marker. After a partial discard, remaining blocks retain a cleanup-only catalog
entry; the next staging call creates a fresh upload nonce.

The upload service owns the file-size setting, filename cleanup and media
type normalization. A read service checks Read through the base, record and
file field before streaming blocks. Knowing a hash grants no access.
Before `publishFile`, the upload service reads the upload marker, then hashes the stored blocks via
`readStagedFileChunk`, rather than rely only on the incoming stream. This takes
N block reads, bounded by `grids.max_file_size_mb`; missing blocks or a different
hash refuse publication. Pass that same marker's `uploadId` to publication.
A newly assigned record hash must have been uploaded
by that caller in the current session or already be readable to that caller.

## Upload through a capability

`v2.file.upload` targets `grids.v2_base`. Its input names `table`, `field`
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

Lasting Code can prepare a draft invoice: calculate VAT, generate PDF and XML
FileRefs, upload both files and attach their references with `v2.record.update`.
A person then reviews and finalises the draft. `v2.record.finalize` requires
confirmation (`cannot_undo`); a Code version that declares it is refused with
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
and its chunks cannot be replaced, changed or deleted. Multiple finalised
records can share the same bytes. Removing a field or table does not release
an existing file lock.

## Snapshot and import

Snapshots and backups include metadata, chunks and locks. An import copies
published files one bounded block at a time, verifies their SHA-256 and
structure, and reconstructs any lock omitted from a finalised record's file.
It rejects missing or altered file content and discards unpublished orphan
blocks. The import output budget includes file bytes and rebuilt indexes.
The audit-reference catalog is derived from imported audit images, not trusted
from an imported index. It is append-only; a future authorized audit-image
destruction path must update it through a dedicated engine operation. Catalog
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
