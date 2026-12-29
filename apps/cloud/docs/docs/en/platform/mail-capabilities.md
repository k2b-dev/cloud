---
title: Mail capability targets
navTitle: Mail capabilities
section: Platform services
order: 554
description: Address Mail Actions at a mailbox or message, keep contained resources in that mailbox, and offer attachments in the file chooser.
tags: [mail, capabilities, agents]
updated: 2026-12-27
---

# Mail capability targets

Mailbox-scoped Mail Actions act at one `mail.mailbox` target. Supply its public mailbox
ID in `target`, and put the change in `input`. The input no longer accepts
`mailboxId`:

```ts
await invokeCapability({
  appId: "mail",
  kind: "action",
  capabilityId: "conversation.status.update",
  target: { type: "mail.mailbox", id: mailboxId },
  input: { conversationId, expectedRevision: 3, status: "done" },
}, caller);
```

`invokeCapability` comes from `@k2b/cloud/capabilities/server`. For HTTP,
review, CLI, digest and retry contracts, see
[App capabilities](/en/docs/platform/capabilities#name-the-resource-an-operation-acts-on).
Chat and MCP arguments stay flat: the target field is `mailbox`, followed by
the domain fields such as `conversationId`, `status` and `expectedRevision`.
Capability names, approval policies and idempotency requirements stay the same.

## Act on a search result

Mail search and recently opened messages offer **Reply**, **Forward**, and
**Archive** on a concrete `mail.message`. Attachment matches act on the message
containing the matched attachment. These three Actions use that message as
their `target`; their input contains no mailbox ID:

| Action | Input | Result |
| --- | --- | --- |
| `message.reply` | `senderIdentityId` | Editable reply draft |
| `message.forward` | `senderIdentityId` | Editable forwarding draft with source attachments |
| `message.archive` | `sourceFolderId` | Queued move of this message to the mailbox's archive |

Every Action requires an idempotency key and current write access. Reply and
Forward use Mail's normal recipient, subject, signature, and quotation logic:
a reply quotes the original in its collapsed quote, a forward carries it as
text in the body, where the person can shorten it. They send nothing; other
members of a shared mailbox can see the draft. Their result includes `open`
and `edit` links to the Mail composer.

A conversation holds one open reply or forwarding draft. The same Action for
the same message returns the draft that is already there; Reply also returns a
reply to all. Any other open draft answers 409 with a sentence for the person,
and keeps its text and mode. While a conversation has an open draft, search
still offers Reply on every message, and Forward only on the message whose
forward is open.

Archive appears only when the message has one unambiguous active source
folder, a resolved archive destination and the required provider rights. A copy
in a folder with the role `all`, such as Gmail's All Mail, does not count.
It moves every provider copy of **this message** in that source folder; other
messages in the conversation stay where they are. Execution checks current
access, message containment and source placement again. A changed or ambiguous
source returns 409 and requires a fresh search. An already archived message
does not offer Archive. Its result has an `open` link and keeps the search
preview open.

Search chooses a verified sender as the composer does: the address the message
went to, then the one that sent it, then the mailbox's default. Without one, it
omits Reply and Forward. Read-only results offer no mutation Actions. The
provider loads availability for the result page in one batch and resolves
archive execution once per mailbox, four mailboxes at a time. When these facts
fail or take longer than a second, the hits come without the missing Actions.

The three Actions are for a person at a search result and carry `code: false`.
Resource-owned Code uses `draft.create` and `conversation.move`, whose mailbox
target Cloud checks.

## Keep contained resources in the mailbox

Conversations, messages, folders, drafts, attachments, sender identities,
signatures, tags, comments and deliveries referenced by an Action must belong
to its mailbox. The same checks apply during review and execution. Knowing a
resource ID or having access to a second mailbox does not make it a valid
member of the first mailbox.

`conversation.assign.batch` and `conversation.status.update.batch` validate
**every** conversation before reviewing or applying the batch. A member
outside the target mailbox, or a missing member, returns `NOT_FOUND` before
any member is changed. They retain their existing 50-conversation limit and
result schemas. A conversation deleted after validation can still produce a
per-member `not_found` result.

The normal Mail service permissions and revision checks still apply. REST,
`cld mail` and the Mail interface keep their existing mailbox selection and
composition behavior.

## Choose the Query shape

These Queries use the same mailbox target and omit `mailboxId` from input:

| Purpose | Queries |
| --- | --- |
| Mailbox selectors | `mailbox.identity.list`, `mailbox.member.list`, `folder.list`, `mailbox.tag.list` |
| Conversations and messages | `conversation.list`, `conversation.search`, `conversation.related`, `message.list` |
| Drafts and deliveries | `draft.list`, `draft.send.review`, `delivery.list` |
| Collaboration | `conversation.comment.list`, `conversation.activity.list`, `conversation.reminder.get` |
| Mailing lists | `mailing-list.subscription.list`, `mailing-list.subscription.get` |

Canonical readers such as `message.read` and `draft.read` still accept one
`id` and resolve its mailbox under current access. `mailbox.browse`,
`mailbox.list`, `conversation.focus` and `search` also retain their domain-only
inputs, so discovery and cross-mailbox searches need no chosen target.

`draft.send.check` is an Action outcome check. Cloud requires outcome checks
to keep domain-only inputs, so it retains `{ mailboxId, draftId,
expectedRevision }` without a target. The send review continues to supply
that check unchanged. `draft.send.review`, which prepares a send-safety
review, uses the mailbox target.

## Offer message drafts to other applications

Mail is the built-in provider of the
[messageDrafts role](/en/docs/platform/message-drafts).
`message-draft.senders` lists the verified senders of the mailboxes in which
the caller may write new mail, at most 200 mailboxes, in Mail's picker order:
mailbox name, default sender, label. `message-draft.create` creates a
plain-text draft through `draft.create`, with the same access checks, sender
verification, review, and idempotency. It is not available to routines and not
in the Code SDK. Its result is `{ draft }`, and `cloudResourceHref(draft)` opens
the draft in the composer.

## Keep calendar composition interactive

The `compose` and `draft.calendar` Commands keep their existing input
contracts. Opening either Command still opens the current Mail flow and sends
nothing. Calendar invitation creation uses the same mailbox target when it
creates a Mail draft; the sender, attachments, revision, send-safety review and
send approval follow the existing compose flow.

Spaces owns calendar events and Mail owns drafts and sending. Actions that
cross those ownership boundaries remain subject to the calendar provider's
`code: false` declaration for resource-owned Code. A Mail target grants no
calendar access and does not authorize a send.

`mailbox.read` includes the canonical `data.view` with the mailbox title and
current effective permission. Core uses this view when checking whether a
person may author or activate mailbox-owned Code.

## Code access at a mailbox

Personal reminders and `draft.consolidation.acknowledge` are only for people.
A mailbox's Code is refused with `ONLY_FOR_PEOPLE` whatever access its service
account has, so its Code page offers no access for them.

A mailbox manager grants the Code service account View or Edit through the
mailbox's normal share dialog, using its exact handle. The same services add,
change and revoke these shares. Assigned-only access does not make a person a
mailbox manager. Share changes retain current manager authority and target locks
until commit, following the
[normal share contract](/en/docs/identity/authorization#retain-manager-authority-while-changing-a-grant).

Mail declares `mailbox` as a Code owner and retains its page, reader and
`access.readable` contracts. Code activation checks the owner but creates no
mailbox or foreign-target rights. Every actual call uses current mailbox access;
Code inherits no group, signed-in or public grants and never counts as a manager.
Removing or lowering a share applies on the next permission check. Activating
again cannot restore it. Mail's ordinary sending, assigned-conversation and
personal automation mandate rules continue to apply.

For incoming-message handlers, keyword limits, catch-up and previews, see
[Mail automations with Code](/en/docs/platform/mail-code-automations).

## Offer attachments in the file chooser

Mail is a read-only group named **Mail** in every window that adds files,
beside the other applications. Someone can attach a file they once received by
mail without downloading and uploading it again. Mail declares
`fileProvider: { list: "attachment.files.list", read: "attachment.content.read" }`
and has no `save`. See [File providers](/en/docs/platform/file-providers).

The source has these folders:

1. **All files**, with the attachments of all mailboxes that the person can
   read and has not hidden, newest first. The name filter searches the names
   of all these files. The folder is missing if there is no such mailbox.
2. One folder for each of these mailboxes. The folder name is the mailbox's
   address, or the mailbox name if it has no connection.

A mailbox folder has these levels:

1. Years, then months, newest first. Month names use the person's language.
2. One folder for each sender in that month, named `Name (address)` or by
   address only. Mail without a sender is under **Unknown sender**.
3. The attachments from that sender in that month, newest first.

Mail also answers `recent: true` with the files of **All files**. The time of
a file is the date of its message, because Mail does not record when a person
opens an attachment.

Each file carries its sender as the short line, as the sender's folder names
it. A JPEG, PNG, GIF, or WebP image of up to 25 MiB also carries the address of
the small preview that the Mail list uses. That route checks access on its own.
Other files have no picture. An image whose content is damaged or does not
match its type still names the address, and the route answers `400`.

Mail indexes every attachment it stores and decides when it lists one. These
attachments are not in the source:

- An image that the message body shows through a `cid:` link to its
  Content-ID, such as a signature logo, whatever its `Content-Disposition`.
  The Mail reader shows these images in the message and leaves them out of
  its attachment list. A message with more than 32 such images, or more than
  25 MiB of them, shows the rest in the reader's attachment list; the source
  still leaves them out. A part with a Content-ID that the body does not show
  stays in the source. Apple Mail and iOS Mail send photos and PDFs this way.
- A JPEG, PNG, GIF or WebP image smaller than 4 KiB. These are the formats
  that the Mail list previews, and it leaves out the same small images as
  logos. Other small files, such as an SVG, stay in the source.
- A file larger than 100 MiB, which `attachment.content.read` does not open.
- An attachment of a message that is no longer in any folder.
- An attachment of a message whose links and attachments the Mail reader
  does not open, because an enabled deny rule of the administrator matches
  its sender address, sender domain or a link domain in its body. Mail that
  Cloud sent itself stays in the source.

Months are in UTC, because capabilities do not know the person's time zone.

Access follows the Mail list. A person with access to the whole mailbox sees
all its attachments. A person with assigned access sees only the attachments
of their assigned conversations, and their years, months and senders. A
person who reads one mailbox never sees the folders of another mailbox.
Credential scopes and resource-bound service accounts limit the source the
same way as other Mail reads. `attachment.content.read` checks access again
for each file. It streams the stored attachment with a limit of 100 MiB.

Each folder is one query with keyset pagination of up to 100 entries. For a
person with access to the whole mailbox, years and months take one index
step each, a month's senders read that month, and a sender's files read an
index range. For a person with assigned access, each folder reads only the
attachments of their assigned conversations, however large the mailbox is.
A mailbox folder costs six statements, whatever the page size: one to find
the mailbox, four for access, and one for the folder.

**All files** and the recent files read the newest attachments of all
mailboxes from the index `attachment_files_newest_idx`, one by one, until the
page is full. For a person with assigned access to a mailbox, Mail looks
through some of the newest attachments, one for every two of the person's
assigned conversations, and leaves out those that are not theirs. If these do
not fill the page, Mail reads all attachments of the person's assigned
conversations and goes on where it stopped. So a page takes longest for a person
with many assigned conversations and none among the newest mail. The number of
statements does not grow with the number of mailboxes.

### Upgrade

The upgrade adds the table `mail.attachment_files` and its indexes. It
changes no existing data. It also adds the trigger
`message_contents_attachment_file_dates` on `mail.message_contents`, which
moves a message's rows when its date changes. If you drop
`mail.attachment_files`, drop this trigger too, because otherwise every sync
that changes a message's date fails.

Mail fills the table when it stores a message. After start, Mail adds the
attachments that were stored before the upgrade in a background job, 100
attachments per transaction. The job saves its position in
`mail.attachment_files_backfill`. A restart or a second replica continues
from that position. The job does not wait for a message that Mail is storing
or syncing at that moment. It leaves that message for a later run and pauses
for 50 ms between transactions. It reads each message body with the same
rules that Mail uses when it stores a message. Until the job is done, the
source shows only part of the older attachments.

The release that adds **All files** also adds the index
`attachment_files_newest_idx` to `mail.attachment_files`. Mail builds it in the
background after it starts, with `CREATE INDEX CONCURRENTLY`, and logs
"Building Mail background index". Mail stays usable while it builds. Until the
index is ready, **All files** and the recent files work, but each page reads
and sorts all attachments of the person's mailboxes.

A replica that still runs an older image does not add attachments to the
table. It also removes rows when it loads a message again, because loading
replaces the message's attachments, and it does not add the new rows.
Upgrade all Mail replicas together. If an older replica ran during or after
the job, delete the single row of `mail.attachment_files_backfill`. Mail
then runs the job again on its next start. A new run adds only the missing
attachments.
