---
title: Verify deployment readiness
navTitle: Verify deployment readiness
section: Operations
order: 1132
description: Verify application readiness and complete feature-specific upgrade checks.
tags: [deployment, dependencies, infrastructure, configuration, bootstrap]
updated: 2026-12-30
---

# Verify deployment readiness

Continue from [Deployment requirements](/en/docs/operations/deployment-requirements).

## Verify readiness and upgrades

Upgrade all Core replicas before Assistant and other apps that render the
shared Code page. The page requests up to 20 calls per
[`core.code.run.read` request](/en/docs/platform/code-data-model#read-through-core-queries).
Older Core replicas reject the new `limit` field. Older pages continue to
receive one call per request from the updated Core.

Resource readers may now return optional localized `context` and `status`
presentation strings. Upgrade Core and capability consumers before provider
apps start returning them: older strict reference schemas may reject the new
fields. Core adds nullable columns to its existing Assistant reference index
through its normal startup migration; no operator configuration is needed.
See [result references](/en/docs/platform/capabilities).

Universal Search result metadata may now carry a `format` for dates. Upgrade
Core before the apps: Core accepts the search of apps built by earlier
releases, but an earlier Core leaves out the search of an app built by this
release until Core is upgraded. See [Search](/en/docs/platform/search).

During the rollout to this release, and during a rollback to the previous
version, replicas of the previous version write no liveness key. While they
run, a replica that stops can still delete the shared registry entry once, and
surviving replicas restore it within 60 seconds. During a rollback, replicas of
this release also replace the previous version's entry with their own on their
next refresh until they stop. No configuration or rollout order is required.

Check `/_cloud/ready` on each service's **private** origin, then check gateway
registration and request an owned route through the public origin. The gateway's
own readiness response is not aggregate readiness for all applications.
Inspect `/admin/apps` and `/admin/observability` when Gateway operations
is installed. Missing optional providers may leave the process ready while
individual features remain unavailable.

For existing installations, review
[Deprecations and migrations](/en/docs/reference/deprecations-and-migrations)
before changing replicas. Use the coordinated identity cutover where required;
do not infer rolling-upgrade safety from a healthy old container. Mail's current
unreleased-alpha schema targets fresh installations, not automatic migration of
old alpha automation credentials.

Use [Build and deploy](/en/docs/operations/build-and-deploy) for immutable image
sets and preflight, [Scaling and shutdown](/en/docs/operations/scaling-and-shutdown)
for lifecycle behavior, and [Troubleshooting](/en/docs/operations/troubleshooting)
for failed routes or dependencies. Plan rollback against both schema and key
compatibility; replacing an image does not restore migrated data.

### Start replicas of one application together

Replicas of one application can now boot together without setup races causing
restarts. A starting replica waits while another runs setup, so its boot time
grows by the other replica's setup time. A replica that crashes or is stopped
during setup delays the others by at most about 60 seconds while its NATS lease
expires.

During the rollout to this release, a replica of the previous version takes no
setup lock. Restart old and new replicas of one app one at a time until all
run this release. Keep Core first: it creates the shared schemas and the
installation-wide `pgcrypto` extension other applications need. Updated app
migrations no longer create that extension independently.

Pulse base responses include `memberCount`, the number of configured person,
group and agent grants with access. The sidebar reads this authorized base
metadata; group sizes and general-access rules are not expanded into a people
count.

### Pulse agent telemetry actions

Pulse adds `base.create`, `base.clear_data`, `base.delete`, and `ingest.write`
to its capability catalog. The existing base creation policy and base grants
apply. Creation and ingest support remembered approval; clearing and deletion
ask every time. Source creation and update keep their existing approval rules.
The schema update records the creating access subject on new sources. Existing
source tokens and API writes continue working; sources without a recorded
creator need a new source for `ingest.write`. No data backfill is required.
Website collectors keep tokens in their backend secret store and send through
the existing HTTP ingest endpoint. See [Pulse](/en/apps/pulse/automation#track-a-website-from-its-backend).

### Prepare Pulse's new data store

This update deletes all existing Pulse data without confirmation: bases,
members, sources, source tokens, measurements, dashboards, and saved queries.
Read [Pulse requires ClickHouse and starts empty](/en/docs/reference/deprecations-and-migrations#pulse-requires-clickhouse-and-starts-empty)
for the preparation steps, removed commands, and lack of an old-measurement
export path. Stop old Pulse replicas before starting the new image.

Provide and [connect ClickHouse](/en/docs/operations/deployment-requirements#provide-clickhouse-for-pulse) before resuming
collection. A fresh or reset installation creates no Postgres extension.
Measurements live in each base's ClickHouse database; Postgres keeps control
data and write reservations. Later starts preserve the new data.

### Draft messages through the messageDrafts role

The additive `messageDrafts` declaration lets applications offer message
drafts through their capability manifests. Mail offers it with the new
`message-draft.senders` Query and `message-draft.create` Action. Upgrade Core
before Mail: an older Core does not know the declaration and drops it without a
log. Mail's other capabilities stay available, but no application finds a
message-draft provider until Core is upgraded. Applications without the
declaration keep their manifest hashes. Existing Mail capabilities, their
permissions, and their schemas do not change. No new service, configuration,
or permission is needed. See [Message drafts](/en/docs/platform/message-drafts).

### Discover calendar sources

The additive `calendarSource` declaration lets applications offer calendars
through their existing capability manifests. Upgrade Core and the consumer's
`@k2b/cloud` package before expecting discovery. Older readers ignore the new
declaration; applications without it retain their existing manifest hashes.
An unreadable declaration is ignored as a whole while its other capabilities
remain available. Incompatible live sources produce one registry log per
manifest. See [Calendar sources](/en/docs/platform/calendar-sources).

Spaces adds read-only `calendar.list` and `calendar.events` Queries and
`GET /api/spaces/calendar/sources` and `GET /api/spaces/calendar/events` for
unbound user-backed callers, and the read-only page `/app/spaces/calendar`
(**Calendar** in the Spaces sidebar), which shows every source a person can
read. The existing Space iCal link and `event.agenda` remain available. No new service, configuration, or subscription is
needed. Verify source discovery and one authorized event read after upgrading;
a healthy container alone does not prove that the caller can read a calendar.
The aggregate reader has a 42-day view range, 100-calendar selection,
60-call/six-concurrent-call budget, 4 MiB page budget, and caller deadline.

Spaces builds two additional per-Space due-date indexes in the background
after migration. Startup and calendar reads continue while they build;
reads can take longer until the indexes are ready. Verify a busy week's
entries on every day after upgrading. The first HTML carries the days in
view and their display fields; opening an entry loads its details.
An incomplete-calendar warning remains after a successful detail read;
use **Try again** to reload the calendar.

### Enable Code access to Spaces

Deploy Spaces with matching platform and Core versions that support
[normal Code sharing](/en/docs/platform/capabilities#code-access-at-the-target).
Spaces uses its existing access tables and live outbox. Verify View and Edit
shares on a disposable Space, ordinary revocation, and refusal at another Space
shared with all signed-in users. Code activation grants no target rights. See
[Code activation recovery](/en/docs/operations/code-activation) for the journal
migration and rollout constraints.

### Upgrade Spaces task writes

Spaces creates `spaces.item_create_requests` on startup for actor-scoped,
24-hour create receipts. Task creation, its receipt and outbox commit together.
The Spaces lifecycle starts an hourly NATS scheduler that removes expired
receipts in bounded batches and drains on shutdown.
Ship the matching server, browser and CLI assets together so new callers can
use assignment deltas, title preconditions and retry keys. No configuration or
new service is required. Verify one title conflict and one keyed create replay
after upgrading. See [Spaces task writes](/en/docs/reference/spaces-task-mutations)
for request fields, error codes and the retry window.

### Upgrade Spaces task deadlines

Spaces adds the nullable `spaces.items.deadline_date` DATE column and the `items_deadline_one_kind` check on startup. The check permits at most one of `deadline` and `deadline_date`. Existing timestamp deadlines remain timed; there is no backfill. API and capability consumers, such as scripts, agents and integrations, must accept `deadline` as either `YYYY-MM-DD` or an ISO instant and can use `deadlineAllDay` to distinguish them. Deploy the updated Spaces server and its matching browser and CLI assets together. Verify a date-only deadline, a timed deadline, and switching between them after the upgrade.

### Upgrade Spaces item templates

Spaces adds a nullable `spaces.item_templates.icon` column on startup. Its check
accepts Tabler classes such as `ti ti-report`, up to 80 characters. Existing
templates use the default icon for their kind. Template creation, updates, and
deletion now require Space write access, including agent credentials with write
scope. Readers can still list and read templates. No configuration is needed.
After upgrading, verify that a writer can create, edit, and delete a template
and that a reader cannot.

### Upgrade Spaces user claims and assignments

Spaces now assigns a person when they claim a task. On each start, an
idempotent backfill adds missing assignee rows for active user claims. It skips
claims whose user was deleted and service-account claims. No configuration is
required. The backfill logs only when it adds rows.

Assignee replacements that remove an active user claim holder now return
`409` unless the caller supplies that holder's `claimId`, with `force` when
acting for someone else. CLI and capability callers must release first.
Releasing your own claim keeps your assignment; forcibly releasing another
person's claim removes their assignment. See
[Implementation tasks and agent handoffs](/en/apps/spaces/automation#implementation-tasks-and-agent-handoffs).

### Upgrade Mail to several assignees

This Mail release lets a conversation have several assignees and adds mailbox
grants that cover only assigned conversations. It needs no configuration
change. Its first start creates `mail.conversation_assignees`, copies every
existing assignment into it once, and creates `mail.mailbox_assigned_access`.
Platform administrators now need a mailbox grant like everyone else: an
incoming automation authorized by an administrator without one pauses its
Spaces authorization on its next run until that person has a grant with Write
access and authorizes it again.
From then on the new table is the only source of assignments; Mail keeps the
previous column `mail.conversations.assignee_user_id` at the earliest
assignee so that an older image still shows one of them.

Roll the Mail replicas over in one go. A replica of the previous version still
reads and changes only that column, so an assignment it changes after the copy
does not reach the new version, and it treats people with assigned-only access
as having no access. Open Mail tabs from before the update cannot assign until
they are reloaded. Third-party applications and saved workflows that use the
single assignee fields need the changes in
[Deprecations and migrations](/en/docs/reference/deprecations-and-migrations#mail-conversations-have-several-assignees).

Rolling Mail back keeps the new tables. The previous version then shows only
the earliest assignee and denies people with assigned-only access; assignments
it changes are lost when Mail is updated again. After the rollout, assign two
people to a test conversation and check that
`cld --json mail show <conversation-id>` lists both.

### Mail attachment thumbnails

Mail's list shows small thumbnails of image attachments. Its thumbnail endpoint
uses the isolated Linux image workers that the shared build adds to the Mail
image, two at once per process, with up to 64 requests waiting; beyond that it
answers 503 and the list shows a quiet image icon instead. Sources are limited to 25 MiB and
responses to 96×96 pixels and 48 KiB. Access is checked before reading and again
before returning the image. Browsers revalidate each thumbnail, so a revoked
access is never served from their cache. No setting, service, or migration is
required.

### Mail draft signatures

Mail adds the column `mail.drafts.signature_template_id` on its next start. No
configuration change is needed. Drafts keep their signature in that column
instead of in the editable text; see
[Deprecations and migrations](/en/docs/reference/deprecations-and-migrations#mail-drafts-keep-the-signature-outside-the-body).

Roll the Mail replicas over in one go. A replica of the previous version does
not read the column, so a message it sends from a draft that the new version
saved goes out without its signature. Rolling Mail back keeps the column and
has the same effect for drafts saved after the update. After the rollout, open
a new message in a mailbox with a default signature and check that the preview
shows the signature below the text.

### Mail reply drafts and suggestions

Stop all older Mail replicas before upgrading. Mail now keeps one open reply
draft for every conversation with `origin = 'user'`, including suggestions and
workflow review replies. Private automatic replies remain outside this box.
The irreversible F6 migration preserves committed sends (refusing two in one
conversation), then prefers human/adopted drafts to untouched suggestions,
then drafts with edit evidence before empty drafts, followed by edit time and
creation time. It erases the other drafts, writes activity entries,
records schema marker `4 (one_reply_draft)`, and logs counts.
Back up before upgrading; there is no SQL downgrade. Follow
[Mail reply draft consolidation](/en/docs/operations/mail-reply-draft-consolidation)
for delivery prerequisites, cleanup, counts and restart behavior.

Suggestions remain adopted after a person's first edit. Check that autonomous
updates to an adopted suggestion return `DRAFT_ADOPTED` (409). A suggestion
creation request without content can return `creationOutcome: suggestion_skipped`
when the reply box is occupied. Supplied body, subject, recipients or attachments
return `DRAFT_REPLY_BOX_OCCUPIED` (409) with the existing draft ID instead.
Neither outcome changes the occupied draft.

### Mail mailbox logos

On its next start, Mail adds `mail.mailbox_logo_versions`,
`mail.mailboxes.logo_version_id`, and
`mail.outbox_submissions.inline_logo_version_id`. No configuration change is
needed. Roll all Mail replicas together: an older replica ignores the frozen
logo in a queued message and sends HTML whose `cid:` image has no inline part.
A rollback has the same limitation for messages queued with logos.

Logos count toward the Mail database share, at most 100 KiB per immutable
version. Unused versions are removed hourly; current logos and versions still
needed by queued messages or Sent-copy retries are retained. Local sent copies
retain their inline images in the deduplicated Mail blob store, independently
of logo versions. After upgrading,
upload a test logo, preview a signature containing `{{ mailbox.logo }}`, and
schedule it. Check that the local copy shows the logo before provider sync,
then send it and check that it arrives as an inline image without a remote image link.

### Mail attachment checksums in message details

Mail message details include `checksum` on every attachment in the API, CLI,
and workspace responses. The value is the stored lowercase SHA-256 hex string,
or `null` when unknown. Clients can compare known checksums to identify the
same file; matching filenames alone do not establish equal content. This uses
the existing nullable column and needs no migration or configuration change.

### Mail workspace count cache

Mail reuses a reader's workspace view counts in the existing Valkey service for
up to 30 seconds. Reads after 15 seconds refresh the snapshot in the background.
A committed Mail live invalidation changes the mailbox's cache version before
its live event is delivered. The covering workspace refresh therefore reads the
new counts after an action; reload and the first browser render use one snapshot.
The standalone conversation-count API continues to compute fresh counts.

The cache needs no environment variable or operator-managed index. Mail adds two
small tables at startup: the current version per mailbox and transaction-local
pending invalidations. Pending rows are consumed at commit; versions advance in
mailbox order after domain writes. No message or conversation backfill runs.

A cold, expired, or invalidated cache computes the counts once per reader and
version. Concurrent opens share a Valkey lease; healthy owners renew it every
3.3 seconds. Fills across different readers use at most the shared SQL pool size
minus one connection (at least one). At capacity, background refreshes are skipped
and cold reads wait. Local and remote waiters have the same 30-second budget;
after that the workspace API returns `503 MAIL_COUNTS_REFRESHING`, and a mailbox
reload uses the existing service error page with a Home link. Browser reload
retries the same mailbox. Live refresh keeps the current view on failure; a retry
can reuse the completed fill.
The mailbox page and workspace-route handlers allow 40 seconds of idle time
while loading, then restore the normal request limit before responding. Database
statements time out after 30 seconds, and shutdown drains fills for at most
30 seconds. Mail never substitutes invented zero counts on this path.

If Valkey is unavailable, Mail computes directly with the same local concurrency
bound; reads can take longer. Entries expire on their own and contain only the
counts for their mailbox, person, and current visibility. No cache flush is needed.

The fast path needs a reusable snapshot. A continuously changing mailbox can
still pay for the authoritative aggregate after each committed live invalidation,
including background updates. Changes without live invalidation, including
assignment eligibility changes, age out within 30 seconds on the next workspace
read. Complete the rollout across replicas: an older image can reinstall the
previous invalidation function, leaving only age-based refresh until a new image
starts again.

### Mail storage for kept conversations

Mail adds the table `mail.conversation_keeps` and a trigger on
`mail.conversation_messages` on its next start. No configuration change is
needed. Replicas of an older Mail image do not know kept conversations and
still accept deletes, so update every Mail replica before people rely on
[Keep](/en/apps/mail/guide#keep-conversations-that-must-not-be-deleted).

Mail stores every message it loads in Postgres: the original source, the
attachments a second time as decoded files for previews and downloads, and the
text for search. Identical files are stored once. Plan the Mail share of the
database at up to about twice the size the loaded messages take on the mail
server; one message is at most 128 MB. Mail keeps this data when the mail
server deletes a message, also without Keep, so keeping a conversation adds
only one small row and loads any of its messages that Mail had not loaded yet.
Keep changes what people see and what Cloud refuses: the copies stay visible,
and Cloud does not delete them. Like all Mail data, they stay in the database
and its backups; Mail has no automatic cleanup for message data.

Mail storage has no size cap, with or without Keep: only one message is
limited, to 128 MB. Watch the database's disk use and plan growth with the
mail volume. The stored sources and attachments are in
`mail.message_part_chunks`, so
`SELECT pg_size_pretty(pg_total_relation_size('mail.message_part_chunks'))`
shows the largest share.

### New Mail messages arrive with their text

Mail now stores a new message
[together with its text](/en/docs/operations/mail-body-hydration#new-messages-arrive-with-their-text).
The update needs no configuration and changes no table. Updated processes and
processes of the previous version can run side by side.

One event can come late. When a message appears without its text and may be a
copy of a message that Mail already has, its `mail.message.received` event waits
for the text. A process of the previous version can load that text, but it does
not start the event. An updated process then starts it with the next sync of the
folder, usually within a minute. An installation with more than 500 folders to
sync can take a few minutes.

After a rollback, the previous version starts no such waiting event. The event
comes with the first sync of the folder after the update is installed again, so
it is as late as the rollback was long. Automations and agents then act on a
message that can be hours or days old. Messages that arrive during the rollback
start their events as before. A waiting event is lost if someone rebuilds the
folder, or the mail server renumbers its messages, before that sync.

An update starts no events for older mail. Mail looks only at the messages whose
events it noted as waiting itself.

### Queue Mail sender verification behind provider work

Mail no longer refuses a sender verification with `409 PROVIDER_BUSY` while a
sync or other provider work holds the mailbox. It keeps the verification as a
`verify_sender_identity` command that runs when it is its turn and ends within
10 minutes. No configuration change is needed. The first Mail start after the
update replaces the `commands_kind_check` constraint of `mail.commands` so that
it allows the new command kind. It does not read the table for this.

During a rolling update, Mail processes of the previous version leave these
commands to updated processes. A `cld` from before this release prints
`Verified` for a verification that still waits, so update `cld` together with
Mail. API clients that verify an identity or set up the default sender must
check `pendingVerificationCommandId` in the response: a `200` response no
longer always means that the identity is verified.

Rolling back keeps the wider constraint, and the previous version ignores
waiting verifications. After the next update, a verification that waited
longer than 10 minutes fails with `SENDER_VERIFICATION_TIMEOUT`, and the person
verifies the identity again.

### Index Mail's provider-message lookups

Mail builds `mail.remote_message_refs_provider_message_idx` concurrently
in the background. It accelerates matching a provider message across folders
without changing message identity rules. The command-target, provider-message,
and optional search builds share one renewable NATS lease and reserve their
SQL connection, so ordinary queries cannot queue behind an index waiting for
an old snapshot. Startup does not wait for these builds. A failed or busy
build is retried at the next start; check warnings from `mail:migrate` and
`pg_index.indisvalid` before expecting the new plan.

After deployment, compare interval deltas in `pg_stat_statements` for the
`SELECT DISTINCT remote_ref.message_id` statement that joins `mail.folders`
and filters `connector_ref ->> 'providerMessageId'`. The new statement adds an
`md5` equality before the full-ID equality, so it has a new query ID. Compare
old statement intervals with new statement intervals after the index is valid:
calls, total execution time and shared blocks read per call. The hash bounds
index entries for legacy oversized provider IDs; the full equality still
rejects hash collisions. This index does not reduce the number
of statements or row writes per idle sync run.

### Index Mail's per-message command lookups

After its first start with this update, Mail builds `commands_message_target_idx`
on `mail.commands` in the background with `CREATE INDEX CONCURRENTLY`, so
command writes and Mail's start continue. No configuration change is needed.
Until the index is valid, the lookups use the previous plan. One Mail process
builds an index at a time, including the optional BM25 search index. An
interrupted build is replaced on the next start.

### Update Assistant approvals for chats and websites

This release lets people remember an approval for one chat and allow a website
for one chat. It needs no configuration change. The first
Core start adds `conversation_id` to `ai.tool_approval_preferences`, replaces
the unique constraint `ai_tool_approval_preferences_unique` with the index
`ai_tool_approval_preferences_reach`, adds two columns to
`ai.pending_actions`, and creates `ai.web_addresses` for the addresses a
chat's searches returned and its read pages link to. Assistant adds two
columns to `assistant.code_agent_approvals`. A chat approval and a chat's
addresses are deleted with the chat, and an app's website approvals with the
app.

Two behaviors change for people. More built-in Actions can be remembered, and
`web_extract` and `fetch_file` now ask before reading an address that the
chat did not supply, which means an address that is not in the person's
message, a search result, or a link of a page read earlier. Search results and
pages read before the update are not recorded, so reading one of their links
in an existing chat asks once. Scheduled chat routines are retired; see
[Routines became Code](/en/docs/operations/routines-to-code).

Roll Core and Assistant over together. Before rolling Core back to an earlier
release, run the following in the Cloud database. An earlier Core expects the
old constraint when it starts, and it would apply a chat approval in every
chat:

```sql
DELETE FROM ai.tool_approval_preferences WHERE conversation_id IS NOT NULL;
ALTER TABLE ai.tool_approval_preferences
  ADD CONSTRAINT ai_tool_approval_preferences_unique UNIQUE (actor_user_id, tool_name, approval_scope);
```

After the rollout, ask Assistant in a chat to run code that reads one public
JSON URL twice. The first request asks and offers
**Allow this website for this chat**. After you choose it, the second request
runs without asking and shows its full URL with **Revoke**.

### Store complete Action review content

An Action review describes what it changes as a
[view](/en/docs/platform/capability-views#approvals) of up to 16 MiB of
serialized JSON, in addition to the 32 KiB compact review. Views up to 32 KiB
travel inline; larger ones load through the same content reference as before.
Ordinary capability results, views included, remain limited to 256 KiB.

Upgrade Core and every application that returns reviews together: Cloud
rejects the removed `preview` and `content` fields from an application. Until
Cloud 0.86, Core still accepts `presentation` from older applications and
converts or drops it. Cloud converts stored reviews and results that still
carry these fields into blocks when it reads them. Open approvals stay valid and their
digests do not change. See
[capability views](/en/docs/reference/deprecations-and-migrations#capability-views-replace-table-presentations-and-review-previews).

The existing `approvals.requests.details`, `ai.pending_actions.review`, and
chat or task message review snapshots hold the content. Assistant script calls
also keep their review in the existing `assistant.capability_calls.prepared`
snapshot. There is no additional
cache, table or retention setting. Budget database and backup capacity for
these copies; a fork also copies its historical snapshots. Full-content text
uses reversible JSON encoding inside JSONB, so control characters survive.
Single readers load one bounded snapshot; list and stream projections omit it.

Existing lifecycles still apply: open approvals wait at most 24 hours, approval
requests are pruned 90 days after expiry, and conversation deletion removes
its owned snapshots. Background turns and task transcripts follow the existing
90-day run-history lifecycle, including after task deletion. Deleting an approval
does not delete its historical chat copy. Roll back providers and callers together if reverting Core; an older
reader does not understand complete-content references.

Mail's coordinated caller migration is described under
[required send fingerprints](/en/docs/reference/deprecations-and-migrations#mail-send-requires-a-content-fingerprint).

### Record approvals as platform requests

This release records every approval that Assistant asks for as one
[platform approval request](/en/docs/identity/approvals). It needs no
configuration change. The first Core start creates the schema `approvals` with
the table `approvals.requests`, adds `approval_id` to `ai.pending_actions` and
`approval_decided_via` to `ai.tool_calls`, and gives every chat approval that
is still open a request. Assistant adds `approval_id` to
`assistant.capability_calls`. Core deletes a request 90 days after it expired.

Update Core before Assistant. Until Core has created the table, Chat code
that calls an Action which asks for approval fails. One behavior changes for
people: when an Action's review changes between the question and the run, for
example because a draft got another recipient, the chat asks again instead of
running the Action.

Rolling back keeps the new table and columns, and the previous release ignores
them. After the next update, Core gives the chat approvals that are open then a
request.

After the rollout, approve one Action in a chat, then check that its request
was used and that the decision is in the audit log:

```sql
SELECT app_id, action, status, decided_via FROM approvals.requests ORDER BY created_at DESC LIMIT 1;
SELECT action FROM audit.events WHERE target_type = 'approval_request' ORDER BY created_at DESC LIMIT 1;
```

The request shows `consumed` and `web_session`, and the event
`auth.action.approve`.

### Decide pending approvals in Cloud

This release adds [approval lists and decision channels](/en/docs/identity/approvals).
Core upgrades the `decided_via` CHECK constraint of `approvals.requests` on
start. The migration is idempotent. It replaces the existing constraint only
when it lacks `acp_bridge`. No configuration change is required.

Core serves the new `/api/approvals` list, counts, and decision routes.
They fall under Core's registered catch-all `/` prefix. Core does not declare
a separate `/api/approvals` prefix.

Update Core before Assistant and Mail. Both read the approvals list during
SSR through the platform service. Core must migrate the approvals schema
before they serve those pages.
Core also registers **Pending approvals** as a user notification.
Browser delivery is recommended. Users can change delivery in their settings.

Rolling back keeps the expanded constraint. The older release ignores the
new channel value. It does not apply the ACP restriction or serve the new
approval lists.

After the rollout, ask Assistant to send a Mail draft. Open
**My account → Activity → Open approvals**, the Assistant's **Approvals** view, and the draft.
Check that each shows the waiting request.
Try to approve a `confirm` request through a client that sends
`x-cloud-client: acp`. It must return `403` and leave the request open.
Approve it in Cloud and check the decision in the audit log.

### Approve Actions in Cloud Login

Deploy the updated platform package and Core together. On start, Core adds
`cloud_login` to the `decided_via` constraint of `approvals.requests` and adds
two nullable timestamps, `actions_at` and `action_wake_at`, to
`auth.app_devices`. These migrations are idempotent. No configuration change
is required.

Update the Cloud Login image too. A newer Cloud still works with an older
Cloud Login server: that server answers Action wake-ups with `400`, which
Cloud ignores. Existing paired devices keep signing in. They show Actions
after the authenticator app updates, without pairing again.

The updated Cloud Login app no longer uses an app PIN. On a device that still
has one, the app asks for it one last time and then opens without it. Its
connected Clouds stay paired. If someone forgot the PIN, **Reset Cloud Login**
works as before; they then revoke the old device in Cloud and pair again. Tell
users that the device's own screen lock now protects their approvals.

After the rollout, ask for an Action through `cld` or an editor bridge. Check
that a paired device shows the request and that its decision continues the
waiting chat. See [Approve an Action](./app-approval.md#approve-an-action)
for the signed protocol and push rules.

Rolling back leaves the widened constraint and new columns in place. Older
Core ignores the columns and keeps the widened constraint. Existing sign-in
commands and pairing keys remain valid.

### End approvals when a device is revoked or the person signs out everywhere

Deploy the updated platform package, Core, and Assistant together. On start,
Core adds the nullable columns `decided_device_id` and `approver_auth_epoch`
to `approvals.requests`. When it adds the epoch column, it fills it once for
pending requests with the person's current epoch. Approved requests that are
not yet used at the upgrade, and Cloud Login approvals without a recorded
device, are treated as ended when used, so the chat asks again. The migration
is idempotent. No configuration change is required.

Rolling back keeps the columns; the older release ignores them and does not
check revocation when an approval is used. Requests the older release writes
keep no epoch, and the updated release treats them as ended. Pending requests
leave lists, and decisions on them answer as expired. Unused approvals are
cancelled when used, so the person is asked again.

After the rollout, approve an Action on a paired device, then check that the
request records the device and the epoch:

```sql
SELECT status, decided_via, decided_device_id IS NOT NULL AS device, approver_auth_epoch IS NOT NULL AS epoch
FROM approvals.requests ORDER BY created_at DESC LIMIT 1;
```

The request shows `consumed`, `cloud_login`, and `true` for both checks.

### Reuse Agent Skills folders

Update Core and Assistant together for portable Skill frontmatter, relative
reference links, and manual-only invocation. No schema migration or new
configuration is required. Skills with `disable-model-invocation: true` stay
available for explicit selection but disappear from model discovery; loading
by name is refused. Stored and exported links stay relative and are mounted
when a Skill loads. Existing absolute links keep working.

Update installed CLI plugins with `cld plugins update` to get
`cld assistant skills list`, `push`, and `pull`. See
[Reuse shared Skills](/en/docs/ai/files-projects-and-personalization#reuse-shared-skills).

### Run Assistant in editors

The Assistant `cld` plugin adds `cld assistant acp` (shortcut `cld acp`), an
ACP agent for editors such as T3 Code and Zed. It uses the existing Assistant
API and approval rules and needs no configuration or infrastructure change.
People who installed the plugin earlier get the command with
`cld plugins update`. See [Assistant in editors](/en/docs/ai/editors).

### Update browser notifications for grouping and badges

Deploy the updated platform package and Core together to enable
[grouped browser notifications and app badges](/en/docs/platform/notifications#browser-delivery).
No database migration or configuration change is required.

The browser checks for the new worker when a Cloud page is next loaded or
reloaded, and at the latest during a push or notification click once 24 hours
have passed since the last check. Its existing `skipWaiting()` and
`clients.claim()` lifecycle activates the new worker without waiting for tabs
to close. Already-shown notifications are unaffected. Older workers
ignore the optional group and badge fields until they update; existing
ungrouped notifications keep their behavior. Already-queued browser deliveries
without these fields remain valid.

Reload a Cloud page first, then verify that two notifications with the same group
replace each other on one registered device. Check badges in a browser that
supports the Badging API; lack of badge support must not prevent notification
display.

### Update browser notifications for previews

Deploy the updated platform package and Core together to enable optional
[browser notification previews](/en/docs/platform/notifications#browser-delivery).
No database migration or configuration change is required. Existing applications
send no preview, so their notifications keep the same behavior.

Older service workers ignore `preview` and show only the title until they update,
with the same page-load, push, and click timing described above. Reload a Cloud
page, then send a notification with a harmless test preview to a registered
device and verify that its text appears below the title. Send another without a
preview and verify that it shows only the title. Confirm that notification
history contains neither preview. Review the application's preview controls
before enabling sensitive content on lock screens or paired devices.

### Show app badges in the rail and app grid

The rail and the app grid can show a count on an application's icon when the
application declares
[`nav.badge`](/en/docs/frontend/layout-and-navigation#show-a-count-on-the-app-icon).
Chat declares `/api/chat/badge` and uses the same count for browser push.
Deploy its additive notification migration with the Chat image; see
[Chat notifications](/en/docs/operations/chat-notifications). Other applications
show counts only when they declare their own badge route.

Each application renders the shell with its own platform package, so badges
appear on the pages of applications built with this release; pages of older
images show the same rail without counts. Older releases ignore the field in
the registry. Once an application declares a badge, every open, visible tab of
a signed-in person sends one `GET` to that route after the page loads, at most
one per minute after that, and one more whenever a page asks for a fresh count
after a change. Each tab keeps at most one such request per route in flight
and gives up on one after a minute; requests asked for meanwhile share one
read after it. Hidden tabs send nothing. Count these requests when sizing the
application.

### Show app badges in the phone's app menu

On phones, the web shell has no bottom bar. The app menu shows the same count
on an application's icon as the rail. It reads no extra route: the counts come
from the rail's reads. No migration or configuration change is required.

### Let widgets declare settings

Widget settings need no configuration change. Core gains `POST /api/widgets/v1`
for repeated entries with their own settings. GET stays unchanged, so an older
Dashboard keeps working during a rolling deploy. See
[Declare settings](/en/docs/platform/dashboard-widgets#declare-settings).

An application image from before settings existed ignores them. An application
that declares settings needs a Core that forwards them; with an older Core,
it answers with its no-settings behavior. Deploy Core before a Dashboard that
uses settings.

`defineApp()` now rejects a widget ID that Core could never invoke: longer
than 188 characters, or with characters other than lowercase letters, digits,
`.`, `_`, `-`, and `:`. Such a widget only ever showed an error, so an
application that declares one now fails at startup instead.

### Upgrade the dashboard to one board

This release turns the dashboard into one board of widgets in three sizes; see
[Board and gallery](/en/docs/platform/dashboard-widgets#board-and-gallery). It
needs no configuration change. Deploy Core and the Dashboard together: the
Dashboard asks Core for each widget in a size (`widget=<key>@<size>`), which an
older Core does not understand, so its widgets would show as failed until Core
is updated. Applications can follow in any order; an application image from
before sizes existed ignores the size and shows its widget in the large size.

The Dashboard's first start adds the nullable column
`dashboard.user_settings.board`. Each person's saved settings are converted
once, on their next visit, into the board they saw: their order, a size per
widget from its zone and width, widgets they had switched off left out, and
their shortcuts kept. The old columns `hidden_widgets` and `widget_layout` are
emptied for that person as part of the conversion, and the name color in
`gradient` is no longer used. People who never changed a widget follow the new
default board. The per-device cookie `dashboard_widgets` is deleted by the
browser on the next visit.

The conversion reads the widgets of the applications registered at that
moment. A widget the saved settings name keeps its place while its application
is stopped. A person who never moved a widget, and only switched widgets off or
changed a zone or width, gets no widget from an application that is restarting
at their first visit; they can add it again from the gallery. Update the
applications right after Core and the Dashboard, so this window stays short.

Rolling the Dashboard back keeps the `board` column but shows every widget to
everyone whose settings were already converted, because their old settings are
empty. After the rollout, open the dashboard, select **Edit**, move a widget,
select **Done**, and reload: the widget stays where you put it.

### Render dashboard widgets on the server

The Dashboard's server render now asks Core for the board's widgets with the
signed-in person's own credentials, through the same `POST /api/widgets/v1`
the browser uses, and waits at most 160 ms. Widgets that answer in time are in
the first page; the others load in the browser as before. It needs no
configuration change. Each dashboard page view now makes one widget request
from the Dashboard to Core before the page is sent, and the browser then asks
only for the widgets still missing. A widget that answers within the budget is
called once per view, as before. A widget that misses it is called twice: Core
starts it for the server render, which stops waiting after 160 ms, and the
browser asks for it again. Count that second call when an application's widget
is slow. A Core without `POST /api/widgets/v1` answers with an error, and
every widget then loads in the browser.

### Show the start page's new widget kinds

The start page runs on UI v2, and widgets gain block kinds for a day bar, a
figure with a range, a history in slots, and rows with a time, a colour,
people, filled places and a deed, plus a headline for the line under the
greeting. See [Choose a block](/en/docs/platform/dashboard-widgets#choose-a-block).
It needs no configuration change.

Deploy Core and the Dashboard before Spaces, Venue, Weather, Gateway Ops, and
Accounts. An older Core rejects the new block kinds, so a widget of a newer app
shows as failed until Core is updated. Older applications keep working with
the new Core and Dashboard.

The Gateway Ops platform widget now reads the last 24 hours of traffic from the
minute rollups in one bounded statement per call. The Weather widget for one
place reads the cached full forecast instead of the current weather alone, so a
cache miss makes two provider requests instead of one. The Accounts widget
reads the first few pending requests in one more bounded statement when there
are any.

### Hold back browser notifications during quiet time

Deploy the updated platform package and Core together to enable
[do not disturb and quiet hours](/en/docs/platform/notifications#do-not-disturb-and-quiet-hours).
Core creates the `notifications.quiet_times` table when it starts, and no
configuration is required. Nothing changes for a person until they pause
notifications or save quiet hours under **My account → Notifications**.

From then on, Core's delivery worker drops recommended browser notifications
during that person's quiet time instead of postponing them. The delivery
becomes `suppressed` with `do_not_disturb` or `quiet_hours`, and its waiting
email or deployment-channel fallbacks end with the same code, so no email
replaces the push. Required deliveries and email chosen first still go out.
Expect these codes in notification history and under **Observability →
Notifications**; they are not delivery failures.

To verify, pause notifications for an hour on a test account with a registered
browser, send it a test notification, and check that its history shows the
browser delivery held back by do not disturb and no fallback email. Resume,
send again, and confirm that the push arrives. An older release ignores the
table, so a rollback turns quiet time off and keeps the saved settings.

### Enable resource permalinks

Deploy Core and the owning applications together to enable resource permalinks.
Core serves `/open/<type>/~<encoded-id>` and registers `/open` with the gateway;
owners provide permission-aware top-level `open` destinations in their readers.
The `~` prefix is required; links without it return 404.
Deploy Core before clients start exposing these links, because older Core images
return 404. Updating Core alone does not update Mail's draft destination or
other owning-app readers. No configuration or database migration is needed.

During a rolling update, Core accepts an older reader's validated `edit` link
when it has no `open`. This preserves existing writer links, but cannot repair
a destination that requires more access than the reader. Update Mail with Core
so readable drafts open the read view for readers and the composer for writers.
MCP advertises its consumer `refs[].href` field in the output schema; owning-app
responses retain the strict provider ref schema.

Verify permalinks while signed out, as a writer, as a reader and without access.
Sign-in must preserve the return URL, and the destination page must recheck
current permissions, including revocation after resolution. Missing access,
offline apps and missing destinations show Core's 404 page. Existing readers
without links keep working through capability calls. See
[Resource links](/en/docs/platform/capabilities#resource-links).

### Draw the widget kinds in capability views

Capability views gain `Timeline`, `List`, `Figure`, `Ticks`, `Status` and
`Links`. Core and applications may be updated in any order, and no
configuration or database migration is needed. Until Core runs the release
with these kinds, it asks for view level 1, and updated applications answer it
with the same words as text. During a rolling update, replicas of both releases
may answer, so a result reads as text or as a drawing.

A result that Core kept for a retried Action follows the level of whoever
retries. An open approval whose recorded view cannot be shown any more says
that it needs a new review; people decline it and ask for a new one. See
[View levels](/en/docs/platform/capability-views#view-levels).

### Bound and expire workflow events

This release limits workflow events and stops `workflows.event` from growing
without bound. It needs no configuration change. Both limits are fixed:

- An emit whose `data` or `context` is larger than 16 MiB fails with
  `WORKFLOW_EVENT_TOO_LARGE`. Mail emits every message without its body, and the run reads the
  body from Mail when a step needs it.
- 30 days after dispatch or dead-lettering, Core deletes the event's
  deliveries and empties its data, context, and authorization snapshot, once no
  queued, running, waiting, or needs-attention run references it. The row and
  its dedupe key stay, so deduplication keeps working. Run details show the
  event payload as expired.

The first Core start adds the column `workflows.event.payload_expired_at`.
Core then builds two indexes for the retention sweep in the background with
`CREATE INDEX CONCURRENTLY`, so event and run writes continue during the
build. The first sweep starts when both indexes are valid and empties old
payloads in batches of 1,000 every 6 hours. PostgreSQL reuses the freed space
for new rows; the table files shrink only after `VACUUM FULL` or a similar
rewrite. See
[Size and retention](/en/docs/automation/emit-events-and-start-runs#size-and-retention).

### Retained routine archive

The routine scheduler and its 90-day pruning job are removed. Existing definitions,
occurrences and run logs stay read-only, without live user/chat cascade deletion.
Operators must include them in backup and retention procedures. Export definitions
before upgrading; see [Routines became Code](/en/docs/operations/routines-to-code).

### Assistant approval choices

**Always approve** is no longer offered on Assistant questions; choices made
earlier still apply until the next major release.

### Retired routine history

Scheduled chat routines are retired. Export definitions before upgrading and keep an archive backup; see [Routines became Code](/en/docs/operations/routines-to-code).

### Approve OAuth sign-ins in Cloud Login

Update **Core before OAuth** to enable the
[`login_hint` device flow](/en/docs/identity/oauth#approve-in-cloud-login).
An older Core cannot accept these requests; OAuth returns HTTP 503
`temporarily_unavailable`. Nothing changes for clients that do not send
`login_hint`.

`cld login --user` needs all three parts: Core, then OAuth with the
`login_hint` handoff, then Cloud Login with terminal sign-ins. Only Cloud Login
on a paired device shows the request. Without `--ttl`, such a login lasts
`user.session.expiry_hours`; browser and `--device` logins without `--ttl` stay
at 90 days. `--ttl` only shortens a login, the Cloud caps it at
`user.session.expiry_hours`, and `cld` shows the actual end. Cloud Login shows
the requested rights in plain words and approves with a single tap; people who
want fewer rights sign in with `cld login --scope`. When discovery lacks
`cloud_login_hint_supported`, `cld` refuses `--user` and prints the matching
`--device` command. When it lacks `cloud_login_ttl_supported`, `cld` refuses
`--ttl` and asks to sign in without it. See
[Upgrade the three components](/en/docs/operations/app-approval#upgrade-the-three-components).

### End OAuth sign-ins sooner

OAuth logins can request a shorter absolute lifetime with `ttl`, capped at
`user.session.expiry_hours` and the 90-day default; see
[Login lifetime](/en/docs/identity/oauth#login-lifetime). It needs no
configuration change. Without `ttl` or `login_hint`, logins keep their 90-day
refresh family.

Deploy Core with or before OAuth. OAuth now asks Core for access and ID tokens
shorter than one hour when a login ends within the hour. An older Core
rejects any lifetime other than 3600 seconds with HTTP 400. Such a sign-in or
refresh fails with `server_error` (HTTP 500). OAuth maps only Core's HTTP 403
to `invalid_grant`. Core also caps every refreshed token at its refresh
family's end. OAuth's first start adds the nullable column
`oauth.device_authorizations.login_lifetime_seconds`. A rollback ignores it
and issues 90-day logins again.

### Upgrade Contacts from before short IDs

If Contacts never finished assigning short IDs, start it once on Cloud v0.45.0
and wait until `/_cloud/ready` answers ready before upgrading further.
An installation that started Contacts on any release from v0.7.0 through
v0.45.0 needs no action. See the
[Contacts short-ID upgrade path](/en/docs/reference/deprecations-and-migrations#contacts-requires-finished-short-ids).

### Discover Commands from navigation apps

The global palette now hides Commands from apps outside a person's navigation.
No configuration change is needed. The slash menu offers the same Commands in
**Open in apps**, except those of its own app. Both surfaces require Commands
that accept an empty input. The target page still checks access.

### Index the messages people sent for Recent

The slash menu's **Recent** section reads the newest messages a person sent.
The first Core start builds the partial index `idx_ai_messages_sent_by_person`
on `ai.messages`, covering only people's own chat messages. It needs no
configuration change. Like the other `ai.messages` indexes, Core builds it
during its migration: writes to `ai.messages` wait until it is done, so on an
installation with a large chat history the first start takes longer. A
rollback keeps the index; an earlier Core ignores it.
