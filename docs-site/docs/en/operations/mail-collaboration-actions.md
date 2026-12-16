---
title: Mail collaboration capability additions
navTitle: Mail collaboration actions
section: Operations
order: 1198
description: Additional Mail Actions for summaries, explicit work status, individual messages, unassigned claims, and conversation references.
tags: [mail, upgrade, capabilities, cli]
updated: 2026-11-19
---

# Mail collaboration capability additions

This release adds protected summary writes and idempotent reference allocation
to Mail's capability API. It also adds explicit `waiting` and `needs_action`
status writes through new `conversation.status.set` and `.batch` Actions, revision fences for status batches, an atomic unassigned-only
assignment option, and an exact-message target for move and mark.

These Actions declare the shared silent policy and still enforce current Mail
permissions. They are available to Assistant, CLI, and other capability clients.
Existing move/mark calls without a message target keep changing the whole
conversation; existing `open` status calls keep deriving the next step from
verified mail flow. Existing person-written summaries stay protected from the
new summary Action, including summaries a person cleared.

These capability additions require no provider configuration.
The summary response's `source` can now also be `automation`; clients that
validate this enum must accept the new value. The capability schemas advertise
the additional inputs and status values.

See [Mail conversation actions](/en/docs/platform/mail-conversation-actions)
for inputs, conflicts, retry behavior, and CLI examples.

## Upgrade Mail to summary history

Stop the previous Mail instances, including workers. Take a consistent backup
of the database and the associated Mail file storage before starting the new
image. Keep the matching image and configuration with the backup. Record the
number of nonempty values in `mail.conversations.summary` before the upgrade.

On startup, migration 6 (`summary_entries`) moves each stored summary into
`mail.conversation_comments` and links it from the conversation. It preserves
the summary revision and the available author and source. Earlier versions
that were never stored cannot be recovered. Pending AI requests retain their
revision checks. The migration runs after the earlier draft and rule migrations
succeed. Start one instance first and check the migration before resuming writes.

```sql
SELECT count(*) FILTER (WHERE c.summary IS NOT NULL) AS unmigrated,
       count(e.id) AS linked,
       count(*) FILTER (WHERE c.summary_entry_id IS NOT NULL AND e.id IS NULL) AS broken
FROM mail.conversations c
LEFT JOIN mail.conversation_comments e
  ON e.id = c.summary_entry_id AND e.conversation_id = c.id
 AND e.summary_metadata IS NOT NULL AND e.revision = c.summary_revision;
```

Both `unmigrated` and `broken` must be zero. Before new writes, `linked` must
match the previous count. Verify a known conversation in the reader.

**Rollback.** Older images reject this schema. Stop Mail and preserve a separate
snapshot of the upgraded state, including new internal entries, before reverting.
Restore the pre-upgrade backup with its matching image. Check messages, drafts,
and pending deliveries against the preserved state before resuming workers.
A restore alone loses writes since the backup. Reconcile those writes and
already completed deliveries first. Never remove the migration marker to
force an older image to start.

## Mail reader data and personal workspace preferences

Mail adds `conversation.by_sender` and
`GET /api/mail/mailboxes/{mailboxId}/sender-conversations` for up to five exact
From-address matches and their visible total. Assigned-only members receive
only their assigned conversations. The existing related-conversation query
keeps its broader participant and subject matching.

Startup adds nullable `list_share` and an empty `seen_hints` set to the existing
personal mailbox preferences. No values need backfilling; `null` means a 40%
list share. The `/workspace-preference` routes and initial workspace snapshot
expose these preferences. Existing view settings and sending behavior remain
unchanged. See [Mail](/en/apps/mail#reader-notes-sender-history-and-workspace-preferences)
for request and response contracts.

## Sender identity validation errors

Mail reports an unavailable or unverified sender with
`SENDER_IDENTITY_UNVERIFIED` (400), replacing the generic `BAD_INPUT` for this
reason. Draft creation, send preparation and compose previews can return this
code through REST and capabilities. Clients that branch on `BAD_INPUT` should also handle the new code.
The HTTP status stays 400; no data migration or provider reconfiguration is
required. Messages are English or German according to the request locale and
name an available mailbox sender address with a setup path. Disabled identities
are not named. Capabilities transmit the final message; the internal address
field is not part of their public error schema.

Automation and workflow sends use the same sender validation code; the 400
status still determines that the rejection is not retryable. For
`DRAFT_DOCUMENT_STREAM_FULL`, REST and capability responses give localized
storage and retry guidance; the code and status remain unchanged.
