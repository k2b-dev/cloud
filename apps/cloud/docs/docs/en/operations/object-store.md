---
title: Object store operations
navTitle: Object store
section: Operations
order: 1143
description: Configure the default S3 bucket, further buckets and public image delivery.
tags: [operations, storage, s3, configuration]
updated: 2026-12-23
---

# Object store operations

Applications can use the platform object store after an administrator saves a
Garage connection in **Administration > Storage**. Storage is an
optional runtime dependency: applications that do not use it need no S3
configuration. Existing Grids, Notebooks, and Spaces storage does not move.

## Files storage for local accounts

Files can keep the storage of local accounts and groups in the default bucket.
It uses the connection, keys, and limits on this page. FreeIPA storage and
machine storage always need Filegate.

| Filegate | Default bucket | A new local account or group gets |
| --- | --- | --- |
| Connected | Not connected | A Filegate directory. Local Linux identities must be enabled. |
| Connected | Connected | A Filegate directory, until you choose object storage |
| Not connected | Connected | Storage in the bucket. No Linux identity is needed. |
| Not connected | Not connected | Nothing. Files reports `not_configured`. |

An installation that has both keeps its behavior at an upgrade. To send new
storage to the bucket, open the Files administration, select **Settings**, and
set **New storage** to **Object storage**. Files then creates storage in the
bucket after Filegate confirms that no directory exists at that path. The
Filegate root of the Cloud storages must still answer.

Existing storage stays where it is. No setting moves or copies it. If you clear
the bucket settings, new storage goes to Filegate, and files in the bucket are
unavailable until you restore the settings.

Files creates storage automatically only when automatic creation is on for the
Cloud area. The setting is off by default.

A name keeps its storage. While Files has a record of a storage, also of an
archived or deleted one, another account or group with the same name gets no
storage in either store, even after you change the paths for homes and groups.
The step is refused with `binding_conflict`.

Permanent deletion by name needs the key of the storage that was shown
(`locationKey` in the inventory) when the storage is in object storage. Before
you choose object storage, add the key to scripts that delete storage, entries,
or versions through the API or the CLI: without it, the deletion is refused with
`location_key_required`. Storage on Filegate accepts the name alone.

### Before new storage goes to the bucket

Check these points before you choose object storage, or before you enable Files
without Filegate:

1. **Set the largest file.** **Maximum object size (bytes)** also limits files
   in the bucket. The default of 32 MiB is small for personal files; Filegate
   accepts 10 GiB by default. Files accepts at most 10 GiB in either store. A
   larger file is refused before the upload starts, and the message says why. If
   you lower the limit later, larger files that are already stored can still be
   downloaded one by one, but not in a ZIP or as a preview.
2. **Back up both parts together.** File names, folders, versions, and trash are
   in the Files tables in PostgreSQL; the contents are in the bucket. See
   [Back up and restore with the database](#back-up-and-restore-with-the-database).
3. **Keep Filegate connected** while it holds directories. With a Filegate
   connection, Files asks it before it creates storage in the bucket. If
   Filegate does not answer, or if it has an unassigned directory at that path,
   the creation stops and is tried again later. An administrator can assign the
   directory in the Files administration.
4. **Update every Files process.** An older version can still read storage in
   the bucket but cannot archive, restore, or delete it, and it hides groups
   without a Linux group number. It also creates new storage in Filegate only. A
   return to the older version does not move files back to Filegate.

### Limits of a mixed installation

- A person cannot copy files between storage in the bucket and storage on
  Filegate. Files says so; the person downloads the file and uploads it again.
- Creating, archiving, restoring, and deleting storage in the bucket runs one
  step at a time for the whole bucket. A second administrator action at the same
  moment is refused with `operation_busy` and can be repeated.
- Moving, archiving, or deleting a folder in the bucket takes at most 10 minutes.
  A longer step changes nothing and is refused with `limit_exceeded`; a pending
  archive or deletion can be retried.
- Each Files process streams at most four ZIP downloads from the bucket at the
  same time. A ZIP contains at most 10,000 entries and 100 GiB.

### Interrupted uploads and deleted files

A browser upload to the bucket runs in parts of 8 MiB and can continue for 24
hours after the last part. Maintenance then ends it and removes its parts. If the
bucket does not confirm the end of an upload, maintenance tries again until it
does. Deleted files leave the bucket after the number of days in
**Keep deleted objects (days)**.

### Limits of uploads and office documents

Files counts the requests of an upload for that upload, not for the address they
come from. So people behind one address do not slow each other down. An upload may
send 60 requests at once, and two more for each part of 8 MiB: 62 for a small file,
316 for 1 GiB, and 2,620 for 10 GiB. A file that uploads without a break needs
about half of that. An upload that keeps sending the same part gets the answer 429
until requests come back, 20 in a minute. Its finished parts stay. The count is in
Postgres, so all replicas share it and it does not depend on Valkey. Requests
without a valid upload link stay limited to 20 in 60 seconds for each address.

Each Files process also limits the memory for parts and documents that it holds:

| Memory for | At most | When it is full |
| --- | --- | --- |
| Uploads of signed-in people, service accounts, and agents | 384 MiB, 24 parts at once | The part gets the answer 503, and the browser sends it again |
| Uploads of visitors through a link | 256 MiB, 16 parts at once | The same |
| Saves from the office editor | 672 MiB, one document of 256 MiB and smaller ones beside it | The save waits up to 20 seconds, then gets the answer 503, and the editor tries again |

One upload holds at most three parts at once. When uploads run out of room,
whoever holds the most parts gives one up, and a part that hardly moves goes first.
Together these are up to 1,312 MiB for each Files process. Uploads through a
capability add up to 64 MiB. The numbers are fixed and have no setting. See
[Size Files for uploads and office documents](deployment-requirements.md#size-files-for-uploads-and-office-documents)
for the memory of the container.

When a document is closed while the memory for saves stays full, the editor gives up
after five tries, which take almost two minutes. The text typed last is then lost.

### Decide how many versions stay

When somebody replaces the content of a file in the bucket, Files keeps the
earlier content as a version. An administrator decides how many versions stay:
open the Files administration, select **Settings**, and change the four numbers
under **Versions**.

| Number | Keeps | Default | Allowed |
| --- | --- | --- | --- |
| **Last versions** | The newest versions, however close together they were saved | 10 | 1 to 100 |
| **Days** | The newest version of each day | 30 | 0 to 365 |
| **Weeks** | The newest version of each week | 0 | 0 to 260 |
| **Months** | The newest version of each month | 12 | 0 to 120 |

A version stays if one of the numbers keeps it. Files counts only days, weeks,
and months that have a version, from the newest back. A day begins at midnight
UTC, and a week begins on Monday. Pinned versions always stay and are not
counted. The last version always stays, so versions cannot be turned off.

The numbers apply to every file in the bucket. This includes archived storage
and files in the trash. You cannot set other numbers for one storage or one
person. For files on Filegate, the versioning policy of the Filegate root
decides instead.

Maintenance applies changed numbers to all files, also to files that nobody
edits. It starts within a minute, works in small steps, and continues after a
restart. If you save lower numbers, it removes the versions that no longer fit,
and you cannot get them back in Files. If you save higher numbers again, only
versions that still exist stay. Removed versions leave the bucket after the
number of days in **Keep deleted objects (days)**.

Files removes no version while it cannot read its settings, for example because
`APP_SECRET` is wrong. Maintenance catches up when the settings are readable
again.

If somebody else saves other numbers while you change them, your save is
refused, and the page shows what is saved together with your open changes. Check
the numbers, and save. If your numbers are already saved by then, the page says
that there is nothing left to save.

With the CLI, change `versions` in the
[Files configuration](/en/apps/filesv2/automation#configure-storage).
Each change is in the audit log with the old and the new numbers.

## Configure Garage

Cloud targets **Garage 2.3.0**. It uses Put/Get/Head/Delete, ListObjectsV2,
multipart uploads (including UploadPartCopy) and SigV4 presigned URLs; copies
run inside Garage with CopyObject and never pass through the application. See Garage's
[S3 compatibility status](https://garagehq.deuxfleurs.fr/documentation/reference-manual/s3-compatibility/).
Cloud exposes no ACL, bucket policy, object tagging, versioning or server-side
encryption options. Garage's compatibility table lists SSE-C, but Cloud does
not use it.

Create **one private bucket** and a key with read/write access to it. Keep
Garage website mode disabled and do not expose the bucket anonymously.
Save these settings in the Storage area:

| Setting | Set to |
| --- | --- |
| Garage S3 endpoint | Operator-controlled HTTP(S) origin without a path, query or URL credentials |
| Signing region | Garage's configured S3 region; default `garage` |
| Bucket | Existing private bucket name |
| Access key ID / Secret access key | Installation-wide Garage key with read/write access to the bucket |
| Maximum object size (bytes) | Default 33,554,432 (32 MiB), maximum 64 GiB |

Gateways now need the installation's `DATABASE_URL`, `APP_SECRET` and
`REDIS_URL` as well as access to Garage. The production Compose template supplies
them. Apply these dependencies to custom deployments before enabling public
delivery. The gateway decrypts the storage settings with the installation
`APP_SECRET`. Request budgets are shared in Valkey using the
existing **Requests Per Second** value with a separate public-storage budget,
keyed by the gateway-resolved client address (IPv6 /64). People behind one IPv4
NAT share that budget; image-heavy pages may need a CDN or a higher limit.
An exceeded budget returns 429 with Retry-After; unavailable
Valkey returns 503 before touching Garage.

The gateway is a trusted platform service: its shared database role and
encryption secret make a gateway compromise an installation compromise, as
with Core. Its public-delivery path reads only storage configuration and the
rate-limit setting; that is not credential isolation.

The credentials use Core's encrypted secret fields. They are not environment
variables. Require TLS outside a trusted internal network. Do not let
application users choose the endpoint. Save changes, then use **Test**:
Cloud lists the bucket, then writes, reads and deletes one small
`cloud-connection-test/<random-id>` object. A failed check shows the step,
a stable error code and a safe explanation, with advice for the permission or
connection to check. Provider messages, keys and signed URLs are never stored
in the check. Correct the settings, then test again. If cleanup fails, remove
leftover test objects after repair.

The buckets need **no CORS rules**. Pictures, videos and downloads follow signed
links on the endpoint's own address, which a browser allows without them. What a
page itself reads there, such as the text or table of a file preview, comes
through the application. An app that lets a page call `fetch` on a signed URL
works only where the operator added such a rule, so do not build on it.

Grant the key `s3:ListBucket` on the bucket and `s3:PutObject`, `s3:GetObject`
and `s3:DeleteObject` on its objects so the connection test can complete.

**Used by** names the applications sharing each storage package; packages whose
applications are unavailable keep their package name. Reading this list stops
when the request is cancelled or reaches Cloud's ten-second request budget.

Every operation reads the saved connection in one settings snapshot. Changes,
including credential rotation and limits, apply to the next operation without a
restart. A missing, invalid or unreadable connection produces a configuration
error. Existing streams finish against the connection with which they started.
Changing the bucket does not migrate objects.

## Connect further buckets

**Administration > Storage** lists the default bucket first, then further
buckets. The old address `/admin/settings?tab=storage` leads there. Use
**Add bucket** for an archive on cheaper storage, large media, or a customer's
own bucket. Apps choose a bucket through their own settings; every app may use
every bucket and sees only its own area in it.

Cloud speaks only the S3 subset listed above, so any S3-compatible service may
work. Only Garage is tested and supported. Create the bucket and its key in
the S3 service first; Cloud never creates or deletes buckets.

For each bucket, choose the access:

- **Like Default** uses the default bucket's endpoint, region and keys with a
  bucket of its own. A rotated default key applies to it at once.
- **Own server or keys** stores its own endpoint, region and key pair.

Keys are encrypted in the database with the installation `APP_SECRET`, like AI
provider keys, and are never shown again. There is no environment variable.
Saving always saves; Cloud then tests the connection at once and shows the
result, also on the bucket's list row with the time of its last test. A failed
or untested bucket can be tested again from its row (**Test again**, **Test**).
Opening a bucket shows its connection, the apps that use it and who changed it
last; **Edit** opens its form. A test result counts only for the
configuration it tested: after any change of endpoint, region, bucket or keys,
including the default's for **Like Default**, the bucket shows **Not tested**
until the next test. Cloud does not poll.

Each bucket has a stable ID that apps store in their settings. You can rename a
bucket and change its endpoint, bucket or keys at any time without breaking
those settings. A change applies to the next operation in every process.
Objects never move: after a change of target, apps and public links read the
new target. To move data, copy the objects in the S3 service first.

**Used by** reads the package names with objects under `private/` and `public/`
directly from the bucket on request and shows the apps by name, so it also
shows stopped apps. It reads one listing
page of each prefix and says when there are more.

**Remove** only disconnects the bucket: Cloud deletes its stored keys and keeps
its last target and ID. Objects stay in the S3 service. Apps then get
`storage_bucket_disconnected`, and public URLs answer 404. Removing is not an
instant block: running downloads finish, signed links stay valid for up to 15
minutes, and public answers stay in caches for up to 5 minutes. **Restore**
connects the same target again; enter the keys again for **Own server or
keys**. The default bucket cannot be removed.

Back up every bucket separately. A database backup holds the bucket
configuration, not objects. The gateway serves public files of every bucket
itself, so it must reach every bucket's endpoint.

### Database grants for further buckets

Core creates `platform.storage_buckets` and `platform.storage_bucket_checks`
and is their only writer. With separate database roles, grant every
application role and the gateway role read access after Core has started
(replace `application_role`):

```sql
GRANT USAGE ON SCHEMA platform TO application_role;
GRANT SELECT ON platform.storage_buckets TO application_role;
```

Without the grant, the default bucket keeps working; further buckets fail with
`storage_not_configured`, and `storage.buckets()` lists only the default.

The stable object layout is:

- `private/<package>/<key>` for private documents;
- `public/<package>/<key>` for publicly readable files.

Apps declare an optional `package` in `defineApp()`; omitted means their app ID.
All apps declaring the same package share the complete area. The wrapper
confines API calls to those paths. Applications share credentials, so this is
an API boundary for trusted application code, like shared Postgres schemas.
It is not credential isolation for hostile deployed applications.

## Application registration prerequisite

This runtime adds durable application-ID and package reservations for **every
app**, including apps that do not use S3. `defineApp()` now validates app IDs as
`^[a-z][a-z0-9-]{0,79}$`. Upgrade declarations that do not fit before deploying.

All apps in an installation must use the **same Postgres database** for
`platform.application_packages`. Separate per-app databases do not share these
reservations and are unsupported for this runtime. Separate database roles in
that shared database remain supported. The first starting app creates the schema
and table; its role needs database `CREATE`. Start Core first, then grant each
other runtime role access to the metadata (replace `application_role`):

```sql
GRANT USAGE, CREATE ON SCHEMA platform TO application_role;
GRANT SELECT, INSERT ON platform.application_packages TO application_role;
```

Schema `CREATE` is needed because startup runs idempotent table DDL. These grants
do not include access to Core's identity tables. Provision the grants before
starting the other apps; their absence makes startup fail.

`storage` is reserved as an app ID and package name. Built-in app IDs are always
reserved; other app IDs remain reserved after
shutdown. An app cannot change its registered package by restarting. Choose a
group name distinct from all app IDs before the first startup.

To correct a first-start typo with **no stored objects**, stop the affected app,
delete only its incorrect reservation, correct its declaration, and restart it:

```sql
DELETE FROM platform.application_packages
WHERE app_id = 'shop-orders' AND package_name = 'incorrect-package';
```

If objects already exist, stop every app in both affected packages. Back up
the objects and registration rows, copy objects from both
`private/<old-package>/` and `public/<old-package>/` to the corresponding
new package prefixes without overwriting
unrelated objects, and update only the affected rows to the new package name.
Confirm that the new name is not another app ID. Restart those apps with matching
`package` declarations and verify private documents and public URLs before
removing old objects. Update stored public URLs and CDN caches as needed.
Changing the declaration or metadata alone does not move data.

## Object size and durability

The default byte limit covers 25 MB documents and 1–5 MB images. It is the
ceiling of every write, copy and read; an app can only lower it for one call.
If an app needs larger objects, check its memory and connection budgets
before raising the limit. Each streamed write can send two parts to S3
at once and buffers at most two parts of 8–64 MiB plus one source chunk.
Copies stay in S3. Reads that load a whole object can use the full limit.

A stream that fills its first part uses an S3 multipart upload.
Cloud aborts the upload if the write fails or you cancel it. A process crash
can leave an incomplete upload. Its parts use space but remain invisible.
Remove those with Garage's supported administration tools, for example
`garage bucket cleanup-incomplete-uploads --older-than 8d <bucket>` on a
schedule. Keep the age above any resumable-upload window an app documents.

Back up bucket data with the application's Postgres records. A database backup
alone cannot restore documents.

## Back up and restore with the database

Apps keep object keys in Postgres and the bytes in S3. The two have no shared
transaction and no shared backup. Cloud defines one contract for apps that
lets you restore them separately:

- Apps write an object before they commit the record that names it. A
  committed record never names an object that was not written.
- Apps that keep object references wait for **Storage > Keep deleted objects
  (days)** (`storage.deleted_object_retention_days`, default 30) before they
  delete an unused object. Every object that a database backup of that age
  names is then still in the bucket.

[Mail](/en/docs/operations/mail-object-storage) applies this delay to
retired files. Check each application's retention policy before relying on
the delay. Immediate deletion can leave a restored database with references
to missing objects.

Set the delay at least to the age of the oldest database backup you might
restore. Space for deleted objects comes back only after the delay. Apps fix
an object's deletion date when they delete it, so a changed delay applies to
later deletions only.

**Back up:** back up Postgres as usual. Back up each bucket on its own
schedule; a bucket backup must be taken after the database backup it belongs
to, and no later than the delay after it.

**Restore:**

1. Restore Postgres.
2. If the bucket is intact, keep it. Otherwise restore a bucket backup taken
   between the database backup and the end of the delay after it.
3. Start Cloud. If an app offers an object probe, run it: it reports objects
   that are missing and objects with another size. The report lists the first
   findings up to the probe's limit and counts all of them.
4. Objects written after the database backup have no record. They are
   harmless, but no app removes them today; they keep using space.

A probe that reports missing objects means the restore broke the contract,
for example a database backup older than the delay or a bucket backup taken
before the database backup. Restore a matching pair instead. An object with
another size was overwritten or cut short in the bucket: restore that object
from a bucket backup that matches the database backup, or restore a matching
pair.

## Public delivery and caching

Cloud's stateless gateway handles anonymous **GET/HEAD** at
`/public/storage/<package>/<key>` for the default bucket and
`/public/storage/~<bucket-id>/<package>/<key>` for further buckets. A package
name can never start with `~`, so the two forms cannot collide. An unknown or
removed bucket answers 404. It always reads `public/<package>/<key>`;
private objects, listings and mutations are unavailable at this route. No
Garage website mode or separate public base URL is needed. Public URLs use the
installation's existing **Public URL** (`app.url`) setting.

Responses stream with Content-Type, ETag, Last-Modified and
`Cache-Control: public, max-age=300`. The gateway adds
`X-Content-Type-Options: nosniff` and a restrictive CSP sandbox. HTML/SVG are
attachments. Invalid keys received by the handler, including encoded separators and nested
encodings, return 404. Bun's HTTP server resolves literal/encoded dot segments
and backslashes before exposing the request URL. Those transport spellings
cannot always be rejected with 404 in application code: they may select another
**public** key. The route always constructs a new `public/`-prefixed S3 key, so
normalization cannot select private objects. A front proxy that requires strict
404 responses for these spellings must reject them before URL normalization. Range requests currently receive the complete object with status 200.
Conditional requests can return 304. Objects larger than the current byte limit
are not served; raise the limit or replace them with smaller files.

Operators may later place their own read-only proxy or CDN in front of the
stable `public/` prefix. Keep private objects, bucket listings and all writes
inaccessible. Validate the path that the upstream actually receives, rejecting
dot segments, encoded separators and nested encodings. Retain the gateway's
content-type, sandbox and attachment protections, or serve uploads on a separate
origin without Cloud or parent-domain cookies.

Use versioned image keys. Removing an object does not evict a cached response;
invalidate caches according to their policy. Keep the installation URL stable
for links stored in website HTML. See the [application guide](/en/docs/platform/object-store).
