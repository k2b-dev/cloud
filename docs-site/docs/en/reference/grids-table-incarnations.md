---
title: Grids table incarnations
navTitle: Grids table incarnations
section: Reference
order: 548
description: Attribute table history to stable incarnations and inspect retention scopes.
tags: [grids, sqlite, retention]
updated: 2026-12-05
---

# Grids table incarnations

A table name identifies a route and a schema entry. It does not identify a
table across deletion and recreation. The engine assigns each incarnation a
UUID in its `grids_table_lifetimes` catalog. Removing a table closes that
incarnation; adding the same name creates a new UUID. Changing its label or
fields preserves its UUID. The UUID is engine metadata, not an editable field
in the schema request. A schema trigger requires the active catalog names
to match the new schema in the same transaction. During a rolling deployment,
an older replica that adds or removes a table without updating the catalog
is refused with `table_identity`; no schema or data changes commit. Schema
changes through the current service hold the base lock.

Backups, generation restoration and checked uploads preserve the catalog's
identities. An uploaded import always has `complete: false`, even if its file
claims complete provenance: an upload cannot establish its historical origin
or authorize destruction. Restore paths from the base's own backups preserve
their existing provenance.

A UUID identifies an incarnation within its generation line. Restoring an
earlier generation can reactivate a previously closed UUID; the replaced
generation keeps its own identities and history. Only the current catalog,
read under the base lock, determines the active identity. Retention and Holds must key
tables by base ID and incarnation UUID. They must not inherit a removed
table's policy from its name.

## Read the catalog

These internal engine functions accept an already authorized base store:

```ts
type TableLifetime = {
  id: string;
  name: string;
  firstAuditId: number;
  lastAuditId: number | null;
};
type TableLifetimePage = {
  complete: boolean;
  entries: TableLifetime[];
  next: string | null;
};

activeTableIdentity(store, name): Promise<string>;
activeTableIdentities(store, names): Promise<Map<string, string>>;
auditTableIdentity(store, name, auditId): Promise<string | null>;
tableLifetimes(store, { after?, limit? }): Promise<TableLifetimePage>;
```

Audit ranges are inclusive. An active incarnation has no end. A removed
incarnation with no record history may have an empty range. Historical lookup
returns `null` for an unmapped audit entry. It uses the indexed table name and
audit range; each reader makes one store query. Catalog pages include removed
tables, default to 100 entries and allow at most 1000, with a UUID cursor.
The batch identity reader accepts at most 1000 table names and refuses the
scope if any requested name has no active incarnation.

Earlier preview files have no authoritative historical attribution. Opening
one installs the catalog behind a write fence and assigns identities for
future writes. Its provenance remains `complete: false`; the engine does not
guess which removed table owned an old image. Verified import preserves this
state and rejects overlapping ranges, ranges beyond the next audit ID,
missing catalogs with declared provenance, uncovered history declared
complete, and active tables that do not match the schema.

Opening also resumes a remaining identity, trash or file installation marker,
even when another opener already committed the installed version. A crash
after a stale opener re-established the write fence therefore recovers on
the next open without replacing existing identities.

## Inspect retained audit images

`auditImageInventory(store, { after?, throughAuditId?, binding?, limit? })` in
`engine/audit-images.ts` reads audit metadata from an already authorized
store under the service's base lock. It returns image-presence flags, audit
and record IDs, the event's timestamp and operation, and its table-incarnation
UUID. An unassigned incarnation is `null`; the reader does not borrow the
identity of a newer table with the same name. Entries are meaningful only
together with the store object (the base identity and `tableId`); imported
copies retain UUIDs, so destruction must never key on `tableId` alone.
Image contents are not loaded. An image may contain a full record or only
the fields recorded by a type-change migration.

The first page captures `throughAuditId` and a `binding` for the store object,
audit floor and latest migration version, read in the same statement. Pass
both values and the returned exclusive `next` audit-ID cursor to subsequent
pages. Any schema change, restore or regeneration invalidates the cursor;
start again. An old cursor stays invalid even when the new generation's audit
head has advanced past the old one. A mismatched binding, missing continuation
binding or unavailable audit head is refused with `range`.

Each page uses one store query, defaults to 100 events and permits at most
1000, following the platform pagination cap. An empty page retains the
captured head, binding and provenance.

An entry's `successor` identifies the next event for that record in the same
incarnation, within the captured head. It is `null` when no such event exists
or the incarnation is unknown. Deletion, restoration and row-purge events
remain in this sequence, including metadata-only entries. A terminal event
of a removed table does not acquire a successor from a recreated table.

`complete` is false for partial catalog provenance or an unattributed entry
on the returned page. A true value establishes attribution for that page;
it grants no destruction authority. The inventory does not check retention
periods, holds or confirmation, erase images, or establish that a backup can
be restored after erasure. Removing a draft from trash continues to preserve
its audit images.

## Inspect a purge scope

The permission-aware trash services call their installed guard while holding
the PostgreSQL base-row lock. A record target includes `tableId`, `recordId`,
the checked `revision`, and the complete `deletion` stamp. A base-purge target
includes the checked base `deletion` stamp and a paginated `contents` reader.
Backup restore and cleanup also provide `contents`.

```ts
type ContentObject = {
  object: string;
  createdAt: string | null;
  complete: boolean;
  tables: (page?: { after?: string; limit?: number }) =>
    Promise<TableLifetimePage>;
};
type ContentObjectPage = { entries: ContentObject[]; next: string | null };
```

For base purge and restore, the inventory includes the current object,
earlier generations and backups. Backup cleanup exposes only its exact
bounded removal selection, preserving the same pagination shape.
Its pages default to 100 objects and allow at most 1000. Each object exposes
all recorded table incarnations, including removed tables and their audit
images. Files conservatively belong to all tables in that object. The
original object's creation time comes from the directory; new copies and
imports receive their own creation stamp, bound to that object's name. A
copied source stamp cannot establish a destination's age. A missing or
mismatched binding returns `createdAt: null`; import discards source stamps
before installation.

The guard must consume the scope while its transaction holds the lock; it
must not save the reader for later use. One deadline spans all object pages
and their table readers: the existing 30-second storage budget, or the shared
five-second budget for backup cleanup. An incomplete catalog can omit earlier
incarnations and images; its entries do not establish that omitted contents
are absent. `complete` describes provenance, not completion of paging: consume
all pages through `next: null`. Missing provenance, unknown creation time,
or a failed inventory read cannot authorize destruction. This inventory
is the input to retention decisions; it does not itself erase audit images
or implement retention jobs. The [trash contract](./grids-trash.md) describes
permissions, guard installation and retry behavior.

## References in the side panel

The workspace is a `grids.base`. An open table uses `grids.base-table`
with `<base UUID>:<table UUID>`. A saved record adds its number to that
ID and uses `grids.base-record`. The record comes first in the panel's
`open` list, followed by its table. A new unsaved row shares just its table.

`base-table.read` and `base-record.read` check the current grant and
table incarnation. They resolve the coordinates for `record.read` without
returning cell values. References to removed tables stay unavailable when
the same name is reused. The old `grids.table` and `grids.record` types
remain retired.
