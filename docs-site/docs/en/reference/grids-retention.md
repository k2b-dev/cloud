---
title: Grids v2 retention groundwork
navTitle: Grids retention
section: Reference
order: 546
description: Understand the stored table policies and preservation holds before integrating destruction guards.
tags: [grids, retention, holds]
updated: 2026-12-03
---

# Grids v2 retention groundwork

Grids v2 stores table retention policies and preservation holds separately
from a base's SQLite file. This is groundwork for the engine integration:
there are no mounted retention HTTP routes, hold controls or destruction
jobs yet. Stored holds alone do not enforce protection on the existing
engine's delete, schema-change, backup-cleanup or restore paths. Enable those
controls only after every affected path uses the shared guards.

Table protection also requires a stable engine table identity. The current
UI table ID is a reusable table name, so it cannot safely bind retention or
holds across removal and recreation. This integration is blocked until the
engine provides a persistent table incarnation. Use a base-wide hold for
historical contents of removed tables once enforcement is integrated.

## Store one period per table

A table has one minimum period of 1–36,500 days. There is no default. An
absent policy or `minimumDays: null` means destruction must stay blocked.
Changing a policy requires its current revision; a stale revision returns
409. Disabling a policy keeps its revision, so an older request cannot
overwrite a later disable/re-enable cycle.

The engine integration must apply this single period to draft records from
their authoritative deletion time, historical audit images from the event
that superseded them, and backups from creation. A backup can qualify only
after every included table qualifies and no hold applies. Expiry only makes
contents selectable; an administrator must confirm the concrete destruction
selection. Audit IDs, times, actors, actions, tables and record IDs remain.

## Keep preservation history

A hold covers a base or one table. Holds have no automatic expiry. Creation
and release require Manage and a nonempty reason of at most 1,000 characters.
The caller supplies a UUID for repeatable creation. Replaying the same
creation returns that hold, including its released state; it never creates
a replacement or reactivates a released hold. Reusing the ID for a different
request returns 409. Release keeps the original actor, time and reason and
adds its own. Its history survives physical removal of the base or actors.

Read grants allow listing policies and holds. Manage is checked again after
locking the base for every change. Grants follow `accessSubject`; stamps
and audit identify `actor`, including delegated service accounts. Credential
scopes and resource binding still cap access.

## Integrate through the services

The internal `v2/retention.ts` services own validation and authorization.
Changes lock platform authority first, then `grids.v2_bases`, then their
dependent rows. Future purge and content-destruction guards must use the
same lock order and hold the base lock through their protected mutation.
Failure to evaluate a guard must refuse destruction.

Domain state, audit and the `v2.retention.changed` live invalidation commit
in one transaction. The invalidation carries no reasons or policy contents.
A broker outage leaves the durable outbox pending. A failed audit or outbox
write rolls back the domain change.

Lists default to 100 entries and accept at most 1,000. They return an opaque,
exclusive `next` cursor and read one extra entry to detect another page.
Policy pages sort by table identifier; hold pages sort by `(created_at, id)`.
Hold cursors retain Postgres timestamp precision, including microseconds,
and remain usable after the cursor hold is released. A table hold
list includes base-wide holds that also cover that table. Authorization and
filtering precede the page limit. Each authorized policy read or list uses
two Postgres statements; ordinary live delivery adds no SQL.

Existing Grids retention data is not copied into these v2 tables. Exported
SQLite files contain neither these policies nor holds, and importing a file
does not recreate protection held outside that file.
