---
title: Grids v2 transfers
navTitle: Grids transfers
section: Reference
order: 545
description: Export SQLite snapshots and resume checked imports through durable Grids v2 jobs.
tags: [grids, sqlite, import, export]
updated: 2026-12-21
---

# Grids v2 transfers

Use `/api/grids/transfers` to export a Grids v2 base or import a SQLite
snapshot as a new base. These routes require authentication.

An export requires current Read access to its source. Only its requesting
principal can read its status or download it. Source access is checked again
while processing and before each download chunk. An import requires a
sign-in that may write and a principal allowed to create a base: a person,
an account that acts with all rights of a person, or an account of the
organization. Every other service account can export each base it may read, but
an import answers `403` before a byte is stored. The same is checked again
when the import becomes a base.

To start, retry or cancel an export, the sign-in has to allow writing, also for
a base that the account only reads. A sign-in that only reads gets `403`, and
[this check comes first](/en/docs/reference/grids-trash#why-a-route-answers-403-or-404). It can
still see the transfers of its person or account and download a finished export.

`accessSubject` owns the transfer and receives its base grant. So a person can
go on in the browser with a transfer that a personal key began, and the other
way round. Every request checks the access of its caller and the limit of its
sign-in. Whoever finishes the upload or retries stands behind the import from
then on. Audit preserves the requesting `actor` identity separately.

## Export a base

In a base's **Settings → General**, **Export** prepares a SQLite download.
The export reads and verifies the private S3 attachments and embeds
them in the SQLite file. The recipient needs no access to the original
bucket. Import assigns new private object IDs to the verified content.
Access rights stay with the installation. The settings show the base's total
storage use and, separately, the size of its published attachments, counted
once per content hash. Unfinished uploads are excluded from the attachment
figure; attachment storage is already part of total storage use.

The dialog checks progress every two seconds for up to the two-minute
snapshot timeout. If preparation takes longer, choose **Check progress**.
A failed attempt offers **Try again**. An interrupted request keeps the same
intent, and closing the dialog stops progress requests without cancelling
the export. Once ready,
**Download** streams the file directly. Its name uses the base's lowercase
slug and the export's UTC creation date, for example
`werkstatt-2026-11-30.sqlite`. Retries keep that name. The dialog uses the
job's filename as soon as preparation starts, and its size once ready.
Reopening the dialog checks the job again. **Export again** prepares a fresh
snapshot after edits. An expired file starts a new export; a refused download
refreshes the job so you can recover. If the export exceeds your transfer
budget, ask an administrator to check the storage limits before trying again.

The adjacent save action can copy the file to a Cloud file provider; that
action holds the file in browser memory.

The size shown before preparation is the base's current storage use.


Send `POST /api/grids/transfers` with a fresh UUID `key`:

```json
{ "kind": "export", "key": "cf446685-c9c3-4782-a55b-e4f7bd4c8ad3", "baseId": "5f3042dd-82bd-45db-aac0-f434d09e431a" }
```

Keep the returned `id`. Read `GET /api/grids/transfers/:id` until its
`status` is `ready`, then download the SQLite file from
`GET /api/grids/transfers/:id/download`. This is a consistent database
snapshot, including its schema, active records, record trash, history and
the base's attachment chunks. Import preserves trashed records as deleted.

Reusing a key with identical input returns the same transfer. A key with
different input returns 409. A completed export stays downloadable until
`expiresAt`, provided the requester still has source access. Deleting the
source base expires its exports with `source_deleted`, removes their stored
chunks and revokes running export workers in the same directory transaction.

## Upload and import a snapshot

1. Send `POST /api/grids/transfers` with `kind: "import"`, a UUID `key`,
   the new base's `name`, `fileName` and the file's exact `bytes`.
2. Upload binary chunks with
   `PUT /api/grids/transfers/:id/chunks/:part`. Parts start at zero and
   contain exactly 1,048,576 bytes, except the final part. Repeating an
   existing part with identical bytes is safe. Different bytes or an
   unexpected part number return 409.
3. After an interrupted upload, read the transfer and continue at `nextPart`.
   The response includes accepted `bytes` and the announced `expectedBytes`.
4. Send `POST /api/grids/transfers/:id/finish` after the complete file has
   been accepted. Repeating this request is safe.
5. Read its status. Open the returned `baseId` only when `status` is `ready`.

Imports rebuild executable schema from validated Grids metadata. They reject
foreign triggers, unreadable files, invalid records, broken references and
inconsistent sums, and rebuild search indexes. No new base appears in the
directory until all checks pass. The new base grants its requester Admin
access. Imported history remains history; it does not replay old change
events in the destination installation.

Before publication, Grids also recreates the imported search indexes on the
private RSQL copy with FTS storage protection enabled, then requires RSQL's
storage cleanup to succeed. Direct text and searchable list fields keep their
search results. Records, attachments, audit images and table identities are
preserved. A refused cleanup leaves the import private and offers retry; it
does not publish a partially installed base. Resuming publication checks the
storage cleanup again.

Each index and its three search triggers are recreated atomically in eight
statements. Separate single-statement transactions refill consecutive primary-key
ranges, including gaps. Each range stops after reaching the existing 1 MiB
query budget of searchable text (including the row that crosses it), or 1,000
records, the engine's page ceiling. Refills run inside SQLite without loading
records into the application. An interrupted install retries from the retained
input; it never publishes an incomplete index. The protected
index rebuild and storage cleanup have a combined 120-second deadline within
the existing 210-second installation deadline, which also covers namespace
creation, streaming import, configuration and verification. Resumed publication
gives cleanup a 120-second deadline too. All requests retain the import job's
cancellation signal. This step adds index-writing work to import. It does not erase retained
audit images or authorize retention destruction.

On RSQL 1.3.0, five measured imports with one varied-text search table at
94.31% of the default 1 GiB quota had p95/max rebuild-and-completion times of
96.04 seconds and full installation times of 106.97 seconds. The longest
transaction's p50/p95/max was 1.71/1.74/1.74 seconds. The 30-second limit is
17.25 times the measured maximum, with 28.26 seconds unused. Reproduce this
case with `apps/cloud/services/grids/scripts/measure-import-search.ts --single-table`.
The rebuild is sized for the default 1 GiB quota; larger bases with dense
search indexes can reach the timeout. The single-call timings above measure
write transactions; boundary queries and namespace cleanup are outside that metric.

Unreadable metadata and malformed schema JSON report `import`; they never
create a destination base. A readable schema that fails Grids schema validation
keeps the `schema` code.

## Read progress and recover

`GET /api/grids/transfers` returns the requester's latest 100 visible
transfers. Individual responses expose `status`, `stage`, `attempt`, `bytes`,
`maxBytes`, `expectedBytes`, `nextPart`, `checks`, `error`, `baseId`,
`createdAt` and `expiresAt`. `error` and check `code` values are stable
machine codes; clients supply localized display text.

New import results include these check details:

- `readable.tables` counts the schema's user tables, including empty tables.
  `readable.records` counts active records across those tables. These counts
  exclude internal tables, audit entries and trash snapshots.
- `search` reports `state: "running"`, `done` and `total` while protected search
  indexes are rebuilt. These counters count records in tables with a search
  index. A successful result has `state: "done"` and `done === total`, including
  zero when no table has a search index.
- A failed `sum-mismatch` check identifies `record` as `table/id`, `field` as
  the stored sum field and `list` as its source list. The check compares the
  stored sum with a fresh sum of the list values. It includes identifiers,
  never the record's contents. No base is published on a mismatch.

For example, `{ "code": "readable", "state": "done", "tables": 12,
"records": 3400 }` lets a client say that 12 tables and 3,400 records were
checked. A base with no user tables reports both counts as zero. Older results
can have `records` without `tables`; omit the unknown count in that case.

Intermediate search progress is published at most once per second and at most
100 times per attempt, at integer percentage boundaries. The initial and final
states are always recorded. Row counts come from the copy loop and existing
search ranges; progress adds no database calls per record. Counters may be
absent on retained results produced before this extension. Clients should show
the check without a count in that case, rather than infer a zero.

`error` is `null` or a value from `TransferErrorCodeSchema`, exported from
`v2/transfer-contracts.ts`:

| Codes | Meaning |
| --- | --- |
| `import`, `schema`, `foreign_triggers` | The file or its schema failed validation. |
| `sum_mismatch` | A stored list sum differs from its list; see the failed check's identifiers. |
| `upload_incomplete` | Uploaded chunks do not match the announced file. |
| `too_large`, `import_too_large` | The source or rebuilt file exceeds its storage budget. |
| `export`, `not_found`, `access_revoked` | The snapshot could not be exported, or its source is no longer available to the requester. |
| `unavailable`, `rsql_unavailable`, `rsql_timeout` | A storage operation can be retried automatically. |
| `fts_residue`, `fts_protection_unavailable` | Protected search installation or storage cleanup was refused. |
| `rebuild_timeout`, `rebuild_killed`, `import_cleanup_pending` | Rebuilding or preparing the private import could not finish. |
| `queue_unavailable`, `claim_lost`, `stalled`, `worker_stopped` | Dispatch or worker recovery could not finish. |
| `artifact_missing`, `artifact_expired`, `source_deleted` | The transfer's retained bytes are missing or expired, or its source base was deleted. |
| `transfer_failed` | An unexpected internal failure; diagnostics remain in server logs. |

This extension adds check counters and `sum-mismatch`. A list-sum failure now
uses `sum_mismatch` instead of `import`; incomplete uploaded chunks use
`upload_incomplete` instead of `import`. Other recognized codes keep their
spelling. Unknown historical errors are returned as `transfer_failed`;
exception messages are never returned in `error`.

Check codes identify the check; `state: "failed"` marks a refused check. The
transfer's top-level `error` supplies its stable failure reason. Job failures
such as storage outages or a stopped rebuild need not mean that the file
failed validation: completed checks stay completed, and an interrupted rebuild
removes unfinished checks rather than declare the file invalid.

| Check code | Meaning |
| --- | --- |
| `is-base` | The file is being checked as a Grids base. |
| `readable` | The user tables and active records were read; counts describe the checked file. |
| `sums` | Stored list sums were compared with a fresh recount. |
| `search` | Protected search indexes are being rebuilt, with `done` and `total`. |
| `sum-mismatch` | A failed list-sum check; `error` is `sum_mismatch` and identifiers name the location. |
| `foreign-triggers` | A failed executable-schema check; `error` is `foreign_triggers`. |

Clients translate these codes and the error enum themselves. They must not
parse diagnostic text or infer a new error code from a failed check's name.

| Status | Next action |
| --- | --- |
| `uploading` | Continue at `nextPart`, then finish. |
| `queued` or `running` | Read progress; cancellation is available. |
| `ready` | Download the export or open the imported `baseId`. |
| `failed` | Read `error`, fix its cause and retry. |
| `cancelled` | Retry while its files remain available. |
| `expired` | Start a new transfer with a new key. |

Send `POST /api/grids/transfers/:id/cancel` to cancel unfinished work.
Cancellation fences publication immediately; processing stops at its next
checkpoint. SQLite validation and rebuilding run in a separate Bun subprocess.
HTTP requests and lease renewal remain responsive during this work. On abort
or the rebuild deadline, the parent sends `SIGKILL` and waits for process exit
before releasing the job or removing files. This also stops a long individual
SQLite statement. Cancellation does not
undo an already published base.

Send `POST /api/grids/transfers/:id/retry` after a failure or cancellation.
Retry increments `attempt`. A partial upload resumes at its existing part;
an interrupted export restarts its snapshot; an import that finished its
checks resumes publication from its verified private candidate. Repeated job
delivery cannot publish a second base. `queue_unavailable` means the durable
intent exists but the job could not be submitted. Background recovery keeps
it queued for up to four minutes of submission failures; an explicit
submission failure or an expired recovery deadline leaves `failed` with
retry available. A broken publication candidate returns to validation so a
retry rebuilds the retained upload.

`rebuild_timeout` means the rebuild exceeded its two-minute deadline;
`rebuild_killed` means its subprocess crashed, was killed (for example by the
memory limit), or returned an unusable result. These failures do not mark the
file validation as failed. Check the operator warning log for the exit code,
signal and final 4 KiB of stderr, resolve the resource or runtime problem and
retry the retained upload.

A fresh rebuild first removes older private installation attempts in a
bounded page. `import_cleanup_pending` means that page was removed; retry
continues cleanup before building another candidate.

`import_too_large` means rebuilding the file, including its derived search
data, exceeds the transfer's captured base budget. The import publishes no
base and retains its input. Use a smaller file, or start a new transfer after
an operator raises the base budget; retry keeps the original budget.

Files expire seven days after creation. Expiry removes uploaded and exported
bytes, while the result remains visible as `expired`. An imported base is
independent of this file retention and keeps its `baseId`. Successful import
publication removes its uploaded chunks immediately.

Each requesting principal has two open transfer slots and retained artifact
reservations totalling at most twice `grids.base_bytes`. Imports reserve
their announced input size; running exports reserve the source namespace quota.
Ready exports reduce their reservation to their actual stored bytes in the
same update that marks them ready. Each reservation has a minimum of 1 MiB
to bound small artifacts too. Failed and cancelled files keep their reservation
until expiry; successful imports release it immediately. A new import start can
expire the oldest failed or cancelled transfers of the same principal early
when their space is needed, only when that frees enough space; otherwise
nothing expires. Retrying an export reserves its full source quota again and
returns 429 if the owner budget cannot cover it. Starting an export does not
expire retained files early. Replaying a creation request key needs no RSQL
request. A source quota larger than the entire two-base budget returns 413.
A new import returns 429 with `TRANSFER_BUSY` when both open slots are occupied
or when its reservation still would not fit after reclaiming all of the
principal's failed or cancelled transfers. For export starts and retries,
exceeding the remaining storage or open-slot budget returns the same 429.
Finish existing work, retry a failed or cancelled transfer, or wait for file expiry.

## Operate transfer jobs

Deploy the transfer schema with Grids. NATS JetStream runs the transfer job;
Postgres stores its durable intent, progress and bounded file chunks. Domain
state commits before submission. Upgrading from the import-core schema adds
the dispatch and reservation columns, initializes retained-file reservations
and preserves existing uploaded chunks. Older intents retain their known user
identity; a missing historical actor UID is never inferred from their owner.
Completed imports from that earlier schema still reserve their retained input
until expiry; imports without input chunks remain unreserved.
A maintenance-aware recovery pass examines
at most 100 stale claims and 100 expired files each minute, then dispatches
one job. A durable dispatch slot selects the least recently served owner,
then that owner's oldest job. One owner cannot queue all its jobs ahead of
other owners.

A lease lasts 240 seconds, derived from the longest stage's 210-second
installation deadline plus a 30-second RSQL-operation margin.
An independent heartbeat renews Postgres and NATS every 80 seconds. SQLite
validation/rebuilding has a 120-second subprocess deadline; installation has a
210-second deadline. Three stale takeovers leave a visible `failed` result
with `stalled`. Jobs also have three automatic NATS delivery attempts before
explicit retry is needed. Their last specific error is retained; `worker_stopped`
means delivery attempts ended without a more specific cause. An orderly
maintenance drain releases the claim without consuming a stale takeover.

The worker uses local concurrency one and global `maxInFlight: 1`. Upload and
download buffers are at most 1 MiB per chunk. An import's input is bounded by
`grids.base_bytes` at creation (default 1 GiB); an export uses its source
namespace's actual quota. Oversized files return 413. The engine rebuilds
SQLite from private temporary files, copying and checking rows individually.
The main process writes input one chunk at a time and streams the rebuilt
file into RSQL. Cancellation kills and reaps the rebuild subprocess before
deleting its input, output and SQLite sidecars; retry starts again from the
Postgres chunks.

Provide a writable disk-backed temporary directory with space for the input,
rebuilt output and SQLite sorting files. A memory-backed temporary
directory counts these files against container memory. At startup and each
minute, Grids checks up to 1,000 directory entries and removes up to 100
abandoned files within a two-second work budget. If the scan reaches a
limit, the next pass continues from the same directory position. After
reaching the end or restarting, Grids starts a new scan. It removes only
regular mode-0600 files named `grids-transfer-*`, owned by the application user,
whose modification time predates the current process start and is at least ten
minutes old. This works even when a restarted container reuses PID 1; the age
threshold exceeds the rebuild deadline and protects fresh files on a shared
volume. Symlinks and other files remain untouched. A quick restart leaves
fresh leftovers for a later recovery tick, without requiring container recreation.
Sweep failures are logged and do not block startup or job recovery. A cleanup
failure is logged without replacing the transfer result; its files become eligible
for the sweep after the next process start. Prefer container-local scratch storage.
The subprocess shares the
container's memory limit with the application. Memory still
depends on the largest row, schema and SQLite work, so measure representative
data before increasing the base budget. Reproduce the measured memory peak with
`bun apps/cloud/services/grids/scripts/transfer-memory.ts` (default 1 GiB fixture;
`--bytes N` selects a smaller diagnostic budget). The benchmark reports
the sum of parent and rebuild-subprocess RSS, sampled every 10 ms on Linux,
plus elapsed time and main-thread sampler ticks. Postgres also needs space
for each owner's two-base artifact budget.

The rebuilt database, including search indexes and derived tables, has the
same byte budget as the input. If rebuilding exceeds it, validation fails
with `import_too_large` before installation. The private output has no
rollback journal; a failed output is discarded and a retry rebuilds it.

Private import targets remain protected from orphan collection during upload,
queued or running jobs, and failed or cancelled retries, until two minutes
after expiry. Publication locks the transfer and checks expiry in SQL, then
rechecks against the database clock at its final update. Publication must reach
that update within 30 seconds; each statement and idle transaction interval
also has a 30-second limit. The grace covers the final update, idle interval
and commit, so collection cannot remove a candidate about to become visible.
After the grace, unused private targets can be collected.

Import requires a writable private input copy. It normalizes only SQLite's two
journal-version header bytes before opening that copy readonly, so WAL-marked
standalone snapshots create no WAL or shared-memory sidecar files. All other
input bytes remain unchanged. Declared column length limits
and the 1 MiB SQL response budget are checked in SQL before copying a row into
the worker. A full scratch filesystem, including ENOSPC or EDQUOT while writing the input,
is an operational failure (`unavailable`) that remains queued for automatic retry; exhausting
the output page quota reports `import_too_large`. SQLite may roll back page
allocations and clear its last operating-system error when a write runs out
of disk space. On `SQLITE_FULL`, `statfs` therefore checks space available to
the application user in both the output directory and the system temporary
directory. Both must have at least the configured byte budget available to
classify the failure as `import_too_large`. Less or unknown headroom returns
the retryable `unavailable` error. This deliberately keeps an ambiguous
storage failure retryable; it does not reserve disk space against other work.

A Linux/Bun 1.4.4 measurement used a 1,073,655,808-byte SQLite input under the
default 1 GiB budget, with 60 KiB text rows and no search index. The rebuilt
file was 1,073,668,096 bytes. Sampled combined parent and child RSS peaked at
208,306,176 bytes (198.7 MiB), with a 130,396,160-byte parent baseline;
rebuilding took 5.32 seconds and the main-thread sampler ran 503 times.
Summed RSS can count shared pages more than once; it is not a container-memory
measurement. This is a measured fixture,
not an upper bound: row shape, formulas, history and search indexes change
memory use and output size. RSS excludes filesystem cache accounting and
the disk space occupied by scratch files. Provision headroom and measure
representative data before increasing the default budget.

The same row shape under a 32 MiB budget used a 33,468,416-byte input and
peaked at 206,548,992 bytes combined RSS (197.0 MiB), taking 0.39 seconds.
Both sizes therefore had a similar combined memory peak for this fixture.

RSQL requests use the Grids budgets: 30 seconds per statement, 1 MiB per query
response and 120 seconds per export/import request. The server may apply
lower import and stall limits; see
[Application databases](/en/docs/platform/application-databases) and
[Deployment requirements](/en/docs/operations/deployment-requirements).
