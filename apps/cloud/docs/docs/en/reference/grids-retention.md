---
title: Grids v2 retention
navTitle: Grids retention
section: Reference
order: 549
description: Understand table retention policies, preservation holds and removal of drafts from trash.
tags: [grids, retention, holds]
updated: 2026-12-10
---

# Grids v2 retention

Grids v2 stores table retention policies and preservation holds separately
from a base's SQLite file. Shared services manage these policies and holds;
HTTP routes expose table periods, holds, review of expired drafts and their
explicit removal. The table's Rules tab has a Retention section for its trash
period. Production guards protect destructive schema changes, backup restore
and cleanup, permanent deletion of a trashed base, and removal of drafts from
trash. Removal of a draft preserves its historical audit images.

Policies and table holds use the engine's persistent table-incarnation UUID,
scoped to their base. Names remain display and route keys. Removing a table
and creating another with the same name gives the new table a new UUID; it
inherits no policy or hold history. Backup restore and verified import retain
the incarnation catalog. A restore selects the policy for the restored UUID;
an import into another base does not copy that base's policies or holds.
Table holds retain their original scope after a table is removed. Unknown
historical provenance never permits destruction; see
[Table incarnations](grids-table-incarnations.md).

## Store one period per table

Open the table's **Rules → Retention** section on a computer. **Trash** sets
the minimum time deleted drafts stay in trash. **No period** keeps them there
without an expiry. The selector saves each change; it shows **Saved** only
after the server confirms it. If saving cannot be confirmed, **Reload period**
reads the stored setting before another change is allowed. Read grants show
the setting; changing it requires Manage on the base. On a phone, the page
directs you back to the table and explains that configuration needs a computer.
Audit history and finalised records remain preserved; this section sets no
period for them.

After a definite refusal (400, 403, 404, 409 or a 503 from Grids with code
`UNAVAILABLE`), the request changed no policy and the selector returns to the
last confirmed period. Choose **Reload period**
before trying again. Reload also checks your current access: without Manage,
the selector stays read-only. An unconfirmed save keeps the attempted choice
visible until you reload the stored period. Gateway 503 responses, 502/504
responses and unreadable 503 responses leave the save outcome unknown: the
policy may already have been saved. Reload before changing it again.

The additive HTTP routes under `/api/grids/bases/:id/retention` are:

| Route | Permission | Result |
| --- | --- | --- |
| `GET /tables/:table/policy` | Read | `{ tableId, schemaVersion, policy, editable }`; `policy` is null before the first policy, `editable` reports the caller's current Manage permission |
| `PUT /tables/:table/policy` | Base Manage | The saved policy, or null when an absent policy is left cleared |

PUT accepts `{ tableId, revision, minimumDays }`. Read the current UUID and
revision first; use revision `0` before the first policy. Set `minimumDays`
to an integer from 1 to 36,500, or `null` to clear the period. Invalid input
returns 400, insufficient permission 403, a missing or invisible base/table
404, a stale policy revision or replaced table 409, and unavailable storage
or identity verification 503. Retention routes return 404 for a base in trash.
[The sign-in is checked first](/en/docs/reference/grids-trash#why-a-route-answers-403-or-404).
The screen offers common periods and preserves any other existing period;
the API accepts the entire day range.
The read result is a display snapshot and may become stale; writes recheck
the current table identity, policy revision and Manage permission. A read
during a restore or schema change can briefly return 503 or 404; choose
**Reload period** to read it again.

A table has one minimum period of 1–36,500 days. There is no default. An
absent policy or `minimumDays: null` means destruction must stay blocked.
Changing a policy requires its current revision; a stale revision returns
409. Disabling a policy keeps the row and increments its revision, so an older
request cannot overwrite a later disable/re-enable cycle.

Policy DTOs include `tableId` and the stored table name. Reads address the
UUID; policy mutations also supply the route name and verify their match
against the current engine under the base lock. A stale UUID returns 409
if a replacement table has the same name, even if its revision matches;
if the name no longer exists, the mutation returns 404. Removed
incarnations retain their stored policy, but cannot receive a new policy
until they are active again. An unavailable identity reader refuses the
mutation with 503.

A backup cannot be restored while any preservation hold is active
(`PURGE_HELD`, 409). The check and restore hold the same base lock.
A base in the trash returns 404 from these retention services.

For a draft record, the period starts at its authoritative deletion time.
Expiry makes the draft eligible for removal from trash; a manager must still
confirm the removal with its current revision. Removal preserves historical
audit images and their metadata, including IDs, times, actors, actions,
tables and record IDs. Expiry erases nothing automatically.

## Keep preservation history

A hold covers a base or one table. Holds have no automatic expiry. Creation
and release require Manage and a nonempty reason of at most 1,000 characters.
The caller supplies a UUID for repeatable creation. Replaying the same
creation returns that hold, including its released state; it never creates
a replacement or reactivates a released hold. Reusing the ID for a different
request, including a different table UUID, returns 409. Table scopes contain
both `tableId` and the table name; creating one verifies the active UUID under
the base lock. Replaying a historical hold retains its original incarnation.
A new Hold is refused with `PURGE_IN_PROGRESS` (409) while the base purge
or an affected record-purge intent is pending, or any content destruction
of the base has an unknown outcome. This check and the Hold write
share the base lock. The refused Hold has not taken effect; finish the removal
and then request the Hold again. A table Hold conservatively includes unresolved
record-removal intents for an older incarnation with the same name.
Release keeps the original actor, time and reason and
adds its own. Its history survives physical removal of the base or actors.

Read grants allow listing policies and holds. Manage is checked again after
locking the base for every change. Grants follow `accessSubject`; stamps
and audit identify `actor`, including service accounts. Credential
scopes still cap access.

## Review and remove expired drafts through HTTP

These routes are mounted below `/api/grids/bases/:id/retention`. They
require authentication. They call the same
permission-aware services that SSR and CLI code can call directly.

| Method and suffix | Permission and result |
| --- | --- |
| `GET /holds` | Read: list base and table holds, defaulting to active holds. |
| `POST /holds` | Manage: create a hold with `{ id, scope, reason }`. |
| `DELETE /holds/:holdId` | Manage: release it with the JSON body `{ reason }`. |
| `GET /records` | Read: review expired draft records across the base. |
| `GET /summary` | Read: the base's periods and active holds, with the review's `records` and `held` counts, as its settings show them. |
| `POST /destroy` | Manage: remove a reviewed selection from trash. |

Manage on the base permits setting and releasing holds; Cloud administrator
status is not a separate requirement. Readers and writers cannot change holds
or destroy drafts. A caller without Read gets 404, once
[the sign-in may do what is asked](/en/docs/reference/grids-trash#why-a-route-answers-403-or-404).

Reading holds needs Read on the base, and a sign-in that only reads is enough.
The account of another base reads the holds of every base that is shared with it
or public. Setting or releasing a hold and destroying drafts need Manage twice:
on the base and in the sign-in. The browser, an API key without scopes and one
with the scope `admin` allow it. The scope `write` is not enough.

A table hold's scope is
`{ type: "table", table, tableId }`; a base hold uses `{ type: "base" }`.
The client chooses the hold UUID. Creation and release preserve the repeatable
behavior and reasons described above.

Both lists accept `limit` (default 100, maximum 1,000) and the opaque `after`
cursor returned as `next`. Hold queries also accept `status` (`active`,
`released` or `all`) and `tableId`; that filter includes base-wide holds.
An invalid cursor or limit returns 400. Hold pages retain the timestamp
precision described below.

Record pages sort by `(table name, record ID)` and filter expiry before the
page limit. Only current table incarnations with an explicit enabled period
are included. The period starts at deletion; a draft qualifies exactly at its
expiry instant. Held drafts remain in the list with `held: true`. Each entry
contains `table`, `tableId`, `recordId`, `revision`, `deletionId`, `deletedAt`,
`eligibleAt` and `held`, plus `tableLabel` and `title`. The title is the
draft's title field, cut to 100 characters so that a page of 1,000 stays within
one query answer. Without one, it is the table's word for one record and the
record ID, as in the trash. An entry contains no other stored values. Use the
existing trash reader to inspect the draft. The response also contains the
base's `generation`, `records` (the expired drafts of the whole review) and
`held` (how many of those a hold keeps). The first page counts both in the same
read and stops at 1,001, which means more than 1,000; the cursor carries the
first page's counts to the pages after it. A cursor keeps the first page's time cutoff; a later page does
not include drafts that expired after that cutoff. A generation change returns
409 and requires starting the review again. Holds and policies remain live
throughout a review, so a page is not a frozen authorization snapshot.

Send `POST /destroy` a JSON body with that `generation` and `items`. Each item
contains the reviewed `table`, `tableId`, `recordId`, `revision` and
`deletionId`. The maximum selection is 20 items, matching the existing physical
purge and backup-cleanup batch budget. Items run sequentially and commit
independently. HTTP 200 returns an `entries` array containing each selected
item and its `result`: either `{ ok: true }` or
`{ ok: false, error: { code, message, status } }`. Inspect every result.

Every removal rechecks Manage, generation, table incarnation, deletion identity
and revision through the existing record purge service. The production guard
then checks current holds and the table period under the base lock.
`PURGE_HELD`, `RETENTION_POLICY_REQUIRED` and `RETENTION_PENDING` refuse an
item with status 409. `RECORD_CHANGED` requires a fresh review;
`PURGE_GUARD_UNAVAILABLE` refuses removal with 503. Replaying a completed item
with the same identities succeeds without another audit entry. The existing
`grids.record.purge` audit and durable purge intent record the action before
the SQLite removal. Historical audit images and backups remain preserved.

No new item starts after request cancellation or the existing 30-second storage
budget. A started item finishes through its bounded purge requests. Unstarted
items return 503; retry the same selection to continue after any partial result.
An unexpected item failure is logged and returns a 503 item result; later
items also return 503 without starting, preserving the per-item HTTP response.
Invalid selections return 400 before any item runs. Nothing is destroyed just
because a period elapsed or a review page was read.

## Confirmed content targets

Managers review metadata at `GET …/retention/audit-images` and `GET …/retention/copies`. Each page is limited to 20 entries and carries the current generation. Audit pages also carry `schemaVersion`, `throughAuditId` and `binding`; carry the head and binding on continuation. Reviews return no stored images. Reading a page never authorizes or schedules removal.

The durable `/retention/jobs` endpoint accepts the existing reviewed records and two explicit content targets, mixed within its 20-target limit:

- `{ kind: "audit_images", selection: { jobId, schemaVersion, throughAuditId, binding, items } }`: the selection names at most 20 audit IDs, table incarnations and `before`/`after` directions from the audit review.
- `{ kind: "copy", jobId, object, createdAt }`: the exact copy and creation stamp from the copy review. The current object, its required backup and newer or undrained generations cannot be removed. Each content target needs its own UUID, distinct within the selection.

Every destructive step rechecks current Manage, generation, policies and base/table Holds under the base lock, including on replay. A missing or disabled period blocks destruction. Copy periods start at the stored creation time; every contained table incarnation needs a period. Missing timestamps, incomplete attribution and unknown historical tables keep the copy. A matching table Hold protects the whole copy.

A before image's period starts at its event; an after image's period starts
at the next event for that record and incarnation within the confirmed head.
An after image without that evidence remains blocked. Only the selected
images become null. Audit IDs, times, actors, actions, tables and record IDs
remain unchanged. Before an image is cleared, its event action, revision,
finalization flags and changed field names are retained as immutable metadata.
History summaries and pending event delivery keep the same meaning after erasure.
A separate append-only receipt records image directions,
audit and table IDs, job, actor and time, without retaining content. Repeating
the same job selection preserves its receipt; changing a receipt's selection
or actor is refused. Export/import preserves these receipts.

The audit target also waits for rsql storage completion. It does not remove attachment objects, unselected images or copies. Ordinary trash-row removal continues to preserve audit images.

Before a job invokes audit erasure, it commits the exact image selection
and platform audit record in PostgreSQL. The confirmation starts as `pending`.
Start checks current Holds, the elapsed period and superseding event, and the
reviewed schema and image selection while cancellation is still possible. Before the external
step starts, a separate commit marks it `unknown`.
Only a confirmed engine result marks it `destroyed`. If the engine commits
but its completion cannot be recorded, `unknown` remains durable. Every
destructive attempt still checks current Manage, generation, policies and
Holds. Stored confirmation does not grant permission to continue.

A separate internal reconciliation entry only reads engine evidence. Any
current manager can record matching receipts as `destroyed`, even after a
schema change or the confirming actor's loss of access. This records the
completion audit without destroying anything again. With no receipts, a
strictly newer schema version proves that the old selection never committed
and cannot commit later, provided the engine's schema guard is present and matches
its supported definition; reconciliation records it as `superseded`. Schema versions
only increase, including during backup restoration, and the engine checks the
expected version atomically when writing. Missing files, partial receipts and
an unchanged schema prove neither outcome and remain `unknown`.
For that ambiguous case, whoever confirmed it may retry the exact destructive
selection while still authorized and while all guards pass. Alternatively,
after a real schema change, a current manager may reconcile against the newer
version fence. Without either proof, backup restoration remains blocked.

Backup restoration checks this external state under the base lock before
opening or changing any base file. A `pending` confirmation must finish or be
cancelled before restore. Only a confirmation that never started can become
`cancelled`. A proven `superseded` confirmation also permits restore. An
`unknown` result blocks restore until it is resolved. Any
`destroyed` selection blocks backup restoration for the whole base: this
contract does not filter individual images out of a backup. Each refusal
returns its reason. If the external state cannot be read, restore stays
unavailable. The state survives file replacement and base removal; in-file
receipts do not replace it.

The internal `v2/retention.ts` services own validation and authorization.
Changes lock platform authority first, then `grids.bases`, then their
dependent rows. Record-removal and schema Hold decisions use the caller's
transaction and hold the base lock through the protected mutation.
Failure to evaluate a guard refuses the operation.

Grids installs `retentionSchemaHoldGuard` through `installSchemaHoldGuard`
when its runtime starts. Removing a table, field or list column, or converting
stored values, checks active base and affected table Holds in one Postgres
statement using the caller's transaction and base lock. A Hold returns
`PURGE_HELD` (409); a missing or unavailable schema guard returns
`PURGE_GUARD_UNAVAILABLE` (503). Refusal preserves data, schema and backups.
Label changes and additions remain available. Table Holds use incarnation
UUIDs, so a Hold on another table does not block the change.

Changing a reference field's target also uses this guard: a retained numeric
ID would otherwise identify a different record. The change keeps existing
IDs and empty values, and replaces the foreign key in the same schema
transaction. If an ID is absent from the new table, the whole change is
refused with `SCHEMA_REFERENCE` (409); references are never cleared by
`clearFailing`. Finalised reference values refuse retargeting too. Non-empty
references in the source table’s trash block retargeting with `SCHEMA_TRASH_SCHEMA`
(409) until those records are restored or removed. The preview reports their
count, missing target IDs and duplicates in a new self-reference. Retargeting
writes no record audit rows or events; history resolves old IDs against the new target.

The runtime also installs `retentionBaseGuard` through `installPurgeGuard`.
Permanent deletion of a trashed base takes `retentionBasePurgeGuard`: one
statement reads whether the base has active Holds and any policy, and any active
Hold refuses. Only when policies exist does it walk the content inventory of the
base and its backups, reading the policies of each bounded page of incarnations
by their UUIDs, since policies outlive their tables. Each listed incarnation with
a policy must have passed its period since the base's deletion stamp, and a
disabled period refuses. An incomplete or failing inventory refuses with
`PURGE_GUARD_UNAVAILABLE` (503) before any purge intent. Backup operations take
`retentionBackupHoldGuard`.
Holds cover restore under the same base lock and transaction as Hold changes. An active base or table Hold refuses restoring the whole base. Automatic cleanup keeps retained copies even without a Hold and returns `CONTENT_CONFIRMATION_REQUIRED` internally. Release of a Hold permits restoration; it does not confirm copy destruction. Explicit copy targets use the live retention and Hold checks described above. An unbound or unavailable guard preserves copies.

Before a confirmed copy is removed, its audit IDs, table incarnations, record
IDs, times, actors, operations and event facts (revision, lifecycle action,
finalization and changed field names) are archived in PostgreSQL without
images or record values. At most 1,000 metadata rows are archived per
delivery; the durable cursor resumes after interruption. Unresolved metadata
keeps the copy with a conflict. The archive and intent survive base removal.

After the archive is complete, the same delivery commits an `unknown`
result before requesting removal. It checks permission and guards again
under the base lock. A refusal before this delivery sends any removal keeps
a newly started confirmation pending and cancellable. A lost removal answer
stays unknown and blocks restore. Retry checks the exact obsolete copy at
storage, even when it no longer appears in the inventory. If it is still
present, retry rechecks authority, policies and Holds before repeating removal.
It records completion only after confirmed absence. A current manager can also
reconcile an unknown copy when its metadata archive is complete and storage
confirms the copy is absent; the original actor need not retain access.
A present copy alone cannot resolve an uncertain removal request.
For a failed or cancelled job, call
`POST …/retention/jobs/:jobId/items/:index/reconcile`, with its zero-based
copy item index. This Manage operation sends no removal request and updates
the item only from confirmed absence evidence. The job becomes done only
when every selected item is done. Active jobs must stop before reconciliation.

The same endpoint accepts an audit-image item index. Any current manager can
recover its matching receipts, even after the confirming actor loses access.
It does not erase the images again. Required storage cleanup must finish before
the item becomes done; a storage failure keeps the unknown result and its
Hold and restore barriers. Missing or partial evidence remains unresolved.
A proven superseded selection becomes a failed item requiring a new review.

Automatic cleanup removes only provably unpublished working copies: a
future schema attempt's backup or the next generation of an interrupted
restore, identified against the locked directory. Published backups and old
generations remain until policies permit explicit confirmed destruction.
Reusable working names cannot be selected for delayed destruction.

Destructive schema changes reserve a working slot under the base lock.
Published retained history does not count against the three-object working
budget, so repeated field removals remain available. Outstanding unpublished
restore copies can return `BASE_BACKUP_CAPACITY` (409); cleanup and retry
recover the working slots. Retained objects remain subject to storage quotas.
`BASE_STORAGE_QUOTA` (409) asks a Cloud administrator to increase storage
before retrying a schema change.
`grids.retained_bytes` (default 2 GiB) bounds the combined bytes of backups
and old generations per base, separately from the active namespace quota.
The next copy admission observes changes to this setting on existing bases;
lowering it preserves existing history. Admission and the actual new copy
are checked under the base lock, in pages of 20 and within 30 seconds.
An incomplete inventory refuses admission. Restore reserves space for the
retiring generation too. Working copies may exist temporarily under their
individual namespace quotas before their final admission check.

Deferred cleanup warnings report listing counts only, without byte inspections.
The administrator report includes copy count and storage bytes with completeness
flags; see [operating trash](../operations/grids-trash.md) for lower-bound semantics.
Cloud administrators can read those values, active Hold count and the object
budget at `GET /api/grids/admin/bases/:baseId/backup-usage` without base grants.
The service also enforces administrator authority; base Manage alone is refused.
The report includes trashed bases, performs no locking and is a live inventory
rather than a frozen snapshot. Completeness covers its bounded listing and size
reads; concurrent changes can affect the result. Invalid IDs return 400.

Grids installs `retentionPurgeGuard` through `installRecordPurgeGuard` at
runtime startup, separately from the schema guard. It checks active base and
matching-table holds and the current policy in one Postgres statement under
the base lock.
It uses the engine's deletion timestamp, with each day equal to 24 hours;
removal becomes eligible exactly at the end of the period. A pending removal
checks the policy again on retry, including an extension or disable.
`PURGE_HELD` (409), `RETENTION_POLICY_REQUIRED` (409) and `RETENTION_PENDING`
(409) refuse removal. Missing request authority or an unknown deletion time
returns `PURGE_GUARD_UNAVAILABLE` (503). The trash screen explains these
refusals without offering a retry for an unchanged policy or hold. This guard
never schedules removal or erases audit images.

Domain state, audit and the `retention.changed` live invalidation commit
in one transaction. The invalidation carries no reasons or policy contents.
A broker outage leaves the durable outbox pending. A failed audit or outbox
write rolls back the domain change.

Lists default to 100 entries and accept at most 1,000. They return an opaque,
exclusive `next` cursor and read one extra entry to detect another page.
Policy pages sort by incarnation UUID; hold pages sort by `(created_at, id)`.
Hold cursors retain Postgres timestamp precision, including microseconds,
and remain usable after the cursor hold is released. A `tableId` hold filter
matches only that incarnation and includes base-wide holds. Authorization and
filtering precede the page limit. Each authorized policy read or list uses
two Postgres statements; ordinary live delivery adds no SQL.

Existing Grids retention data is not copied into these v2 tables. Exported
SQLite files contain neither these policies nor holds, and importing a file
does not recreate protection held outside that file.

If a retry is refused by the current policy or a hold (409), the service
removes its pending intent under the base lock only after verifying that the
same revision and deletion UUID still exist in the trash. A `grids.record.purge`
audit event with outcome `denied` records the refusal reason and deletion UUID
in the same transaction. The original `allowed` event remains evidence of the
earlier authorization. If the denial audit cannot be saved, intent cancellation
rolls back. Hold admission and restoration are available again once cancellation
commits. Storage failures keep the intent for retry.

## Durable destruction jobs

Base managers can confirm up to 20 distinct reviewed targets with
`POST /api/grids/bases/:id/retention/jobs`. Send a caller-chosen UUID `id`,
the review's `generation` and its exact `items`: reviewed records (table,
tableId, recordId, revision and deletionId), or the content targets above.
Repeating the same ID and selection returns the
same job. A changed selection needs a new review and ID. One queued, running
or cancelling job is allowed per base.

Read `GET …/retention/jobs/:jobId` for the durable result. Each item reports
`pending`, `running`, `done`, `failed` or `unknown`, with an error when known.
The job reports `done` only after every confirmed target has finished, including
required storage completion and copy metadata archival. Copy completion requires
confirmed physical namespace absence; a missing placement or endpoint does not
prove deletion. An archive page is progress, never completion.
A failure stops new steps and keeps completed items visible. `unknown` means
a step might have committed; retry uses the exact purge intent to establish
its outcome. Queue failure, cancellation or a later refusal keeps that
uncertainty visible until completion is proven. It does not prove that the
selected content is still present.

Within the recovery budget, an orderly worker shutdown requeues the same
attempt and preserves completed and unknown items, including an interrupted
storage request. Recovery resumes it without a manual retry. A storage timeout
or refusal without worker shutdown remains a failed result requiring review.

`POST …/retention/jobs/:jobId/cancel` stops new steps and fences older
claims. Cancellation before content preparation or during metadata archival
leaves the unstarted item `pending`, with no uncertainty. An admitted step can
finish before cancellation settles. Its result
can remain `unknown`; cancellation never reverses completed removal. If the
worker proves it sent no external effect, its exact start claim cancels that
confirmation and clears its restore barrier, even after cancellation. A newer
attempt or job retains its own uncertainty.
`cancelling` with `cancellation_unknown` needs another cancellation attempt
or background recovery before the job can be retried. Finish or cancel the
active job before cancelling an older failed job for the same base.
`POST …/retention/jobs/:jobId/retry` resumes only unfinished items, using
the same review. Only whoever confirmed the job can retry it. For a person this
is the browser and every account that acts with all their rights, also after
the account that confirmed the job is gone. The job keeps the name of who
confirmed it, and from the retry on, the access and the limit of the new sign-in
count. Another current manager may inspect or cancel the job and confirm a new
one, but cannot retry it. Changed generations require a fresh review.

The confirmation and audit are saved before queue submission. Workers
recheck current principal standing, Manage, generation, record identity,
Holds and retention before each step. No saved grant authorizes later work.
For a service account, the account and the API key that confirmed the job must
still work, and the key must still allow Manage. Otherwise the job fails with
`DESTRUCTION_CONFIRMER_GONE`, and its message says who can go on. A job from
before every API key had its own account can fail this way once: retry it.
Queue failure is a durable `failed` result with `queue_unavailable`; retry
after the queue is available. The existing synchronous `/retention/destroy`
endpoint remains available while the screen is moved to jobs.

`done` covers exactly the confirmed targets. A row target removes only its trash row; a selected audit target clears only its specified images; a copy target removes only that obsolete copy. Unselected images, copies, attachments and externally exported files remain. No job result promises full content deletion across all storage.
