---
title: Mail
navTitle: Mail
section: Work
order: 110
description: Answer email together, assign conversations, and keep track of the next reply.
tags: [mail, email, collaboration]
updated: 2026-12-13
---

# Mail

Use Mail for your own email or a shared team inbox. Read and search messages,
write replies, assign work, and follow up without losing the conversation.

Start with the [user guide](/en/apps/mail/guide#take-a-request-from-a-shared-inbox)
to take a request and leave a team note. Use
[Automation](/en/apps/mail/automation) for incoming-message rules, CLI commands,
and capabilities, or the [HTTP reference](/en/apps/mail/api) for request details.

## Understand the Mail model

| Part | What it means for your work |
| --- | --- |
| Mailbox | A connected email account with its own access rules |
| Conversation | Related messages, with shared assignments, summary, tags, and work status |
| Draft | An unfinished message using a verified sender identity |
| Work status | **Needs action**, **Waiting for reply**, or **Done**, independent of folders |
| Mailbox Code | Reviewed automation for incoming messages, with tests and visible runs |

Folders, read state, and flags also appear in other mail clients. Assignments,
internal notes, local tags, and work status belong to Cloud. **Done** closes
work; **Archive** files email. One does not imply the other.

## How Mail fits Cloud

Cloud supplies accounts, sharing, notifications, and automation controls.
[Contacts](/en/apps/contacts) supplies recipient and participant details by
default. Attach copies from [Files](/en/apps/filesv2) or other connected apps
through the composer's paperclip.

Create a task or event from a conversation to open the existing
[Spaces](/en/apps/spaces) form with a removable source link. Saving or canceling
returns you to Mail with your filters. Spaces owns calendar events; Mail owns
invitation messages and [response drafts](/en/apps/mail/guide#respond-to-a-calendar-invitation). Exchange and Teams invitations
support their Windows time zones.

## Related developer documentation

Application authors can use [Mail capabilities](/en/docs/platform/mail-capabilities),
[resource authorization](/en/docs/identity/authorization), and
[notifications](/en/docs/platform/notifications). For incoming handlers, see
[Mail automations with Code](/en/docs/platform/mail-code-automations).

## Deployment requirements

Operators can find prerequisites, provider configuration, storage, backups, and
functional checks in
[Deployment requirements](/en/docs/operations/deployment-requirements).
For upgrades from people-only assignments, follow the
[Mail assignment cutover](/en/docs/operations/mail-assignee-cutover).
