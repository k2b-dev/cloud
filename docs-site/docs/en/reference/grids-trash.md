---
title: Grids v2 trash contract
navTitle: Grids trash
section: Reference
order: 546
description: Recover deleted drafts and bases, and check holds before permanent deletion.
tags: [grids, sqlite, trash, retention]
updated: 2026-12-03
---

# Grids v2 trash contract

This is the agreed contract for the Grids v2 trash preview. The engine and
permission-aware services are being implemented; this page does not announce
available trash routes. Transfer and record UI modules consume these services.

## Delete and recover

Only drafts can enter the record trash. A finalized record remains immutable:
create a reversal or counter-entry instead. Deleting one returns a typed
`FINAL_RECORD` refusal with that explanation. A whole base can enter the trash
with its finalized records intact.

Ordinary reads, lists, search, counts, references, views and SQL see active
records and bases. Explicit trash reads require Read. Deleting and restoring
a draft require Write; deleting or restoring a base and every permanent delete
require Manage. Credential scopes and resource bindings still apply. The
request actor supplies audit stamps; the access subject supplies grants.

A deleted draft keeps its values, ID, deletion time, actor and revision in the
same SQLite file. Restore validates the current schema, rules and references.
A conflict leaves the draft in the trash. Delete and restore advance its
revision; a stale revision returns `RECORD_CHANGED` (409). A referenced active
record cannot be removed while a current reference still needs it.

A deleted base retains its grants and storage. Ordinary reads and writes are
blocked, and its exports are revoked. Restoring it uses its deletion UUID;
an old request cannot affect a later deletion. `restoreTrashedBase` is separate
from restoring a schema backup. Backup cleanup and orphan collection preserve
trash storage.

## Internal services for transfer and UI modules

The permission-aware record module exposes `getTrashedRecord`,
`listTrashedRecords`, `restoreRecord` and `purgeRecord`; `deleteRecord` moves a
draft to the trash. Record mutations carry the expected revision.

The base module exposes `getTrashedBase`, `listTrashedBases`,
`restoreTrashedBase` and `purgeBase`; `deleteBase` moves the base to the trash.
Restore and purge carry its deletion UUID. Trash pages use exclusive cursors,
100 entries by default and at most 1,000. Permission filtering precedes paging.

## Permanent deletion and holds

Permanent deletion requires the internal purge guard, current Manage access,
the expected revision or deletion UUID and a currently deleted object. An
active object cannot be purged. The guard checks base and record holds and
the applicable retention policy; no retention duration is invented here.
Holds return `PURGE_HELD` (409), unmet retention returns `RETENTION_ACTIVE`
(409), and an absent or unavailable guard returns
`PURGE_GUARD_UNAVAILABLE` (503). Failure leaves the trash entry intact.

The guard and hold mutations use the same PostgreSQL base-row lock. A hold
precheck outside that lock cannot authorize deletion. Base purge records its
durable intent before removing external storage; a failed removal stays
visible and can be retried. Hold mutations must reject a base whose purge has
already started.

Delete, restore and purge are distinguishable in history and use the existing
durable change delivery. A purge never releases a record ID for reuse. Exports
include trash; importing a snapshot must preserve its deleted state. Removing
one trash entry does not also erase old audit images or existing backups.
Retention must cover those separately; audit metadata remains.
