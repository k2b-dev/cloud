---
title: Grids v2 transfers
navTitle: Grids transfers
section: Reference
order: 545
description: Export SQLite snapshots and resume checked imports through durable Grids v2 jobs.
tags: [grids, sqlite, import, export]
updated: 2026-12-03
---

# Grids v2 transfers

Use `/api/grids/v2/transfers` to export a Grids v2 base or import a SQLite
snapshot as a new base. These routes require authentication and the
`grids.v2_preview` switch. With the switch off, every route returns 404.

An export requires current Read access to its source. Only its requesting
principal can read its status or download it. Source access is checked again
while processing and before each download chunk. An import requires a
credential with write scope and a principal allowed to create a base.
Resource-bound keys can export their own base but cannot import a new one.
For delegated accounts, `accessSubject` owns the transfer and receives its
base grant. Audit preserves the requesting `actor` identity separately.

## Export a base

Send `POST /api/grids/v2/transfers` with a fresh UUID `key`:

```json
{ "kind": "export", "key": "cf446685-c9c3-4782-a55b-e4f7bd4c8ad3", "baseId": "5f3042dd-82bd-45db-aac0-f434d09e431a" }
```

Keep the returned `id`. Read `GET /api/grids/v2/transfers/:id` until its
`status` is `ready`, then download the SQLite file from
`GET /api/grids/v2/transfers/:id/download`. This is a consistent database
snapshot, including its schema, records and history. It contains file
references; attachment bytes are separate.

Reusing a key with identical input returns the same transfer. A key with
different input returns 409. A completed export stays downloadable until
`expiresAt`, provided the requester still has source access. Deleting the
source base expires its exports with `source_deleted`, removes their stored
chunks and revokes running export workers in the same directory transaction.

## Upload and import a snapshot

1. Send `POST /api/grids/v2/transfers` with `kind: "import"`, a UUID `key`,
   the new base's `name`, `fileName` and the file's exact `bytes`.
2. Upload binary chunks with
   `PUT /api/grids/v2/transfers/:id/chunks/:part`. Parts start at zero and
   contain exactly 1,048,576 bytes, except the final part. Repeating an
   existing part with identical bytes is safe. Different bytes or an
   unexpected part number return 409.
3. After an interrupted upload, read the transfer and continue at `nextPart`.
   The response includes accepted `bytes` and the announced `expectedBytes`.
4. Send `POST /api/grids/v2/transfers/:id/finish` after the complete file has
   been accepted. Repeating this request is safe.
5. Read its status. Open the returned `baseId` only when `status` is `ready`.

Imports rebuild executable schema from validated Grids metadata. They reject
foreign triggers, unreadable files, invalid records, broken references and
inconsistent sums, and rebuild search indexes. No new base appears in the
directory until all checks pass. The new base grants its requester Admin
access. Imported history remains history; it does not replay old change
events in the destination installation.

Unreadable metadata and malformed schema JSON report `import`; they never
create a destination base. A readable schema that fails Grids schema validation
keeps the `schema` code.

## Read progress and recover

`GET /api/grids/v2/transfers` returns the requester's latest 100 visible
transfers. Individual responses expose `status`, `stage`, `attempt`, `bytes`,
`maxBytes`, `expectedBytes`, `nextPart`, `checks`, `error`, `baseId`,
`createdAt` and `expiresAt`. `error` and check `code` values are stable
machine codes; clients supply localized display text.

| Status | Next action |
| --- | --- |
| `uploading` | Continue at `nextPart`, then finish. |
| `queued` or `running` | Read progress; cancellation is available. |
| `ready` | Download the export or open the imported `baseId`. |
| `failed` | Read `error`, fix its cause and retry. |
| `cancelled` | Retry while its files remain available. |
| `expired` | Start a new transfer with a new key. |

Send `POST /api/grids/v2/transfers/:id/cancel` to cancel unfinished work.
Cancellation fences publication immediately; processing stops at its next
checkpoint. SQLite validation and rebuilding run in a separate Bun worker
thread. HTTP requests and lease renewal remain responsive during this work;
the next checkpoint terminates a cancelled worker. Cancellation does not
undo an already published base.

Send `POST /api/grids/v2/transfers/:id/retry` after a failure or cancellation.
Retry increments `attempt`. A partial upload resumes at its existing part;
an interrupted export restarts its snapshot; an import that finished its
checks resumes publication from its verified private candidate. Repeated job
delivery cannot publish a second base. `queue_unavailable` means the durable
intent exists but the job could not be submitted. Background recovery keeps
it queued for up to four minutes of submission failures; an explicit
submission failure or an expired recovery deadline leaves `failed` with
retry available. A broken publication candidate returns to validation so a
retry rebuilds the retained upload.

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
reservations totalling at most twice `grids.v2_base_bytes`. Imports reserve
their announced input size; exports reserve the source namespace quota.
Each reservation has a minimum of 1 MiB to bound small artifacts too. Ready,
failed and cancelled files keep their reservation until expiry; successful
imports release it immediately. Exceeding either budget returns 429 with
`TRANSFER_BUSY`. Finish or retry existing work, or wait for file expiry.

## Operate transfer jobs

Deploy the transfer schema with Grids. NATS JetStream runs the transfer job;
Postgres stores its durable intent, progress and bounded file chunks. Domain
state commits before submission. A maintenance-aware recovery pass examines
at most 100 stale claims and 100 expired files each minute, then dispatches
one job. A durable dispatch slot selects the least recently served owner,
then that owner's oldest job. One owner cannot queue all its jobs ahead of
other owners.

A lease lasts 240 seconds, derived from the longest stage: the 120-second
import request plus three 30-second RSQL operations and a 30-second margin.
An independent heartbeat renews Postgres and NATS every 80 seconds. SQLite
validation/rebuilding has a 120-second worker deadline; installation has a
210-second deadline. Three stale takeovers leave a visible `failed` result
with `stalled`. Jobs also have three automatic NATS delivery attempts before
explicit retry is needed.

The worker uses local concurrency one and global `maxInFlight: 1`. Upload and
download buffers are at most 1 MiB per chunk. An import's input is bounded by
`grids.v2_base_bytes` at creation (default 1 GiB); an export uses its source
namespace's actual quota. Oversized files return 413. The engine rebuilds
SQLite from private temporary files, copying and checking rows individually.
The main process writes input one chunk at a time and streams the rebuilt
file into RSQL. Cancellation terminates the worker before deleting its input,
output and SQLite sidecars; retry starts again from the Postgres chunks.

Provide a writable disk-backed temporary directory with space for the input,
rebuilt output and SQLite sorting files. A memory-backed temporary
directory counts these files against container memory. An abrupt process kill
can leave disposable scratch files; clean them during container recreation.
Worker threads share the application's process memory limit. Memory still
depends on the largest row, schema and SQLite work, so measure representative
data before increasing the base budget. Reproduce the measured memory peak with
`bun packages/grids/scripts/transfer-memory.ts` (default 1 GiB fixture;
`--bytes N` selects a smaller diagnostic budget). The benchmark reports
process RSS for file-backed validation and rebuilding,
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
the worker. A full scratch filesystem is an operational failure (`unavailable`); exhausting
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
file was 1,073,668,096 bytes. Peak process RSS was 152,256,512 bytes
(145.2 MiB), including a 125,554,688-byte baseline; rebuilding took 5.51 seconds
and the 10 ms main-thread sampler ran 538 times. This is a measured fixture,
not an upper bound: row shape, formulas, history and search indexes change
memory use and output size. RSS excludes filesystem cache accounting and
the disk space occupied by scratch files. Provision headroom and measure
representative data before increasing the default budget.

The same row shape under a 32 MiB budget used a 33,468,416-byte input and
peaked at 156,291,072 bytes RSS (149.1 MiB), taking 0.27 seconds. Both sizes
therefore had a similar process memory peak for this fixture.

RSQL requests use the Grids budgets: 30 seconds per statement, 1 MiB per query
response and 120 seconds per export/import request. The server may apply
lower import and stall limits; see
[Application databases](/en/docs/platform/application-databases) and
[Deployment requirements](/en/docs/operations/deployment-requirements).
