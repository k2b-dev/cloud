---
title: Grids events
navTitle: Grids events
section: Reference
order: 540
description: Record and base events of Grids, their data, ordering and delivery.
tags: [grids, events, records]
updated: 2026-12-08
---

# Grids events

Grids publishes an app event for every committed change to a record and for
whole-base changes. Every event names the base as both `subject` and `place`:
`{ "type": "grids.v2_base", "id": "<base UUID>" }`. Events contain no field
values; read current content through an authorized Grids request.

| Full event type | Version | When it is published | `data` |
| --- | --- | --- | --- |
| `grids.v2_record.saved` | 1 | A record was created or changed, or came back from the trash. | `table`, `record`, `revision`, `created`, `change`, optional `action` |
| `grids.v2_record.finalized` | 1 | A record became final. It follows the saved event of the same change. | `table`, `record`, `revision`, `change` |
| `grids.v2_record.deleted` | 1 | A record was deleted, moved to the trash or removed from it. | `table`, `record`, `change`, optional `action` |
| `grids.v2_base.restored` | 1 | A backup became the current state of the base. Reload the base. | `version` |
| `grids.v2_base.trash_changed` | 1 | The whole base entered or left the trash, or its removal started or completed. | `action` (`trash`, `restore`, `purge_started`, `purge`), `deletionId` |

`table` is the table's name and `record` its record ID. `change` increases per
base, also across restores. `action` on a record event names the trash
operation: `trash`, `restore` or `purge`. A restored record has
`created: false`. See the [trash contract](/en/docs/reference/grids-trash) for
these operations.

## When a change publishes nothing

Updating a draft with the values it already stores leaves its revision,
timestamps and history unchanged and publishes no event. This also applies to
an empty update. A subscriber that writes the same values back therefore does
not trigger itself again. Revision checks and the finalized-record lock still
apply; finalizing an unchanged draft remains a change. A failed write or
finalization publishes nothing.

## Order and delivery

The events come from the base's append-only change log, one event per logged
write, in the order of the log. Grids commits them to the platform outbox
before it moves the base's delivery position on. Each change keeps its event
ID: a delivery that repeats after a lost acknowledgement carries the same IDs
and adds no duplicates. Delivery is at least once, so deduplicate by event ID.
An event reports a change; by the time a subscriber reads the record, later
changes may have committed.

Before a restore switches the base, Grids delivers every pending change of the
state it replaces. The `grids.v2_base.restored` event follows those changes,
and writes to the restored base follow the event.

Cloud delivers these events only to subscriptions with current read access to
the base. See [App events](/en/docs/platform/app-events) for envelopes,
visibility, ordering, activation cutoffs and retries.

The old Grids' events, `grids.record.*`, `grids.records.changed`,
`grids.table.*` and `grids.base.*`, are no longer published.
