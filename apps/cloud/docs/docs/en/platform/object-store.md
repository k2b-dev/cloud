---
title: Object store
navTitle: Object store
section: Platform services
order: 536
description: Store application documents and public images in the installation's S3 buckets.
tags: [storage, s3, files, services]
updated: 2026-12-29
---

# Object store

Use `storage` from `@k2b/cloud` after `app.start()`. The operator
configures the installation's default S3 bucket and can connect
[further buckets](#use-further-buckets). The API
selects your package's area from the started app declaration; no method accepts
another package or area ID. Declare `package: "shop"` alongside `id` in
`defineApp()` for related apps to share the whole area. Without `package`, the
package name is the app ID. Use lowercase names beginning with a letter, followed
by letters, digits, or hyphens, at most 80 characters.

A package name must differ from every other app ID, including built-in apps
that are not running. Startup rejects conflicting reservations and changes to
an app's existing package assignment. Choose a group name distinct from all
your app IDs. Reservations survive app shutdown; changing a package is an
operator-managed data migration. `storage` is reserved as an app ID and package name.

```ts
import { storage } from "@k2b/cloud/services";

// In an authorized application service, after app.start().
const document = storage.file("orders/42/invoice.pdf");
await document.write(pdfBytes, { type: "application/pdf" });
const metadata = await document.stat();
const copyBytes = await document.copy("orders/42/invoice-copy.pdf");

const image = storage.public.file("products/42/photo-v1.webp");
await image.write(imageBytes, { type: "image/webp" });
const permanentImageUrl = await image.url;
```

The store is optional for an installation. `await storage.configured()` tells
whether the operator saved an endpoint and a bucket name for the default bucket.
Use it to choose between the store and another place for new data. It reads the
settings and sends no request to the store, so `true` does not mean that the
store answers. Record your choice with the data: the settings can change later.

## Own your private and public data

`storage.file(key)` selects `private/<package>/<key>`;
`storage.public.file(key)` selects `public/<package>/<key>` in the same bucket.
`storage.list()` and `storage.public.list()` return separate listings.
`file.copy(destinationKey)` stays in the source's part and replaces an existing
destination. The S3 service copies the bytes itself; they never pass through
your server. The source must fit the call's size budget (see below).

Private documents can stay entirely behind your application: check the
caller's resource permission, then deliver `file.stream()` from the server.
No signed URL is needed. Check permissions before every read, write, copy,
delete, and listing; the store enforces the package boundary, not your
users' access to documents.

For public images, `await storage.public.file(key).url` returns a permanent
installation URL: `https://cloud.example.org/public/storage/<package>/<key>`.
Cloud's gateway streams that public object without sign-in. There is no public
listing and no public URL for private files. HTML and SVG are downloaded with
sandbox and content-type protection headers. Anyone with a public URL can read
the object. Use versioned image keys and account for cached copies when removing
public data. The gateway uses `Cache-Control: public, max-age=300`.

Keep object keys in your application's own durable records. When you delete
the owning records, queue the delete of their objects, including copies and
public variants, as [Survive a restore](#survive-a-restore) describes.
Database transactions and S3 operations are separate: commit that queued delete
with the domain change, so it survives a process failure.

## Survive a restore

Operators back up Postgres and buckets separately and may restore an older
database against a newer bucket. Keep your records restorable with two rules:

- Write the object before you commit the record that names it, under a new key
  for every version.
- Delete an object your records no longer name only after the operator's
  delay: `await coreSettings.get<number>("storage.deleted_object_retention_days")`
  days. Commit the delayed delete with the domain change, for example as an
  outbox row due at that time.

Then every object a restored record names still exists. Give operators an
object probe that compares your records with the bucket:

```ts
import { sql, storage } from "@k2b/cloud";

async function* expected() {
  // S3 lists keys in UTF-8 byte order; the C collation sorts the same way.
  let after = "";
  for (;;) {
    const rows = await sql<{ key: string; size: number }[]>`
      SELECT object_key AS key, size::float8 AS size FROM shop.attachments
      WHERE object_key COLLATE "C" > ${after} ORDER BY object_key COLLATE "C" LIMIT 1000`;
    yield* rows;
    if (rows.length < 1000) return;
    after = rows.at(-1)!.key;
  }
}
const report = await storage.verify(expected(), { prefix: "attachments/" });
// { checked, problems, findings: [{ key, problem: "missing" | "size", ... }], unexpected }
```

The query reads the records page by page after the last key. Bun returns a
`bigint` column as a string, which `verify` refuses as a size, so the example
casts it with `size::float8`; that is exact for every size below 8 PiB.

`verify(expected, { prefix, maxFindings, signal })` reads the bucket listing
page by page and compares it with `expected`, which must be unique keys in
UTF-8 byte order below `prefix`. Memory stays at one listing page and the kept
findings: `findings` holds the first `maxFindings` (default 1,000, at most
10,000), `problems` counts all. `unexpected` counts objects that no record
names; after a restore these are usually harmless leftovers. The comparison
uses sizes; S3 listings carry no content hash. `storage.public.verify()` and
`storage.bucket(id).verify()` work the same way.

## Use further buckets

Besides the default bucket, an administrator can connect further buckets in
**Administration > Storage**, for example an archive on cheaper storage, large
media, or a customer's own bucket. Every app may use every bucket. In each
bucket your app sees only its own `private/<package>/` and `public/<package>/`
area, exactly as in the default bucket.

Each bucket has a stable ID. The administrator can rename a bucket and change
its endpoint, bucket name or keys at any time; the ID stays the same. Store
only the ID, never the name. The default bucket's ID is `"default"`
(`DEFAULT_STORAGE_BUCKET_ID`); every further bucket has a UUID.

Let the administrator choose the bucket with a `storage_bucket` setting instead
of asking for an ID:

```ts
import { defineApp, storage } from "@k2b/cloud";

export const app = defineApp({
  id: "shop",
  // ...
  settings: {
    "shop.archive_bucket": {
      kind: "storage_bucket",
      label: "Archive bucket",
      description: "Where invoices are kept for ten years.",
    },
  },
});

// In an authorized application service, after app.start().
const archive = storage.bucket(await app.settings.get("shop.archive_bucket"));
await archive.file("2026/invoice-42.pdf").write(pdfBytes, { type: "application/pdf" });
const { contents } = await archive.list({ prefix: "2026/" });
```

`storage.bucket(id)` returns the same `file`, `list` and `public` methods as
`storage`. It is synchronous and does no I/O. `storage.bucket("default")` is the
default bucket: the same objects and URLs as `storage.file()`. The parameter is
the branded `StorageBucketId` type. A `storage_bucket` setting already has that
type; for an ID you stored elsewhere, use `parseStorageBucketId(value)`, which
returns `null` for anything that is not a bucket ID. All three are exported
from `@k2b/cloud`.

`await storage.buckets()` lists every bucket as
`{ id, name, isDefault, connected }`, the default first. It never returns an
endpoint, a bucket name in the S3 service, or keys. Removed buckets stay in the
list with `connected: false`, so a stored ID keeps a name.

The first operation resolves the bucket. Failures throw
`ObjectStoreConfigurationError` with a `code`:

| Code | Meaning |
| --- | --- |
| `storage_bucket_unknown` | No bucket has this ID |
| `storage_bucket_disconnected` | An administrator removed the bucket; its objects still exist, and restoring it makes them reachable again |
| `storage_not_configured` | The connection is incomplete, or this process cannot read the bucket table (see the operator grants) |
| `storage_unreadable` | Stored keys cannot be decrypted with this process's `APP_SECRET` |

A malformed ID passed to `storage.bucket()` throws a `TypeError` with
`code: "storage_bucket_invalid"` at once.

Public files in a further bucket get the URL
`https://cloud.example.org/public/storage/~<bucket-id>/<package>/<key>`.
Default-bucket URLs keep their form. Because the URL holds the ID, it keeps
working after the administrator renames the bucket; after a change of endpoint
or bucket it serves the new target's object.

`file.copy()` stays within one bucket and area. To copy between buckets, write
the bytes yourself: `await target.file(key).write(await source.file(key).bytes())`.
One object size limit applies to all buckets. To copy a large object between
buckets, pass the stream: `target.file(key).write(source.file(key).stream({ maxBytes }), { maxBytes })`.

### Show the choice in your administration

Render a `storage_bucket` setting with `StorageBucketSelect` from
`@k2b/cloud/browser/storage-bucket-select`. Pass the setting's value and
`entry.storageBuckets`, which every setting entry of this kind carries. The
select saves the ID and shows the bucket's current name. A stored ID of a
removed or unknown bucket stays selected with a hint, instead of quietly
switching to another bucket:

```tsx
import { StorageBucketSelect } from "@k2b/cloud/browser/storage-bucket-select";

<StorageBucketSelect
  aria-label={entry.label}
  value={draft.archiveBucket}
  buckets={entry.storageBuckets ?? []}
  onValueChange={(id) => setDraft({ ...draft, archiveBucket: id })}
/>;
```

Outside a settings form, pass the result of `storage.buckets()` from your
server-rendered page instead.

## Use literal relative keys

The API rejects invalid keys; it never cleans or normalizes them:

- No leading `/`, backslashes, empty segments (`//`), or trailing `/` on a file key.
- No `.` or `..` path segments, including inside a longer path.
- No percent signs, including single or nested percent-encoded traversal.
- Text must already be Unicode NFC, with no unpaired surrogates, control
  characters, or Unicode format characters such as bidirectional overrides
  and zero-width joiners (including joined emoji sequences).
- The full S3 key, including `private/<package>/` or `public/<package>/`, must fit
  within 1,024 UTF-8 bytes.

Use stable generated names, such as `orders/42/invoice.pdf`; store the person's
original filename as metadata in your database. Ordinary Unicode letters,
spaces, and punctuation remain literal key characters.

`list({ prefix, startAfter, maxKeys, continuationToken })` forces
the selected area prefix and returns relative `contents[].key` values.
A list prefix may be empty, a partial name such as `ord`, or a path such as `orders/`. `maxKeys` is 1–1,000 (default 1,000);
pass `nextContinuationToken` to get another page. Tokens are opaque and limited
to 8,192 characters per request. Unknown transport options never override the
area, bucket, credentials, or endpoint. Listings omit objects written outside
this API with keys that fail its validation.

## Bound objects and temporary access

The operator’s **Storage > Maximum object size (bytes)** setting defaults to
**32 MiB** and applies to every bucket. It is the ceiling of every call: no
path writes, copies or reads more. This covers documents up to 25 MB and images
of 1–5 MB; the setting allows up to 64 GiB. `text()` and `bytes()` hold the
whole object in memory, so they read at most 256 MiB even when the setting is
higher, and reject a larger object with a `RangeError`. Use `stream()` for
larger objects.

`write()`, `stream()` and `copy()` accept `{ maxBytes }` to **lower** the budget
for one call, for example to your own input contract. A value above the
operator setting does not raise it; if your app needs larger objects, the
operator raises the setting. Each streamed write buffers at most two parts
of 8–64 MiB and one source chunk. Cloud can send both parts at once and
completes the upload in source order. Copies stay in the store.

```ts
// Stream an upload straight to S3, bounded and cancellable with the request.
await storage.file("uploads/42.bin").write(request.body, {
  type: "application/octet-stream",
  maxBytes: 100 * 1024 ** 2, // this app accepts at most 100 MiB
  signal: request.signal,
});
```

`write()` accepts strings, byte buffers, blobs, requests, responses and
`ReadableStream`s, with optional `{ type, signal, maxBytes }`. It checks known
sizes before sending anything; a stream that grows past the budget is cancelled.
Cloud sends a single PUT if the stream ends before the first part fills.
Once a part fills, Cloud starts an S3 multipart upload. The object becomes
visible only after completion.

A write or copy that does not finish throws `ObjectWriteError` (exported from
`@k2b/cloud`) with a `code` and an `outcome`:

| `code` | When |
| --- | --- |
| `storage_write_too_large` | The data exceeds the budget, whether its size was known before sending or a stream grew past it later. |
| `storage_write_aborted` | The `signal` aborted after the write contacted S3. |
| `storage_write_failed` | S3 refused the write or did not answer, the source stream failed after its first part, or the copy source changed after it was measured. |

| `outcome` | Meaning |
| --- | --- |
| `not_written` | This attempt has ended. It never creates or changes the object, also not later. |
| `unknown` | The object may have been written, also after the error. Check it, or treat the key as used. |

`cause` holds the abort reason or the failure. Invalid input, a signal that was
already aborted before the call, and an abort or a source error while the first
part is still being read throw unchanged, because nothing was sent yet.
A failed part stops the source read and any other part in flight.
A failed read cancels the pending request. Cloud tries to abort the upload
in S3 and waits up to five seconds for the source to cancel. The outcome
is `not_written` unless S3 fails to answer within about 30 seconds.
If S3 completed the upload before the abort, the write succeeds instead.
A single PUT that fails without an answer from S3 has outcome `unknown`.
For safe cleanup, write each version under a new key and delete a key only
after a confirmed end.

`copy()` measures the source once and names that version in every copy request,
so a source replaced in between fails the copy with `not_written` instead of
copying other bytes. The object store retries nothing by itself: a failed call
is the caller's to repeat, with a new key where the outcome is `unknown`.

An upload whose start S3 did not answer, or whose abort ended `unknown`, can
leave parts that never become an object. They take space until the operator's
cleanup of incomplete uploads removes them (see
[Object store operations](/en/docs/operations/object-store)).

### Upload in parts across requests

When the bytes arrive over several requests, for example a browser that sends
a large file part by part and resumes after a lost connection, use
`file.upload`. The object appears only when the upload completes; until then
the key stays free and readers see the previous object, if any.

```ts
const file = storage.file(`objects/${crypto.randomUUID()}`);
const uploadId = await file.upload.start({ type: "application/pdf" });
// Store the upload id and each ETag with your own record of the transfer.
const etag = await file.upload.part(uploadId, 1, firstEightMiB, { signal });
const size = await file.upload.complete(uploadId, [{ partNumber: 1, etag }], { maxBytes });
```

Parts are numbered 1–10,000 and hold at most 64 MiB; every part except the last
must hold at least 5 MiB, which S3 checks on `complete`. Sending a part number
again replaces its bytes. `complete` takes the parts in ascending order,
checks the result against `maxBytes`, which may only lower the installation
budget, and deletes an object that exceeds it with `storage_write_too_large`.
If your record knows the total of the parts, pass it as `size`: a total above
the budget is then refused before the parts become an object. Nothing has to be
deleted, the upload stays open, and a second request that completes the same
upload at the same moment cannot lose its object. `abort` returns `aborted` or `absent` once
the upload takes no more parts and no `complete`, or `unknown` when S3 did not answer. An object from an earlier
`complete` stays: `absent` is also the answer after a completion whose reply was lost. Queue the key for deletion
before `start`, as [Survive a restore](#survive-a-restore) describes, and take it off the queue when your record
names the object.
Failed calls throw `ObjectWriteError` as above. An upload that your app never
ends stays invisible; the operator's cleanup of incomplete uploads removes its
parts (see [Object store operations](/en/docs/operations/object-store)).

`stream({ signal, maxBytes })` cancels its S3 read when the signal aborts or the
reader cancels. If the operator lowers the limit below existing object sizes,
check `stat()` before serving a stream to avoid a truncated response. Use
`stat()` or `await file.size` to inspect metadata without downloading data.
`stat({ signal })` and `delete({ signal })` end their request to S3 when the
signal aborts, so a store that never answers does not keep the connection. S3
may still carry out a delete that was sent before. Other failures have the same
`code` as without a signal.
For a preview or a resumable download, request an exact interval. The start
is zero-based and the end is exclusive. For example, this reads 512 bytes
in a single S3 request after the app has checked access.

```ts
const preview = file.stream({ range: { start: 1024, endExclusive: 1536 }, signal, maxBytes: 512 });
```

An interval must be nonempty and fit both byte budgets. A missing byte, a
different interval or a full response in place of HTTP 206 fails the read.
The whole read may take one minute and one more second for each 64 KiB, also
when the reader is the slow side. For a reader who may take longer, use
[`download`](#pass-a-file-on-to-a-person).
Use `file.stream()` for an empty object. Only send range headers to the caller
after validating the requested interval against the size of the authorized object.

### Pass a file on to a person

`stream()` keeps one request to S3 open until the reader has everything. A
person may have a slow line or pause a download for minutes. Use `download()`
for them. It returns the same bytes as `stream({ range })`:

```ts
const body = file.download({ range: { start: 0, endExclusive: size }, signal: c.req.raw.signal });
```

It asks S3 for pieces of 1 MiB, at most two ahead of the reader, and passes a
piece on when it is complete. While the reader pauses, no request to S3 is open. One
download holds less than 4 MiB in memory.

A download has no limit for its whole time, nor for a piece. It ends early only when:

- `signal` aborts or the reader cancels the stream. Open requests to S3 end with it.
- S3 sends no byte for 30 seconds while a piece is missing. `silentMs` changes
  this time. A slow line that keeps sending is no failure, and time in which the
  reader pauses and nothing is missing does not count.
- S3 gives an answer that asking again cannot change: the object is gone, access is
  denied, or the bytes are not the ones asked for.
- The object was replaced meanwhile. All pieces come from the same object, which
  S3 checks with `If-Match`.

When S3 is busy (HTTP 5xx, 408, or 429) or a connection breaks, the download asks
again for the missing bytes, after 250 ms at first and later every 4 seconds,
until those 30 seconds are over. Only a failure of the very first request is
reported at once, because you can still answer with an error then. Read the first
bytes before you send the headers.

After that, a failure breaks the stream. The person's connection then breaks as
well, so a part of a file never looks complete.

If the reader has waited 10 seconds for the next piece, a third of `silentMs`, they
get the bytes of it that are there. If none are there, the download asks for no other
piece until this one is complete. It stops the requests for the pieces ahead, and
keeps what has arrived of them. So S3 causes at most about 40 seconds without traffic. Then the reader gets
bytes, or the download ends.

The interval has to be nonempty and fit the operator's limit. Your HTTP
connection has a limit of its own for a reader who takes nothing, see
[Let a download take its time](/en/docs/server/http#let-a-download-take-its-time).

The wrapper exposes no raw S3 client, credentials, ACL controls, or transport
overrides.

Only generate `await file.presign({ method, expiresIn })` **after the resource
permission check**. A signed URL is a bearer credential until it expires;
keep it out of logs and stored HTML. The configured S3 endpoint must be
reachable by the URL recipient. Only private files support `presign()`. The default is GET for 300 seconds; the
maximum is 900 seconds. HEAD and DELETE are also supported. Uploads go through
`write()`, which stops at the byte budget, or `upload`, whose `complete` deletes an object above it; PUT and POST
signatures are rejected. A GET signature can name the download:
`presign({ fileName: "Report.pdf", type: "application/pdf" })` makes the store
answer with `Content-Disposition: attachment` and that name (an ASCII
fallback plus the exact UTF-8 name as RFC 8187 encodes it) and with that
content type, whatever the object was stored with. `type` needs `fileName`:
the store never serves a chosen type inline. Public images use `await file.url` instead of expiring signatures.

See [Object store operations](/en/docs/operations/object-store) for configuration
and public delivery.
