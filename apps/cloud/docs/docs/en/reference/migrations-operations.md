---
title: Operations migrations
navTitle: Operations migrations
section: Reference
order: 1255
description: Apply the operations migrations required by the deployed release.
tags: [deprecations, migrations, compatibility]
updated: 2026-12-12
---

# Operations migrations

Continue from [Deprecations and migrations](/en/docs/reference/deprecations-and-migrations).

## Storage connection tests require bucket listing

Operator note: the connection test now also requires `s3:ListBucket`; before
upgrading, grant it alongside the object Put/Get/Delete rights described in
[Object store operations](/en/docs/operations/object-store).

## Application deployment moves to key files

This release replaces ordinary apps' shared infrastructure environment block
with an app key file and Core address. Core and Gateway retain infrastructure
values. Existing environment mode remains supported during the parallel
release; environment overrides also remain supported afterward.

Follow [Upgrade applications to app keys](/en/docs/operations/app-key-upgrade)
for settings checks, resumable enrollment, expected-app and replica checks,
file permissions and the three rollback boundaries. Use the Compose template
from that release. Do not remove legacy workload or OAuth credentials until
the verification steps pass. Removing those authentication paths is a later
breaking release, separate from this configuration migration.

## Apps, app credentials and Gateway › Apps are one Apps page

**Administration → Apps** now lists every app the registry, Core or an
[App status](/en/docs/platform/app-status) provider knows, with its state and
the one hint that needs attention. Search and **Problems** narrow the list. An
app opens beside the list with state, traffic, access, keys and events; a linked
value opens its view in the same place, with a back step to the app. The
address keeps the selection and the list's search and filter, for example
`/admin/apps?app=mail&view=keys&filter=problems`.

| Before | Now |
| --- | --- |
| `/admin/apps?app=<id>` | unchanged; opens the app |
| `/admin/app-credentials` | opens `/admin/apps` with a hint; tokens are under the app's **Keys → Tokens for host operation** |
| `/admin/observability/gateway` (Apps table) | opens `/admin/apps` with a hint |
| **Remove offline app** in the Gateway Apps table | **Remove from list …** in the app's detail under **More**, only for an app that is not running |
| `/admin/observability/gateway/routes` | unchanged; app IDs link to the app |

Operators: no migration is needed beyond Core's own. `cld admin app-credentials …`,
`cld admin apps keys …` and `DELETE /api/gateway/apps/<id>` keep working.
Update bookmarks in your own runbooks.

## Storage import

Import `storage` from `@k2b/cloud`. The former `@k2b/cloud/services` export
remains available for this release and is deprecated. Its behavior and saved
storage configuration are unchanged. See [Object store](/en/docs/platform/object-store).

## Observability infrastructure and settings are two records

**Administration → Observability** now shows Postgres, Valkey and NATS as one
**Infrastructure** record, and alerts, the health check and retention as one
**Settings** record. The pages run on UI v2 inside the administration sidebar,
where the area's sections stand one level in under Observability. The
infrastructure overview shows each backend in its own section; a backend that
answers slowly loads in its section without holding the others back. The old
addresses redirect with their query:

| Before | Now |
| --- | --- |
| `/admin/observability/postgres` | `/admin/observability/infrastructure/postgres` |
| `/admin/observability/valkey` | `/admin/observability/infrastructure/valkey` |
| `/admin/observability/nats` | `/admin/observability/infrastructure/nats` |
| `/admin/observability/nats/access` | `/admin/observability/infrastructure/nats-access` |
| `/admin/observability/alerts` | `/admin/observability/settings` |
| `/admin/observability/health-check` | `/admin/observability/settings/general` |
| `/admin/observability/retention` | `/admin/observability/settings/general` |
| `/admin/observability/settings/health-check` | `/admin/observability/settings/general` |
| `/admin/observability/settings/retention` | `/admin/observability/settings/general` |

List filters live in the address in the v2 form (`q=` for the search,
`sort=<field>.<direction>`); old filter parameters lead to the same list. An
alert opens beside the list at `/admin/observability/settings?webhook=<id>`,
and `?webhook=new` opens the form for a new one. The health check and the
retention of operational data share one form with one Save in the record's
second area, `/admin/observability/settings/general`. In the sidebar the record
is called **Alerts and retention**.

Operators: no migration is needed. Update bookmarks and links in your own
runbooks.

## Observability is one administration area with new addresses

**Administration → Observability** is now one area: the sidebar shows one
entry, and the area lists its sections in a first column. Gateway apps and
routes, NATS and Sync, alerts, the health check and retention are sections of
it. Several addresses changed; the old ones return `404` and do not redirect:

| Before | Now |
| --- | --- |
| `/admin/gateway`, `/admin/gateway/apps` | `/admin/observability/gateway` |
| `/admin/gateway/routes` | `/admin/observability/gateway/routes` |
| `/admin/observability/redis` | `/admin/observability/valkey` |
| `/admin/observability/notifications` | `/admin/observability/deliveries` |
| `/admin/observability/sync` | `/admin/observability/nats/sync` |
| `/admin/observability/data` | `/admin/observability/postgres` |

The health check schedule and the retention of logs and request data moved out
of dialogs into **Health check** (`/admin/observability/health-check`) and
**Retention** (`/admin/observability/retention`). A log entry opens beside the
list at `/admin/observability/logs?entry=<id>`.

Operators: no migration is needed. Update bookmarks and links in your own
runbooks. Applications can contribute links to the area with
`adminNav[].section: "observability"`; see
[Add administration pages](/en/docs/build/define-app#add-administration-pages).

## Grids writes live updates through the platform outbox

Grids writes its live updates through the platform outbox that Core's
migration creates, in the transaction that makes a change, so a committed
change can no longer miss open pages. Update Core before Grids: Grids does not
start until `events.outbox` exists. See
[Live updates](/en/docs/automation/live-updates).

Grids pages share one socket on `/api/grids/live` with three channels:
`records` follows the records of one table, `metadata` the structure and
access of one Base, and `runs` the runs of one workflow. The socket reads the
topic `cloud:live:grids` and checks, when it delivers an update, that the
reader may read the Base, by the same rules as the Grids API. A changed grant
and a deleted Base check the readers of the Base's tables, structure, and runs
at once. The socket accepts every credential the Grids API accepts, so pages
in the device app receive live updates too. A returning tab receives what it
missed instead of checking the Base structure again; the check every 30
seconds is gone.

`grids.enqueue_record_event()` keeps its signature. Besides the record event
that feeds record-event workflows and the change feed (`/changes`), it now
writes the live update of the table, and of every Combined table that shows a
changed field. The change feed, record-event triggers, and their workflow queue
are unchanged. A run update is written right after the workflow runtime has
stored the transition; one above 32 KiB makes open run details read the run
again.

A workflow action in a published Grids app no longer holds its status request
open until the run changes. The page asks for the status again after half a
second, then less often, at most every two seconds, as it already did when
live updates were unavailable.

The first Grids start after the update replaces
`grids.enqueue_record_event()`. Replicas of the previous version that still
run during a rolling update then write the live updates of record changes as
well, and the new replicas publish them; structure and run updates of an old
replica reach only tabs connected to it. A replica of the previous version
that starts during the rollout puts the previous function back, so new tabs
miss record updates until a new replica starts again. For one release,
`/api/grids/ws` closes the socket of a tab opened before the update with
`reload_required`; the tab shows that live updates stopped and offers a
reload.

Nothing writes the previous topics `grids:records`, `grids:metadata`, and
`grids:workflow-runs` anymore. Their streams keep their reservations of 1 GiB,
128 MiB, and 512 MiB until the next release removes them together with
`/api/grids/ws`; see
[Deployment requirements](/en/docs/operations/deployment-requirements).

If you roll Grids back, its start restores the previous function and live
updates work as before. Updates the new version wrote but did not publish yet
wait in `events.outbox` until Grids is updated again.

## Mail writes live updates through the platform outbox

This section describes the historical outbox transition. Its rolling-upgrade
and rollback behavior applies only before the later `principal_assignees`
schema boundary. For a current Mail upgrade, follow the
[Mail assignment cutover](/en/docs/operations/mail-assignee-cutover): stop
every old Mail process before migration. An older image refuses startup
afterward; recovery requires a fix-forward or coordinated restoration of the
pre-upgrade backup, not a binary-only rollback.

Mail writes its live updates through the platform outbox that Core's migration
creates, from the trigger on its activity log, so they are part of the
transaction that records a change. Update Core before Mail: Mail does not start
until `events.outbox` exists. See
[Live updates](/en/docs/automation/live-updates).

Mail pages follow a mailbox on `/api/mail/live` with the channel `mailbox`,
which reads the topic `cloud:live:mail` and checks the reader's access when it
delivers an update. The mailbox view, the composer, and the mailing list dialog
of a page share one socket instead of opening one each, and a returning tab
receives what it missed instead of loading the view again. The socket accepts
every credential the Mail API accepts, so pages in the device app receive live
updates too.

During that historical outbox transition, the first Mail start replaces `mail.enqueue_live_invalidation()`
and drops `mail.live_invalidation_outbox`. The function keeps its signature, so
replicas of the previous version that still run during a rolling update write
their changes to the platform outbox as well, and the new replicas publish them.
A tab connected to a previous replica receives no updates until that replica
stops; for one release, `/api/mail/ws` then closes its socket with
`login_required`. A mailbox view reloads once. A compose page opened on its own
before the update receives no live updates until it is reloaded; its draft
lease still protects the draft. Previous replicas log
`Outbox reconcile failed` until they stop, because their table is gone.

Nothing writes the previous topic, `mail:invalidations`, anymore. Its events
expire after 24 hours, but its stream keeps its 1 GiB reservation until the
next release removes it together with `/api/mail/ws`; see
[Deployment requirements](/en/docs/operations/deployment-requirements).

Before the assignment cutover, rolling back that outbox release leaves its pages without live
updates until Mail is updated again, because the database keeps the new
function. Reloading a page shows the current state. The updates written
meanwhile wait in `events.outbox` and are published by the next Mail start.

## Spaces writes live updates through the platform outbox

Spaces writes its live updates in the transaction that makes the change,
through the platform outbox that Core's migration creates, so a change can no
longer commit without reaching open pages. Update Core before Spaces: Spaces
does not start until `events.outbox` exists. See
[Live updates](/en/docs/automation/live-updates).

Spaces pages follow a Space on `/api/spaces/live` with the channel `space`,
which reads the topic `cloud:live:spaces` and checks the reader's access when
it delivers an update. For one release, `/api/spaces/ws` answers tabs that were
open during the upgrade with a request to load the page again; such a tab
reloads once. While replicas of both versions run, a change handled by an older
replica reaches a new tab only after its next reload, and a tab whose page and
socket come from replicas of different versions can reload and then show "Live
updates are unavailable right now" until the rollout finishes; reloading the
page after the rollout restores live updates. Nothing writes the
previous topic, `cloud:spaces:events:items`, anymore. Its events expire after
24 hours, but its stream keeps its 1 GiB reservation until the next release
removes it together with `/api/spaces/ws`; see
[Deployment requirements](/en/docs/operations/deployment-requirements).

## Contacts writes live updates through the platform outbox

Contacts writes its live updates in the transaction that makes the change,
through the platform outbox that Core's migration creates. Update Core before
Contacts: Contacts does not start until `events.outbox` exists. See
[Live updates](/en/docs/automation/live-updates).

The Contacts socket reads the topic `cloud:live:contacts`. With one Contacts
replica, tabs that are open during the upgrade reload once. While replicas of
both versions run, a change handled by an older replica reaches a new tab only
after its next reload, and a tab whose page and socket come from replicas of
different versions can reload and then show "Live updates stopped" until the
rollout finishes; reloading the page after the rollout restores live updates.
Nothing writes the previous topic, `cloud:contacts:events:changes`, anymore.
Its events expire after 24 hours, but its stream keeps its 1 GiB reservation
until a later release removes it; see
[Deployment requirements](/en/docs/operations/deployment-requirements).

A moved contact now arrives as a deletion in its source book and a creation in
its target book, so a reader of one book does not learn the other. Another tab
that shows the moved contact closes its details instead of following it.

## Live updates are served by routes(); subscribe() is removed

`defineLive()` from `@k2b/cloud/events` returns `routes(channels)`, the
application's live socket, instead of the interim `subscribe()`. Declare a
channel for each kind of subscription, mount `routes(channels)` at
`/api/<application ID>/live`, and subscribe from the browser with
`liveConnection()` from `@k2b/cloud/browser/live`. Remove the socket that
read `subscribe()`. See [Live updates](/en/docs/automation/live-updates) and
[Realtime UI](/en/docs/frontend/realtime-ui).

Contacts moved to `/api/contacts/live` with the channels `book` and `all`. For
one release, `/api/contacts/ws` answers tabs that were open during the upgrade
with a request to load the page again; such a tab reloads once. The next
release removes it.

## Production configuration cleanup

Built-in images use production mode and port 3000. Remove runtime `APP_ID`
and `PORT` overrides; application identity comes from its declaration. Build
and development scripts still accept `APP_ID` to select an application.

FreeIPA no longer imports environment configuration. Configure the `freeipa.*`
settings, including group rules, in administration. Remove Cloud-side
`FREEIPA_*`, `GROUPS_*`, `FILEGATE_URL` and `FILEGATE_TOKEN` bootstrap inputs. Filegate's own server configuration remains separate.

Grids query limits moved to `grids.query_pool_size`, `grids.query_concurrency`,
`grids.query_queue_limit` and `grids.query_queue_timeout_ms` on its admin page.
Remove the corresponding `GRIDS_QUERY_*` environment variables. Restart all
Grids instances after saving these settings.

Mail's unreleased Google/Microsoft managed OAuth integration has been removed:
provider environment variables, `mail.oauth.*` settings, browser callbacks,
automatic token refresh and reconnect flows are no longer available. Users
create IMAP/SMTP connections with a password, app password or manually supplied
access token. Manual access tokens are not renewed automatically. No migration
of old alpha managed OAuth connections is provided; use a fresh Mail schema.
The Cloud OAuth application and its client integrations are unchanged.

Mail's alpha migration chain (versions 1 to 126) was collapsed into a single
baseline schema. Mail has never been deployed, so no upgrade path exists: a
development database that still holds the old versions is refused at startup and
is reset with `DROP SCHEMA mail CASCADE;`.

Pulse is included in production Compose and the release image set. Fresh Core
installations use an explicitly supplied temporary `ADMIN_LOGIN_TOKEN` for
first access; see [Deployment requirements](/en/docs/operations/deployment-requirements).

## Server helpers

| Old | Current |
| --- | --- |
| `validator` | `v` |
| untyped `apiClient` | `api.create<TApi>()` |

`validator` is an alias. Replace the import and keep the existing schema.

The old `apiClient` is untyped. Export the final Hono router type, then create a
typed browser client with the real base URL.

See [Browser clients](/en/docs/frontend/browser-clients-and-mutations).

## Notification email uses outgoing mail

Notification email and batches now appear in the outgoing-mail send log as app
`core`. Configure a default sender profile and keep Core's outgoing-mail runtime
running. Notification batches follow that profile's pace; set it to the
provider's limit. The old direct-SMTP notification path has been removed.

Temporary SMTP failures keep email pending while outgoing mail retries it.
Recommended fallback channels activate only after a terminal mail failure,
which can take up to the 24-hour delivery deadline. They stay deferred during
SMTP retries to avoid delivering through both channels if SMTP recovers.

The migration adds outgoing-mail IDs to deliveries, batch recipients, and legacy
message rows, plus send generations for legacy messages. Recovery updates legacy
history when accepted mail settles; resending in-flight mail reuses it.
Existing notification history remains intact. See
[Outgoing mail operations](/en/docs/operations/outgoing-mail).

## Notification delivery upgrade

When replacing the queue-based notification runtime, stop old application
instances before starting the new version. Preserve notification tables:
startup recovery resumes accepted pending deliveries and scheduled retries.
The job-based runtime does not consume old queues. Remove their transport
resources only after verifying delivery recovery.

## Notifications

The email-only `notifications.send(params)` overload and
`notifications.sendToUser()` are deprecated.

Declare a typed notification in `defineApp({ notifications })`, then send the
bound definition:

```ts
await notifications.send(app.notifications.stockLow, {
  recipient: { userId },
  data: { itemId, itemName, remaining },
  idempotencyKey: `stock-low:${itemId}:${thresholdVersion}`,
});
```

This adds runtime validation, recipient policy, channel selection, and delivery
history.

See [Notifications](/en/docs/platform/notifications).
