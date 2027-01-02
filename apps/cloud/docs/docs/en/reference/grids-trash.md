---
title: Grids v2 trash contract
navTitle: Grids trash
section: Reference
order: 547
description: Recover deleted drafts and bases, and check holds before removal from trash.
tags: [grids, sqlite, trash, retention]
updated: 2027-01-02
---

# Grids v2 trash contract

The Grids v2 delete endpoints move drafts and bases to the trash. Open
**Trash** in the base sidebar to list deleted drafts, choose their table and
restore them. The **Drafts** and **Deleted bases** tabs switch between the
two lists. The drafts tab keeps table selection in a menu below it and shows the selected
table's draft total. The list response adds `total` and `totalCapped`, independent
of its page cursor. Totals are exact up to the platform pagination cap of 1,000;
above it, `total: 1000, totalCapped: true` means more than 1,000. Counting reads
at most 1,001 trash headers, never the saved records. The total and page are
separate reads, so concurrent changes can make them differ briefly.
**Deleted bases** remains reachable when no active base remains; the drafts tab
is then hidden. Each entry names who deleted it and
when. Manage grants access to **Remove from trash** for drafts and
**Delete permanently** for bases. Both require confirmation and a working
retention guard. Removing a draft prevents trash restoration; its audit
images and backups remain. Erasing those contents requires a separate
retention selection, an elapsed table period, hold checks and administrator
confirmation. Expiration alone never erases them; audit metadata stays.

## HTTP routes

All routes below are relative to `/api/grids/trash` and require
authentication. Normal resource readers
continue to exclude deleted entries.

| Method and path | Permission | Input |
| --- | --- | --- |
| `GET /bases` | Read on each returned base | `after`, `limit` query |
| `GET /bases/:id` | Read | — |
| `POST /bases/:id/restore` | Manage | JSON `{ deletionId }` |
| `DELETE /bases/:id` | Manage | `deletionId` query |
| `GET /bases/:id/tables/:table/records` | Read | `after`, `limit` query |
| `GET /bases/:id/tables/:table/records/:record` | Read | — |
| `POST /bases/:id/tables/:table/records/:record/restore` | Write | JSON `{ revision }` |
| `DELETE /bases/:id/tables/:table/records/:record` | Manage | `revision` query |

Lists return `{ entries, next }`. Base pages also return a batched `people`
map; record entries include their actor names. `next` is an exclusive opaque
cursor. The UI requests at most 100 entries per page and keeps the selected
table and cursor in its URL. Draft trash lives at
`/app/grids/:id/-/papierkorb`; the `-` segment cannot be a table name.
Deleted bases live at `/app/grids/papierkorb`; the optional `base` and
`table` queries preserve the drafts tab's return destination. That destination
enforces its own access checks.
Mutation inputs come from the displayed entry;
a stale revision or deletion UUID returns 409. Authentication returns 401,
insufficient access 403, unavailable entries 404 and unavailable storage or
purge guards 503. Restoration can return a rule refusal with its current
record or field details.

Action results appear as toasts without shifting the list. A successful
restore offers a link to the entry. Rule refusals (400) show the configured rule
message unchanged, or a localized explanation when the message is missing or
contains only a code or SQLite diagnostic. They offer **Adjust table rules**, which opens the table settings; they offer
no retry. Retry is available for unavailable storage (503), network failures,
`PURGE_GUARD_UNAVAILABLE` and `PURGE_PENDING`. Changed, missing or forbidden
entries offer a list refresh. Pending base or record removal uses a localized
explanation; unknown refusal codes use a neutral localized fallback.
The UI reads the authorized page again after each action. Read failures with
existing data appear inline with a retry action. Pending draft removal hides
restoration and offers **Continue removal**. After a successful action removes a
row, focus moves to the same action on the next row, then the previous row, or
the list when no matching control remains. An interrupted base purge
returns `PURGE_PENDING` (409): continue with the same deletion UUID; once
purging has started the base cannot be restored.

## Why a route answers 403 or 404

The routes for trash, [retention](./grids-retention.md),
[transfers](./grids-transfers.md) and [SQL](./grids-v2-sql.md) check a request in
this order:

1. **The sign-in.** Without one, the answer is 401. A sign-in that may not write
   gets 403 for every request that changes something, before Grids looks for the
   base. So the 403 says nothing about the base: it can be missing, in the trash
   or not shared. Running a query is reading, although it is a `POST`.
2. **The base.** If it is missing, or the caller cannot read it, the answer is 404.
3. **The rest.** If the caller can read the base, but the access or the sign-in does
   not allow this request, the answer is 403. If something in the base is missing,
   such as an entry or a table, it is 404. There is one exception: if only the public
   entry lets the caller read the base, they can run a query, but the list of runs and
   the saved queries answer 404. See
   [Runs and saved queries](./grids-v2-sql.md#runs-and-saved-queries).

After a 403, first check whether the sign-in may do this. After a 404, check the ID
and the access to the base.

## Delete and recover

Only drafts can enter the record trash. A finalized record remains immutable:
create a reversal or counter-entry instead. Deleting one returns a typed
`FINAL_RECORD` refusal with that explanation. A whole base can enter the trash
with its finalized records intact.

Ordinary reads, lists, search, counts, references, views and SQL see active
records and bases. Explicit trash reads require Read. Deleting and restoring
a draft require Write; deleting or restoring a base and every removal from trash
require Manage. The lower of access and credential scopes counts. The
request actor supplies audit stamps; the access subject supplies grants.

A base in the trash is out of reach for the service accounts that cannot create
a base: those of a base or another object, those of Code, those of a person
with rights of their own, and those with which an app itself signs in. They get
`404` and an empty list, whatever their access is, once
[the sign-in may do what they ask](#why-a-route-answers-403-or-404). After a restore
their access is back. People, accounts that act with all rights of a person, and accounts of the
organization see and restore a base as their access allows.

The [service accounts of a base](/en/apps/grids/guide#give-a-program-access-to-a-base)
end when the base is deleted permanently: their API keys stop working, and their access
to other bases is gone. Accounts that belong elsewhere only lose their access to this base.

If changes of the same base block each other, one of them can answer 409 with the code
`CONFLICT` and `retryable: true`. Nothing was saved then, so send it again. After a 500,
the change may be saved: read the base again first.

Deleting a finalized record returns `FINAL_RECORD` (409), replacing the
earlier `LOCKED` (400) refusal. The client directs the person to a reversal
or counter-entry.

A deleted draft keeps its values, ID, deletion time, actor and revision in the
same SQLite file. Restore validates the current schema, rules and references.
A conflict leaves the draft in the trash. Delete and restore advance its
revision; a stale revision returns `RECORD_CHANGED` (409). A referenced active
record cannot be removed while a current reference still needs it.
Lists, multiple-person values and booleans retain their saved types even after
a field changes type. Incompatible values refuse restoration without changing
the saved snapshot. Removing a table with trash returns `SCHEMA_TRASH_SCHEMA`
(409); schema preview lists its trash count in `trashed`.
Removing a field or a list column removes its values from the table's deleted
drafts too, in the same change and with their file references. A restored draft
therefore brings no value into a later field with the same name. Values of
fields that an earlier version of Grids removed stay in the saved draft.

Schema previews validate active records. Trashed records can become incompatible
with later field or rule changes; restoration checks the saved values against
the current schema and refuses incompatible values without changing the trash.
Restore a parent before its child: a child whose referenced parent is absent
stays in the trash with a reference conflict.

A deleted base retains its grants and storage. Ordinary reads and writes are
blocked, and its exports are revoked. Restoring it uses its deletion UUID;
an old request cannot affect a later deletion. `restoreTrashedBase` is separate
from restoring a schema backup. Backup cleanup and orphan collection preserve
the storage of trashed bases. Restoring a schema backup or cleaning backups of
an active base checks its runtime guard under the base lock. Holds cover
restore and backup cleanup: an active base or table Hold refuses backup
restore; cleanup preserves its selected copies if any contains a held table
incarnation, or a base Hold applies. An unbound or unavailable guard refuses
restore with `PURGE_GUARD_UNAVAILABLE` (503) and leaves backups for a later
cleanup. Without a Hold, cleanup keeps its existing behavior. Removal from
trash always requires its own working guard.

## Internal services for transfer and UI modules

The permission-aware record module exposes `getTrashedRecord`,
`listTrashedRecords`, `restoreRecord` and `purgeRecord`; `deleteRecord` moves a
draft to the trash. Record mutations carry the expected revision.

The base module exposes `getTrashedBase`, `listTrashedBases`,
`restoreTrashedBase` and `purgeBase`; `deleteBase` moves the base to the trash.
Restore and purge carry its deletion UUID. Trash pages use exclusive cursors,
100 entries by default and at most 1,000. Permission filtering precedes paging.

Under its directory lock, the base service calls
`GridsBase.markTrashed(actor, deletionId)` to install the engine's write fence.
This dedicated path shares the actor, schema and retired-generation checks;
view/display metadata operations cannot set lifecycle markers.

| Module | Functions | Mutation version |
| --- | --- | --- |
| `v2/records.ts` | `getTrashedRecord(baseId, table, recordId, caller)`, `listTrashedRecords(baseId, table, page, caller)` | Read only |
| `v2/records.ts` | `restoreRecord(baseId, table, recordId, input, caller)`, `purgeRecord(baseId, table, recordId, input, caller)` | `input: { revision: number }` |
| `v2/bases.ts` | `getTrashedBase(baseId, caller)`, `listTrashedBases(caller, page?)` | Read only |
| `v2/bases.ts` | `restoreTrashedBase(baseId, input, caller)`, `purgeBase(baseId, input, caller)` | `input: { deletionId: string }` |

Functions return the existing `Result<T, ServiceError>` shape. A record result
contains `record`, `deletion`, resolved `people` and nullable `purgeStartedAt`; a base result contains
`base`, `deletion`, `permission` and nullable `purgeStartedAt`. `deletion` is
`{ deletionId, deletedAt, deletedBy }`. Lists return `{ entries, next }` and
accept `{ after?, limit? }`; use `next` unchanged as `after`. A cursor remains
valid when its previous entry has been purged. Record IDs are decimal strings
at the service boundary. A missing, invisible or incorrectly placed entry
returns 404; an insufficient grant on a visible entry returns 403.

## Removal from trash and holds

Removal from trash requires the internal purge guard, current Manage access,
the expected revision or deletion UUID and a currently deleted object. An
active object cannot be purged. The record guard checks active base and
matching-table holds and the table retention policy. Holds return
`PURGE_HELD` (409), a missing or disabled policy returns
`RETENTION_POLICY_REQUIRED` (409), and a period that has not ended returns
`RETENTION_PENDING` (409). A failed guard evaluation returns
`PURGE_GUARD_UNAVAILABLE` (503). Refusal before accepting an intent leaves
the trash entry intact. A later storage or completion failure leaves the
intent retryable; rsql may already have removed the snapshot.

The guard and hold mutations use the same PostgreSQL base-row lock. A hold
precheck outside that lock cannot authorize deletion. Base purge records its
durable intent before removing external storage; a failed removal stays
visible and can be retried. Hold mutations must reject a base whose purge has
already started.

Record purge likewise commits its intent and audit before rsql removal.
The intent in `grids.record_purges` identifies generation, table, record,
revision and deletion UUID. Restore returns `RECORD_PURGING` (409) while
this intent is pending; backup restore also refuses pending record removal.
Hold mutations must reject a pending affected record intent under the same
base lock, using `checkHoldAdmission(baseId, tx, table?)`; refusal returns
`PURGE_IN_PROGRESS` (409), so a rejected Hold has not taken effect. The
table check conservatively includes unresolved intents of older incarnations
with that name. Repeating the same record revision resumes the intent without
a second authorization audit, but checks the current guard again before removing
a saved snapshot. A policy or Hold refusal (409) cancels the intent and appends
a `denied` audit event with the reason and deletion UUID in the same transaction;
an audit failure rolls back cancellation. An unavailable guard preserves the
intent for retry. If an earlier rsql commit already removed the snapshot,
retry only records completion; no further content is removed. Completed
retries return success in the same generation.

At startup, Grids binds the record-retention decision through
`installRecordPurgeGuard` and the schema Hold decision through
`installSchemaHoldGuard`, both from `v2/trash-contracts.ts`. The record target is
`{ kind: "record", baseId, table, tableId, recordId, revision, deletion }`.
The decision also receives `{ tx, caller? }` and returns
`Promise<Result<void, ServiceError>>`. A record's `tableId` is its engine
incarnation UUID, not the route name.

The separate `PurgeGuard` contract receives a base target with `kind: "base"`,
`baseId` and the paginated `contents` reader. Base operations distinguish
`backup_restore` and `backup_cleanup`; an omitted operation means purge.
Base purge also carries the checked deletion stamp. Base operations
provide the paginated contents inventory described in
[table incarnations](./grids-table-incarnations.md). The guard consumes inventory
readers while the same transaction holds the lock; incomplete provenance
cannot authorize destruction.
Background cleanup has no request caller and an installed guard still checks
holds. Cleanup exposes only its exact removal selection, at most 20 objects
from 200 listed copies; the same lock covers that decision and removal.
Historical, removed table incarnations count too. Incomplete attribution
preserves the selection when a table Hold exists. One five-second deadline
covers selection, inventory and removal. A missing caller never bypasses
the guard; background cleanup does not require a request actor. The runtime
binds `retentionBackupHoldGuard`, which authorizes only backup operations.
An active base or table Hold refuses restore with `PURGE_HELD` (409).
An unbound or unavailable guard refuses restore with `PURGE_GUARD_UNAVAILABLE`
(503) and keeps every backup during cleanup. A cleanup selection containing
a held copy is preserved as a whole. Hold-free cleanup keeps its existing
behavior. Base purge remains refused by this binding; record retention uses
its separate guard.

Schema changes that remove tables, fields or list columns, or convert stored
field values, require an effective guard before taking a backup or
changing data. Their target is
`{ kind: "schema", baseId, version, tables: [{ table, tableId, fields }] }`.
`fields: null` means the whole table; a list field covers its columns.
Identities come from the engine catalog in one bounded query under the same
base-row lock. Label edits and additions do not need this content-removal
check. A failed guard evaluation refuses destructive schema changes
with `PURGE_GUARD_UNAVAILABLE` (503), leaving the schema, records and backups
unchanged. The production `installSchemaHoldGuard` binding checks active base
Holds and every affected table incarnation; a Hold returns `PURGE_HELD` (409).
Schema changes do not authorize erasing retained audit images or backups.

The schema decision uses that transaction rather than opening a second
connection. Hold mutations lock `grids.bases` first and reject non-null
`purge_started_at`.
An initial purge checks the guard; a retry of the same committed base-purge
intent continues the removal. Restore returns `BASE_PURGING` (409) once that
intent exists. After base removal completes, another base purge returns 404.
Each call removes at most 20 storage copies from a page of 200, within the
existing five-second cleanup budget. `PURGE_PENDING` (409) means that the deletion
has started and is not finished: storage remains, or another request held the base
or one of its service accounts. Repeat with the same deletion UUID. A storage
failure returns 503 and leaves the same intent available for retry.
The minute maintenance tick resumes committed base intents after a 30-second
grace, at most 12 bases per pass, under the same row lock as manual retries.
Failure count and retry time are durable; backoff grows from one minute to
one hour. The `grids:v2-purge-sweep` warning exposes failures and the next retry.
Only completion reports owner deletion and removes directory grants.

Delete, restore and purge are distinguishable in history and use the existing
durable change delivery. A purge never releases a record ID for reuse. Exports
include trash; importing a snapshot must preserve its deleted state. Removing
one trash entry does not also erase old audit images or existing backups.
History remains readable with ordinary Read access and retains previous
values and their referenced attachments after removal from trash.
Expiration alone erases nothing. Audit metadata remains.

History keeps its existing `op` and adds `action: "trash" | "restore" |
"purge"` for these transitions. A trash marker carries only `id`, `revision`
and a reserved `_trash` object with the deletion stamp. Delete and purge
markers do not duplicate the saved record contents. A delete keeps its normal
`before` image as record history. That image follows audit-image retention;
purging a trash entry does not erase it.
Normal record images keep their existing storage representation. Record live
and application events retain their saved/deleted names and add the same
optional `action`. A restored record has `created: false` in its saved event.
Whole-base transitions emit `trash.changed` live invalidations and
`grids.base.trash_changed` application events, with `action` equal to
`trash`, `restore`, `purge_started` or `purge` and its `deletionId`. The existing
`base.restored` signal still means a schema-backup restore.

Person-field group references resolve to the group's saved name with
`kind: "group"`; missing groups remain visible by their ID.
