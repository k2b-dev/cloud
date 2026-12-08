---
title: Schedulers
navTitle: Schedulers
section: Automation
order: 630
description: Run recurring work without coupling it to HTTP requests.
tags: [scheduler, cron, sync]
updated: 2026-12-03
---

# Schedulers

Use a scheduler for recurring work shared by application instances. Sync stores
schedules in NATS JetStream. The broker produces ticks while application
processes are offline; workers process retained ticks after startup. Every
instance should register the same schedule definitions and callbacks.

## Register a schedule

```ts
import { lazySync } from "@k2b/cloud";

const inventoryScheduler = lazySync((sync) => sync.scheduler({
  id: "inventory",
  delivery: { maxAttempts: 4, backoffMs: [5_000, 20_000, 60_000] },
}));

await inventoryScheduler().create({
  id: "cleanup",
  cron: "0 * * * *",
  timezone: "UTC",
  misfire: "latest",
  process: async (context) => {
    await deleteExpiredImports(context.slot);
  },
});
const worker = await inventoryScheduler().process();

// During shutdown, before releasing handler dependencies:
worker.stop();
await worker.drain();
```

Register and start workers during application lifecycle startup.
`create()` is idempotent by schedule ID and updates changed definitions. New
schedules created after `process()` starts are served too.

`cron` uses five fields. `timezone` is an IANA zone and defaults to UTC.
`misfire: "latest"` runs only the newest retained missed slot; `"all"` processes
all retained slots. Retention still bounds how far downtime can be recovered.

## Use the run context

| Field | Meaning |
| --- | --- |
| `scheduleId` | Registered schedule |
| `runId` | Run identity |
| `slot` | Cron slot as a `Date` |
| `runNumber` | Persistent increasing run number |
| `attempt` | Delivery attempt, including the first |
| `trigger` | `schedule` or `manual` |
| `signal`, `heartbeat()` | Cancellation and lease renewal |

Use the slot as occurrence identity; using current time changes the meaning of
a delayed run. A thrown error retries according to scheduler-wide `delivery`;
after `maxAttempts`, the slot fails. Schedules execute serially per schedule.
Keep handlers idempotent because a crash can repeat a slot.

For independent per-item retries, submit [jobs](/en/docs/automation/jobs-and-queues#run-a-job).
Schedule handlers do not support job continuations; perform bounded loops with
heartbeats or dispatch jobs.

## Delete and recreate a schedule

Await `scheduler.delete({ id })`. Sync 7.2.0 cleans retained ticks, manual runs,
run state and the consumer even when the definition is already missing. Its
boolean reports only whether the definition existed. Cleanup failures reject,
including `STREAM.PURGE` and `CONSUMER.DELETE` failures that 7.1.1 swallowed;
retain the exact ID and retry deletion while removal is still intended. A fresh
`list()` can omit the definition after a partially successful deletion.

A create overtaken by deletion, or a delete overtaken by an update, can reject
`ConflictError`. Recheck the application's current desired state before retrying.
A failed or timed-out create can leave a broker clock: retry creation if still
wanted, otherwise delete the same ID. Broker failures and lifecycle conflicts
must not select a fallback cron expression. Use `isScheduleConfigurationError`
from `@k2b/cloud/services` when offering a fallback: it recognizes Sync validation
errors and NATS error `10189` (invalid schedule pattern). Other API errors propagate.
At a configuration-error boundary, pass the schedule as its second argument to
also recognize Sync's rejection of that time zone. Unrelated `RangeError`s
still propagate.

A replica retaining a failed deletion ID can race another replica that recreates
the schedule, deleting the new definition before its next reconciliation pass.
Coordinate same-ID recreation across replicas when that interruption is unacceptable.

Deletion lets running handlers finish. They can write history after cleanup and
overlap a recreated schedule. Drain workers on every replica first when the new
schedule needs empty history. Concurrent cleanup and recovery can redeliver work
or reset a pause; keep handlers idempotent and reapply pause after lifecycle
changes. Consumer resets restart delivery-attempt counts. A `runNow()` racing
deletion can be accepted and removed without executing, or execute after
recreation. Serialize these operations when every accepted run must execute.
Deletion preserves the 120-second request-ID deduplication window.

Worker `drain()` also waits for reserved fetch, provisioning and cleanup work,
even with no active user handler. A stalled broker request can take `timeoutMs`
plus a one-second settling period. Process `sync.drain()` can return
`{ timedOut: true, aborted: 0 }`; zero aborted handlers does not prove that drain
finished within its budget. Await drain before closing its NATS connection or
handler dependencies. See the [operator upgrade steps](/en/docs/operations/nats-operations#upgrade-to-sync-720).

## Register workflow schedule triggers

Published workflow activations are durable records. The process-local scheduler
handlers must be restored from them after every start:

```ts
import {
  createWorkflowScheduleRegistration,
  reconcileWorkflowSchedules,
} from "@k2b/cloud/workflows/runtime";

const desired = activations.map((activation) =>
  createWorkflowScheduleRegistration({
    namespace: "inventory",
    workflowId: activation.workflowId,
    triggerId: activation.triggerKey,
    revision: String(activation.revision),
    cron: activation.cron,
    timezone: activation.timezone,
  }),
);

await reconcileWorkflowSchedules({
  desired,
  current: await loadRegisteredWorkflowSchedules(),
  port: {
    create: registerWithScheduler,
    update: (_current, next) => registerWithScheduler(next),
    register: registerWithScheduler,
    remove: removeFromScheduler,
  },
});
```

The registration ID stays stable across workflow revisions. A changed revision,
cron expression, or timezone becomes an update. Missing desired registrations
are removed.

`register` also runs for unchanged entries. Use it to restore the callback held
by the current application process.

When a slot fires, emit the workflow event with a deterministic key:

```ts
import {
  workflowScheduleSlotKey,
} from "@k2b/cloud/workflows/runtime";
import {
  emitWorkflowEvent,
} from "@k2b/cloud/workflows/store";

const slot = context.slot.toISOString();

await emitWorkflowEvent({
  appId: "inventory",
  scopeId: warehouseId,
  type: "inventory.schedule",
  targetWorkflowId: registration.workflowId,
  occurredAt: new Date(slot),
  dedupeKey: workflowScheduleSlotKey(registration.id, slot),
});
```

The slot key prevents a redelivery from starting the same workflow twice.
See [Start workflow runs](/en/docs/automation/emit-events-and-start-runs) for
event fields and dispatch behavior.

## Trigger and inspect a run

`runNow({ id, requestId })` durably accepts a manual run without moving the next
cron slot and returns `{ runId }`. Supply a stable request ID to deduplicate
repeated requests. Use `awaitRun({ id, runId, timeoutMs })` when the caller needs
completion rather than acceptance.

`get()` and `list()` retain stored definitions whose cron or time zone cannot
be evaluated. Their `nextRunAt` is absent and `configurationError` explains
why; otherwise `nextRunAt` is a `Date`. Correct the definition with `create()`
using the same ID, or remove it with `delete()`. Handle the missing date when
formatting or sorting inspection results. Cloud's fleet API keeps the existing
`schedules` rows and their string `nextRunAt` unchanged; definitions without a
next run appear in the additional `invalidSchedules` collection as
`SyncScheduleProblemView` entries. Both view types are exported from
`@k2b/cloud/services`.

Weekday ranges must ascend. For Friday through Monday, use the explicit list
`5,6,0,1` instead of `5-1`. Cloud rejects descending ranges before saving a
schedule, including administrator cron settings, with a message naming the
range and the list alternative. Stored cron settings and Gustav alarms are
normalized to explicit lists during the upgrade; see the
[Sync upgrade steps](/en/docs/operations/nats-operations#upgrade-to-sync-730).
The Code checker gives a localized range diagnostic. Activity timelines skip
invalid stored schedule entrypoints and still show other activity.

`handlerAvailable` describes whether this process has the callback.
It does not describe whether another process can execute the schedule. Cloud
discovers scheduler controls automatically through `sync.controls()` for fleet
inspection. The control view combines handler availability across local handles
of the same scheduler without merging their workers or callbacks. No manual
registration or separate scheduler client is needed.

The lifecycle administration health endpoint reports local worker state:
`started`, `registered`, `active`, and `capacity`. It is not a fleet-wide success
count. Use [Tracing](/en/docs/platform/tracing) and application audit records to
inspect outcomes. Handler summaries must be written explicitly; Sync observer
events do not include handler return values.
