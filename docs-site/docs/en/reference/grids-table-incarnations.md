---
title: Grids table incarnations
navTitle: Grids table incarnations
section: Reference
order: 548
description: Attribute table history to stable incarnations and inspect retention scopes.
tags: [grids, sqlite, retention]
updated: 2026-12-03
---

# Grids table incarnations

A table name identifies a route and a schema entry. It does not identify a
table across deletion and recreation. The engine assigns each incarnation a
UUID in its `grids_table_lifetimes` catalog. Removing a table closes that
incarnation; adding the same name creates a new UUID. Changing its label or
fields preserves its UUID. The UUID is engine metadata, not an editable field
in the schema request.

Backups, generation restoration and verified imports preserve the catalog.
Restoring an earlier generation restores its table identities; the replaced
generation keeps its own identities and history. Retention and Holds must key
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
auditTableIdentity(store, name, auditId): Promise<string | null>;
tableLifetimes(store, { after?, limit? }): Promise<TableLifetimePage>;
```

Audit ranges are inclusive. An active incarnation has no end. A removed
incarnation with no record history may have an empty range. Historical lookup
returns `null` for an unmapped audit entry. It uses the indexed table name and
audit range; each reader makes one store query. Catalog pages include removed
tables, default to 100 entries and allow at most 1000, with a UUID cursor.

Earlier preview files have no authoritative historical attribution. Opening
one installs the catalog behind a write fence and assigns identities for
future writes. Its provenance remains `complete: false`; the engine does not
guess which removed table owned an old image. Verified import preserves this
state and rejects overlapping ranges, ranges beyond the next audit ID,
missing catalogs with declared provenance, uncovered history declared
complete, and active tables that do not match the schema.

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

The inventory includes the current object, earlier generations and backups.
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
