---
title: Mail
navTitle: Mail
section: Work
order: 110
description: Work through a shared inbox, follow up on replies and keep the team’s work organized.
tags: [mail, email, collaboration]
updated: 2026-12-13
---

# Mail

## Take a request from a shared inbox

1. Open the mailbox and choose **Unassigned**. On a phone, open the mailbox
   title to switch mailboxes.
2. Open a conversation that needs a reply. Choose **Assign** and select
   yourself. You need permission to change the conversation.
3. Open **Assigned to me**. You can pick up the conversation here and send
   your reply. Once Mail confirms the send, check **Waiting for reply**.
4. When the request is resolved, choose **Done**.

**Done** closes the work in Cloud. **Archive** also moves the conversation
out of the provider’s Inbox. See [how completion works](#finish-work-and-keep-the-provider-inbox-in-step).

## Check a mailbox from the terminal

Use the [Cloud CLI](/en/docs/operations/cli-administration) with your own
account. In the second command, replace `Invoices` with the exact mailbox name
from the first command.

```bash
cld --json mail ls
cld --json mail tag list --mailbox "Invoices"
```

The second command gives you the tag IDs for this mailbox. Use them in
a [rule that tags incoming invoices](/en/code#see-it).

## Find a mailbox or conversation

The sidebar lists **Focus** and your mailboxes, with pinned mailboxes first.
The open mailbox expands to Inbox, Drafts, Outbox, Send problems, Sent,
Archive/Trash/Junk under **More**, and custom folders. In the sidebar, the open
mailbox and its folders share a quiet teal surface. Other mailboxes stay readable
and clickable with less emphasis. On a phone, open the mailbox title to reach
these places.
Mail's teal accent also marks selections and **Compose**; status and tag colors
keep their own meanings.

The head contains view tabs (**All**, **Needs action**, **Assigned to me**,
**Waiting for reply**, **Unassigned**, and **More** for the remaining and saved
views) and a **Search** chip for an active structured search. The **Tag** icon
next to **Search** filters by a local tag; its tooltip
names the selected tag. Open it to change or clear that choice.
Remove the **Search** chip or use **Reset** to clear filters. Folders, Outbox, and
Send problems have no view tabs. Use the magnifier or press `/` to search:
the input replaces the views, with field and place options beside it (below it
on a phone). Text searches the whole mailbox by default; **Place** can restrict
it to the starting folder. The input's clear button keeps search open. **Reset**,
**Cancel**, or Escape leaves search and returns to the starting view.

**Select conversations**, the **…** mailbox menu, and **Compose** are also in
the head. Selection replaces the views with its count and labeled actions;
**Exit selection** restores them. The mailbox menu contains **Choose list view**
for conversations or individual messages, plus details, tools, and Settings
according to your access.

Drafts and Outbox show their count in the workspace head. Outbox also shows its
count in the sidebar. It includes immediate sends in the waiting queue after
their undo window and sends scheduled for later. Sends stay out while Undo or its
dispatch grace is still running. Counts and rows follow your current
conversation access and refresh as sends complete, without reloading the page.
Open Outbox to inspect or cancel a waiting send; cancellation is refused once
processing has begun.

Draft rows lead with the subject, followed by recipients and a preview, with
the edit time and person who started the draft. Members with write access can
open a draft to continue it; readers can view the list.

Recipient fields show addresses as plain text, with a small **×** after each
address to remove it. Hovering or focusing **×** turns it red without adding a
background; keyboard focus keeps its ring. Click an address to edit it. Invalid
input stays in the field in red with an explanation so you can correct it.

Assignee filters in search and saved-view summaries read **Assigned to a
specific person**. Open the search editor to change the selected
person; summaries do not show account IDs.
Saved automation assignments use the same label when the person is no longer
available in the choices.

On wide screens the conversation list grows with the window from 320 to
440 px. List rows have three lines (sender and time, subject with its marks,
preview) and a fourth only for tags or **Waiting**.

The reader has no detail panel. Its fixed head shows **×**, the subject on
one line (the full text on hover), and the same five actions for everyone:
**Done**, **Archive**, **Delete**, **Later** (show later, and a reminder only
for you), and **Assign**, then **…** with every other conversation action,
including **Link**, **Show activity**, **Copy reference**, and the newest
message's `.eml`. A narrow head keeps the actions that do not fit only in
**…**. Below the subject, one row of chips names the sender and the number of
messages, then the state (**Waiting for reply**, **Later until …**, your
**Reminder …**, **Kept**, **Read only**), the tags, and the linked items; a
click on a chip changes its value, and chips that do not fit wait behind
**+n**. Who else reads the conversation stands at the end of that row.

The reply box stands at the top of the timeline, and the newest message is open
right below it; older messages follow, one line each, and a long conversation
folds all but the newest three behind **n older messages** at the end. **…** ›
**Reply box** › **Bottom** turns this around for the browser: the timeline then
reads oldest first, with the fold row at the start, the newest message open at
the bottom, and the reply box after it. Mail keeps the choice in the
`cloud_mail_workspace` cookie (`replyPosition`, default `top`), and the server
renders it, so the first frame already shows the box in its place. On top, the box
opens at one fixed height from placeholder to loaded draft, so a late draft or
signature never moves the messages; a long text or signature fades out at that
height, and the box grows to its content once you click, focus or drop a file in it.
Internal notes stand at their time between the messages as centered yellow
tiles marked **internal**; notes that automations write look the same. The
summary is one collapsible row above the timeline. An open message shows its
attachments as tiles after its body; the Lightbox steps through every
attachment of the conversation, and from two attachments on **Download all**
packs them into one ZIP. A click on a sender opens a card with the contact
from the contact directory, up to five earlier conversations with that
sender, and the sender actions. Each message's **…** keeps **Technical
details** (headers and source). A person who had arranged their own toolbar
before sees once where their actions went, and everyone sees once that notes
moved into the timeline; Mail stores both hints per person and mailbox.

Signed-in users can choose **New mailbox**; after creation, its delivery
settings open before you enter the mailbox. If settings cannot load, the
mailbox opens directly.

## Use Mail

Opening a conversation checks its current read state, flags, folders, and message
count across the entire thread, even when the reader loads only its newest 100
messages. Changes to older messages therefore also refresh the list row before
automatic marking as read.

- Read complete conversations and search synchronized message and attachment
  content across a mailbox. Pull the conversation list down at its top, by
  touch, mouse drag, or trackpad overscroll, to fetch new mail.
- Organize provider mail with folders, read state, flags, archive, junk, and
  trash actions.
- Assign conversations, maintain a shared summary, leave internal comments,
  browse by local tag, and mark work done while Mail derives whether the next
  step needs action or is waiting for a reply.
- See meaningful status, assignment, tag, and summary changes quietly
  in the conversation at the time they happened.
- Continue the newest unfinished conversation draft directly from the reader.
- Compose and schedule messages through verified sender identities. The
  paperclip attaches files from this device or, when Cloud apps offer files,
  from one of them, such as Files. Attachments from an app arrive as copies
  and follow the same upload limits as files from the device.
- Review detected mailing lists and safely request unsubscribe or clean up existing messages when permitted.
- Use reviewed mailbox **Code** for recurring work. Preview a real message without effects, then activate deliberately. Existing messages can be processed with bounded catch-up.

Provider folders and message flags can appear in other mail clients. Cloud-only
collaboration fields stay in Mail.

## How messages join conversations

Mail uses reply headers and provider threads to find conversations in the same
mailbox. A new message joins only when its sender already appears in From, To,
Cc, or Reply-To of an earlier message, belongs to the same mailing list, or is
the mailbox itself or a configured sender alias. Bcc recipients of the mailbox's
own sent messages count too. Mailing-list replies need a matching list identity
and the same `List-Post` email address on both messages. The posting address must
be outside this mailbox and its aliases; To and Cc do not establish this match.
Mailing-list replies from people not yet in a conversation are grouped but do not
reopen it. They keep its current status and Show later time, including later
replies grouped only through the list.
Mailbox automations also skip changes to status, Show later and assignment for
these replies. The automation log explains the skipped steps. Reading and
tagging steps can still run.

This rule also applies when replies synchronize before the original; Mail uses
the participants of the messages already stored. An original arriving later can
also join when a stored reply sent by this mailbox directly replies to its
Message-ID and has a matching, nonempty subject.

A reply from a known participant can keep its conversation when its subject
changes or is empty, if it refers to a stored message. Grouping by subject alone
needs a matching, nonempty subject. Common reply and forward prefixes and leading
list or gateway tags do not change that match. Tags containing a digit or `#`
remain part of the subject comparison.

Previously stored subjects are not recalculated during the upgrade. Replies that
only match by subject may therefore start a new conversation with older threads.
Replies quoting a stored message are unaffected.

Replies from new people, such as a colleague who received a forward, start a
separate conversation. Other mail that refers to a conversation no longer reopens
or unsnoozes it. Use manual merge when the conversations belong together.
Existing conversations are not regrouped, including when threads are rebuilt.

## Understand the Mail model

| Resource | Responsibility |
| --- | --- |
| Mailbox | One connected email account with provider settings and its own access rules |
| Conversation and message | A synchronized thread and its individual received or sent messages |
| Sender identity and draft | Verified sending context and message content before delivery |
| Collaboration state | Editable summaries, assignees, comments, local tags, reminders, and a derived next step with manual Done |
| Mailbox Code | Reviewed handlers for incoming mail, with preview, catch-up, and visible runs |

The email provider remains the source for portable mail state. Mail keeps a
synchronized Cloud copy for search, collaboration, durable commands, and
observable delivery. Credentials and refresh tokens are stored as write-only
secrets.

## Understand the working model

We recommend **Needs action** as your inbox: the work status (**Needs action**, **Waiting for reply**, **Done**) is your queue; folders are filing.
Incoming mail normally sets **Needs action** and clears **Show later** once Mail loads it or gives up loading it, whatever its folder. Mailing-list replies grouped from people not yet in the conversation keep its status and Show later time. A confirmed human reply sets **Waiting for reply**.
Moving, archiving, filing, and marking read change no work status. Follow-up and assignment views span folders; see [Choose where a folder's mail appears](#choose-where-a-folders-mail-appears) for folder visibility.
**Assigned to me** and **Unassigned** leave out **Done** and **Later** conversations.

### Finish work and keep the provider Inbox in step

Mark **Done** in the head of the conversation, with `cld mail done <conversation-id> --mailbox <mailbox>`, `cld mail conversation update <id> --revision <r> --done`, `POST /api/mail/mailboxes/{mailboxId}/conversations/completion`.
Done updates only Cloud collaboration state and activity, clears **Show later**, and sends no provider command. It does not archive, move, or mark read. Other mail clients still show the email in the provider Inbox.

To also clear that Inbox, choose **Archive**, run `cld mail archive <conversation-id> --mailbox <mailbox>`.
The archive command takes up to 50 IDs and acts on Inbox messages unless `--in` names another folder. On Gmail, it removes only the Inbox label. Archiving keeps the work status; it never marks Done.

### File noise and keep important mail visible

Use the mailbox **Code** page for recurring actions such as marking newsletters
read and moving them to a folder. Ask Gustav to rebuild exported rules as Code,
review the proposed effects, and preview a real message before activation.
Use bounded catch-up for existing mail. See
[Mail automations with Code](/en/docs/platform/mail-code-automations).

### Choose the right follow-up and mailbox pattern

- **Show later** (`cld mail conversation update <id> --revision <r> --snooze-until <ISO>`) hides a conversation in **Later** until that time, then returns it with the same status; new incoming mail ends it earlier, and Done cannot be snoozed.
- A personal reminder (`cld mail reminder set <id> --due <ISO>`) is private, sends you a Cloud notification when due, and changes no status.
- A saved view (`cld mail saved-view create`, **Settings → Organization**) filters folder, assignee, next step, local tag, and Later, for example “Needs action + tag Priority”; it filters the same status, without creating a separate queue.

For a personal mailbox, work from **Needs action**. Automations mark noise Done and file it. Mark Done when finished; also archive if you want another mail client's Inbox clean. **Waiting for reply** follows automatically; use **Show later** for date-dependent work.

For a shared mailbox, use **Unassigned** with **Needs action** as team intake. Assign an owner with **Assign**, `cld mail assign <id> --to <user>`, or reviewed Code. Each person works from **Assigned to me**; the owner's confirmed reply sets **Waiting for reply**, and the owner marks **Done**. For team folders outside shared lists, use [**Only in the folder**](#choose-where-a-folders-mail-appears).

### Make a clean start with old conversations

For thousands of old Needs action conversations, choose a mailbox or folder and a cutoff. This Bash loop needs `jq` and keeps newer mail in Needs action:

```bash
mailbox=Personal            # or a folder: "Personal:Newsletters"
before=2026-09-01           # keep newer conversations in Needs action
cursor=
while :; do
  page=$(cld --json mail ls "$mailbox" --view needs_action --limit 100 ${cursor:+--cursor "$cursor"}) || break
  jq -r --arg before "$before" '.items[] | select(.latestMessageAt < $before) | .id' <<<"$page" \
    | xargs -r -n 50 cld mail done --mailbox "${mailbox%%:*}"
  cursor=$(jq -r '.nextCursor // empty' <<<"$page")
  [ -n "$cursor" ] || break
done
```

Lists are newest first by `latestMessageAt` and page by position, so marking a page Done does not shift the next page; pass the same scope and view with `--cursor`. To finish every conversation in the view, drop the `select(...)` filter. Each `done` call takes up to 50 IDs, covers messages Mail still loads, and exits 1 when an ID reports `not_found`.
Done changes nothing at the provider. To also empty the provider Inbox, run `cld mail archive` with the same IDs; an ID without Inbox messages reports an error and the command exits 1.

## Choose where a folder's mail appears

Each folder has one display setting, the same for everyone in the mailbox:

| Display | Sidebar | All mail, work views, and their counts | Search and saved views |
| --- | --- | --- | --- |
| Everywhere (`everywhere`) | Shown | Included | Found |
| Only in the folder (`folder_only`) | Shown | Left out | Found |
| Hidden (`hidden`) | Hidden | Left out | Found |

Use **Only in the folder** for shared or team folders whose mail should not
fill the shared work lists. The folder itself still lists its conversations and
counts its unread mail, and **Assigned to me** and **Send problems** keep every
conversation. Search results from the API, `cld`, and agent tools name the
folder each result is filed in. The views left
out are All mail, Needs action, Waiting, Later, Done, Unassigned, Recently
active, and the cross-mailbox overview; agent tools follow the same rule.

A subfolder uses its parent's display when that one is stricter: it can keep
more mail inside, never less. A conversation leaves those views only when one
of its messages lies in an **Only in the folder** or **Hidden** folder and none
lies in an **Everywhere** folder. Sent, Drafts, Trash, Junk, and the provider's
collections such as Gmail's All Mail, Important, and Starred do not count. With
Gmail, a conversation labelled only `Shared` stays in that folder although it
is also in All Mail and holds your reply in Sent; once a message of it arrives
in the Inbox, it appears everywhere again.

Mailbox administrators change the display with
`PATCH /api/mail/mailboxes/{mailboxId}/folders/{folderId}` and
`{"display": "folder_only"}`, `cld mail folder display set folder_only <folder-id>`,
or the agent action `folder.display.set`. In Mail, they choose it under
**Settings > Folders**, where selecting a folder opens the three displays with
a short explanation and the folder's actions, and subfolders show the display
they inherit. The sidebar marks each folder set to **Only in the folder**, the
phone navigation names it below the folder, and
All mail and the work views name such a folder in a hint until the person
dismisses it in that browser. Sent, Drafts,
Trash, Junk, and provider collections cannot be set to `folder_only`, because
they never decide where mail appears; a parent's **Only in the folder** changes
nothing for them, and only **Hidden** takes them out of the sidebar. `GET /api/mail/mailboxes/{mailboxId}/folders`
and `cld mail folders` show each folder's own display, the effective one, and
the parent it comes from. Newly discovered folders show their mail everywhere,
whether or not the account subscribes to them.

## Keep conversations that must not be deleted

Some mail is evidence, for example that a customer was informed. Anyone who can
write in a mailbox can **Keep** a conversation; the lock it gets protects the
whole conversation, including replies that join it later and messages that are
split off or merged elsewhere; the conversation that receives them becomes kept
too. While a conversation is kept, Mail refuses to delete its messages, to move
them to Trash, Junk, or Drafts, or to delete a folder that holds them, with
status 409 and the code `CONVERSATION_KEPT` (for a folder,
`FOLDER_HAS_KEPT_CONVERSATIONS`). A folder counts as Trash, Junk, or Drafts by
the provider's role or by the role configured in Mail; Drafts is included
because Mail imports what lands there as drafts, and discarding a draft deletes
it on the server. The check sits where every Mail command is
created and again right before the mail server is changed, so the web app,
selections, Code, the API, `cld`, and the Assistant
all get the same answer, also for a delete queued shortly before the keep.
Archiving, moving between other folders, marking, and replying stay allowed.
Cancelling a scheduled message also stays allowed, because it was never sent;
if it was the conversation's only message, the conversation and its keep end
with it, and the audit log records the cancellation as
`mail.scheduled_send.cancel`.

Mail already stores the original source and the decoded attachments of every
message it loads. Keeping a conversation loads its remaining messages first and
retries messages whose loading failed earlier, except those over 128 MB. When
another client or the server deletes a kept message, or a delete that Cloud
started just before the keep finishes, Mail keeps showing its copy in the
folder where it was last, marked as deleted on the server. The copy can be read,
searched, and exported as `.eml`. Conversation actions (archive, move, mark)
change it in Cloud only, next to the commands for the server's messages; a
command for that one message on the mail server, such as
`cld mail message delete`, reports `KEPT_COPY_ONLY`. A message the server
deletes before Mail could load it, for example while the mailbox is paused or
its folder is not synchronized, or one larger than 128 MB, has no Cloud copy.
When another client deletes a whole folder, Mail shows the folder as missing
and keeps its messages there, without the deleted-on-server mark.

Only mailbox administrators (**Manage**) lift the protection, after a
confirmation that names the consequence: the conversation can be deleted
again, and messages of which only Cloud's copy remains disappear from the
mailbox; keeping it again later does not bring them back. Keeping and lifting
are recorded in the conversation activity and the audit log
(`mail.conversation.keep`, `mail.conversation.keep.release`). A keep that a
merge, split, or reassignment carried into another conversation is recorded
there as `mail.conversation.keep` by the person who moved the messages, with
`carriedFrom` naming the source conversation. There is no retention date.

| Surface | Keep | Lift |
| --- | --- | --- |
| Web app | **More conversation actions > Keep** | **Stop keeping**, or the **Kept** chip |
| API | `PUT /api/mail/mailboxes/{mailboxId}/conversations/{conversationId}/keep` | `DELETE` on the same path |
| `cld` | `cld mail keep <conversation-id>...` | `cld mail unkeep <conversation-id>` |
| Capabilities | `conversation.keep` | `conversation.keep.release` |

The **Kept** view (`view=kept`, `cld mail ls --view kept`) and the search
condition `{"type":"kept"}` list a mailbox's kept conversations from every
folder, newest first. Conversation rows carry `kept`, messages carry
`deletedOnServer` (with `remoteAvailable: false`), and `conversation.read`
names who kept the conversation and since when. See
[Mail storage for kept conversations](/en/docs/operations/deployment-requirements#mail-storage-for-kept-conversations)
for the storage this takes.

## Delete and restore a mailbox

The Mail overview lists your mailboxes in a sidebar with their unread and
needs-action counts; opening one enters its workspace. Inside a mailbox the
same sidebar names the other mailboxes without counts, so opening a mailbox
never waits for the cross-mailbox counts; the open mailbox shows its folders
with live counts, and its pin and hide sit under **…** on its row. The page itself is the
cross-mailbox focus queue (for me, unassigned, waiting, all active) with
**Compose** as its primary action.

People can pin a mailbox to the top of that sidebar or hide one they rarely
need. A hidden mailbox moves to a collapsed **Hidden mailboxes** section, and its
conversations leave the focus queue and its view counts; it stays connected and
opens directly. Mail stores pins and hidden mailboxes per principal, so they
apply on every device and never change what others see. A service account or
agent keeps its own lists, like a person, and a personal API key uses its
person's lists. Each list holds up to 200 mailboxes the principal can still
read; a mailbox whose access ends drops out of the lists and returns with the
access.

`GET /api/mail/mailboxes/preferences` reads the lists, and
`PATCH /api/mail/mailboxes/{mailboxId}/preference` pins or hides one mailbox;
`cld mail mailbox preferences|pin|unpin|hide|unhide` wraps both. The focus API
and `cld mail focus` cover every readable mailbox; pass the hidden ones as
`excludeMailboxIds` to get the overview's queue.

Open **Recently deleted mailboxes** at the bottom of that sidebar to load
mailboxes you can restore. The list loads on demand and supports retry and
pagination.

Moving a mailbox to **Recently deleted** pauses its transport and retains its
Cloud data. It does not delete provider mail. A mailbox administrator can
restore it, but synchronization stays paused until the connection and mailbox
health have been checked and synchronization is explicitly resumed.

Back up Cloud's Postgres data, including Mail attachments and collaboration
history. Reconnecting the email provider does not restore Cloud-only data.
See [Deployment requirements](/en/docs/operations/deployment-requirements)
for the backup boundary.

## Assign conversations and limit access to them

A conversation can have up to 20 assignees: people, agents, or standalone
service accounts. An account with mailbox-wide Write or Admin access can
assign them by name. Eligible accounts have direct or local-group access;
public and authenticated audiences do not enumerate assignees. Each newly added person gets one notification per request;
machine accounts do not receive personal notifications. **Assigned to me** lists the conversations a person is one of the
assignees of, and **Unassigned** the ones without an assignee who can still
work on them. Only accounts being added must have access; someone whose access
ended stays assigned until removed, also when others are added. The API takes
`assigneeUserIds` (user or service-account UUIDs) with the modes `add`, `remove`, and `replace` on
`POST /api/mail/mailboxes/{mailboxId}/conversations/assign`,
and replaces the whole set with `assigneeUserIds` on the collaboration
`PATCH`. Lists, search, and focus items report `assigneeUserIds`; collaboration reports `assignees`.
Merging two conversations keeps the assignees of both, and splitting one gives
the new conversation the same assignees.

The API marks up to 50 visible conversations of one mailbox done or reopens
them with `POST /api/mail/mailboxes/{mailboxId}/conversations/completion`
and `{ "conversationIds": ["<id>"], "completion": "done" | "open" }`.
It needs write access, including assigned-only write access, and no revision.
Results follow request order; each reports `ok` with `workStatus` and
`revision`, or `not_found` for missing or invisible conversations.

Next to View, Edit, and Manage, a mailbox grant for a person, group, agent,
or standalone service account can cover only its assigned conversations: **View assigned only** (`read`)
or **Edit assigned only** (`write`). The access API takes it as
`"scope": "assigned"` on `POST` and `PATCH /api/mail/mailboxes/{mailboxId}/access`
and returns it on each such entry; a `PATCH` without `scope` keeps the grant's
scope. `cld mail access grant|set` and `cld mail admin mailbox access grant|set`
take `--scope assigned`, and `cld mail ls` shows each mailbox's scope:

```bash
cld mail access set <mailbox-id> --group "Reply Team" --permission write --scope assigned
```

Accounts with assigned-only access:

- see no mail until a conversation is assigned to them, then that
  conversation with all its messages, including later replies;
- see only the folders that hold one of their conversations, and counts,
  search, the overview, live updates, Assistant actions, and `cld` cover only
  their conversations;
- with `read`, comment; people can also set personal reminders and show that they are viewing;
- with `write`, also reply and forward with drafts, attachments, and scheduled
  sends, change mail state, move, delete, choose existing tags, edit the summary,
  and mark done or snooze their conversations, but never compose new mail or
  recover a failed delivery as a new message, assign anyone, use the mailbox's
  recipient suggestions, manage tags, folders, or settings, or merge and split
  conversations.

Every other conversation, message, draft, and attachment answers 404 to them,
as if it did not exist, and they see and cancel only the commands they started.
A reply draft or scheduled send disappears for them, and a scheduled send no
longer goes out, once the message it answers or sends moves to a conversation
they cannot see.
A link to a folder without one of their conversations opens that folder empty,
while a link to a folder that does not exist opens the mailbox, so such a link
tells them only that the folder exists, never its name or content. When an
assignment ends, access ends at once: lists,
open views, search, attachment downloads in progress, reminders, and queued or
scheduled actions they started for the conversation stop. A person with
mailbox-wide access keeps it; an additional assigned-only grant changes
nothing. Machine accounts remain capped by credential scopes,
and disabling an account ends its access.

## Mail automations use Code

Guided incoming rules, YAML workflows, their timers and backfills, and rule
Undo/Redo have been retired. Automatic replies, including out-of-office,
office-hours and reference acknowledgements, have been removed without replacement.
Earlier rule logs and runs remain read-only under **Retired rule history**.

For new automation, open the mailbox **Code** page. Review its source and grants,
preview a chosen message without effects, then activate it. Catch-up processes a
bounded selection of existing messages with visible progress and cancellation.
Failed runs remain visible for deliberate replay; inspect completed effects
before replaying. See [Mail automations with Code](/en/docs/platform/mail-code-automations)
and the [upgrade guide](/en/docs/operations/mail-automation-upgrade).

## Format outgoing messages

Markdown messages keep horizontal rules (`---`), strikethrough (`~~old~~`),
and left, center, or right table-column alignment in previews and sent HTML.
Table separators use `:---`, `:---:`, or `---:` for alignment. The same rules
apply to signatures, inserted snippets, and copies in the provider's Drafts
folder. A mailbox's custom CSS can override the default table alignment.

Mail displays formulas such as `=SUM(Amount)` as text and never calculates
them. Math source such as `$x^2$` also stays literal. The text alternative
keeps formula source; a draft in plain-text format keeps its body unchanged.
Notebooks continues to calculate its table formulas.

If a row has more cells than the table header, preview and sending stop with
**Check table**. Add the missing columns to the header and separator before
sending. This keeps extra cell text from disappearing in the email.

When a new message first saves as a draft, the editor keeps focus and the cursor
stays in place. If your Cloud sign-in expires, the composer keeps your text and
shows **Sign in again**. That action returns to the same draft after sign-in
and restores unsaved changes kept in this browser.

## Write in the conversation

Replies and forwards are written in the conversation, not on a separate page.
The reply box stands open at the place the browser chose (see the reader above);
**Reply**, **Reply all**, **Forward**, a quote, and the **R** key all write into it.
Focusing an empty reply keeps its starting height; longer replies grow with their content.
Opening the conversation prepares a seed (`draft-seeds`); the first typed
character creates the shared draft (`materialize`).
A conversation has one reply draft. Reply, Reply all and Forward use the same
draft; content-free creation returns its current content. Supplying new content
when it already exists returns a conflict instead of dropping that content.

- The URL carries the open reply draft as `?conversation=…&draft=`, so reload
  and Back open it again. Old `/compose/:draftId` links open the conversation
  with the draft; drafts with an open approval and drafts that are no longer
  open keep the compose page.
- Opening another conversation saves typing the autosave has not sent yet
  before Mail releases the editing lease.
- **Full screen** moves the list aside and is remembered per
  browser; from 1500 px of reader width, the history stands beside the draft.
- **Preview** shows the mail as it arrives, with the mailbox's design; the
  editor keeps Cloud's calm style.
- A reply offers **Attach quote** for its source message. The draft stores
  `quoteSource: { locale, timeZone }`, and the quote goes out after the
  signature with that person's date format.
- A Gustav suggestion (`suggestion: true`) opens in plum until someone edits it.

## New messages in floating windows

**Compose** (and `mod+alt+n`) creates the draft first and opens it as a
`FloatingWindow` from `@k2b/ui`, docked at the bottom end of the Mail area. The
list and the open conversation behind it stay usable; several windows can be
open, and minimized ones line up as bars at the bottom. The window's head shows
the subject (else "New message") and the save status; on a phone it is a
full-screen sheet with **Send** in its head.

- **Close** saves and releases the draft; a notice says it waits in **Drafts**
  and **Open** brings the window back. A new message in **Drafts** opens as a
  window. **Send** and **Send later** close the window; the notice offers
  **Undo** or **Change**, which cancel the queued send (`scheduled-sends/:id/cancel`
  with `disposition: "draft"`) and reopen the window. A failed send keeps the
  window open with the reason in its bottom bar and **Send again**.
- Open windows are a state of the tab: `sessionStorage` remembers draft IDs,
  state, and place per mailbox, so a reload or a return from another app opens
  them again. Drafts that are gone by then are dropped quietly. Nothing is stored
  on the server.
- `?draft=<id>` without a conversation opens that draft's window and leaves the
  URL. `/app/mail/compose` (with `mailto=` and `autostart=1`) creates the draft
  and opens Mail with its window; `/compose/:draftId` of a new message and every
  `?window=1` link open the draft's window.

When a conversation already has a reply draft, Reply, Reply all and Forward
open that draft and switch its mode. Replying to selected text opens it without
inserting the selection, so existing text stays intact. If another draft appears
while a new seed is being saved, Mail keeps the local text as a recovery copy and
offers the existing draft. Retrying your own seed after a lost response resumes
the same draft and saves later edits normally.

## Write signatures and snippets

The draft shows the chosen signature as a fixed block after your text, exactly
as Mail inserts it at send (`POST /mailboxes/:id/compose-signature`). The
signature button in the draft's tools switches it.
New messages, replies, and forwards start with the sender's default; a personal
default takes precedence over the mailbox default. Choose another signature or
**No signature**. Switching the sender switches to that sender's default.

Tables in formatted messages also have readable columns and rows in the
plain-text alternative. Links keep their destinations. Plain-format signatures
and snippets preserve their table structure too.

Signatures stay separate from the editable text. Preview and the sent message
show the signature after your text. When you write above a quoted reply or a
forwarded message, the signature goes between your text and that message. The
copy in the provider's Drafts folder contains only your text, so add a
signature yourself if you send the draft from another mail program. Opening an
older draft moves a recognized signature out of the text into the signature
choice. Mail still warns before sending about placeholders left in the text.

Use Markdown and Liquid in signatures and snippets. Type `/` to insert snippets
only. Mail fills in snippet values when you insert them; signatures keep their
variables until preview and send.

Each mailbox can have one logo. In Mail, open the mailbox's **Settings → Writing → Logo**
to upload or replace it, change its display width or alt text, or remove it after
confirmation. These changes require **Manage** access; people with **Edit** access
see the logo and its values read only. Changing the width or alt text stores a new
version with the same image. If another administrator changed the logo, saving
or removing the old version reports a conflict. **Load current logo** shows the
new image while keeping your width and alt text; review them before saving again.

The API exposes `logo.versionId`. Send it as `expectedVersionId` with a PUT,
or as a query parameter with DELETE, to reject a stale write with HTTP 409.
PUT accepts `null` to require that no logo exists. Omitting the precondition
keeps unconditional replacement available for clients uploading a new file.

Alternatively, upload it with
`cld mail compose logo set --file logo.png`.
Use `{{ mailbox.logo }}` in any signature to place it in new messages,
replies, forwards, and older signatures still marked in the body. Mail sends
the logo as an inline image part referenced by `cid:`, never as a remote link.
The API, CLI, and composer previews show the same image bytes. In plain text,
the placeholder becomes the logo's alt text. In snippets it stays empty.
Use the logo tag alone: filters, conditions, and assignments using `mailbox.logo`
are rejected. Whitespace variations such as `{{mailbox.logo}}` and
`{{- mailbox.logo -}}` are supported. Each image occurrence counts toward the
same preview and send size limit; reduce repeated logos if the message is too large.

Upload a PNG or JPEG of at most 100 KiB (102400 bytes) and 1200×400 pixels.
Mail removes private image metadata, including camera and GPS details, before
storing the logo. JPEG files marked as rotated are rejected; save the image upright first.
Display width defaults to 200 px; `--width` accepts 1–600 px. Alt text is
required and defaults to the trimmed mailbox name; use `--alt` to change it
(1–200 characters, no control characters). `cld mail compose logo get` shows
the current logo; `cld mail compose logo remove --yes` removes it. Without a
logo, the placeholder stays empty and preview warns that the logo is missing.
The provider's Drafts copy has no signature and therefore no logo. A message
keeps the logo it had when it was queued for sending, including scheduled
messages and retries, even if an administrator later replaces or removes the logo.

API and Assistant clients choose the signature with `signatureTemplateId` on
draft create, update, or patch. Pass a template ID for that signature or `null`
for none. Omit the field to use the sender's default on create or keep the
current choice on update or patch. Never write a signature into the body.

| Variable | Value |
| --- | --- |
| `actor.display_name` | Name of the person who previews or sends the message, or inserts the snippet; a user-bound service account uses the name of its user, another service account its own name, other automations "Mailbox automation" |
| `actor.email` | Email address of the person in actor.display_name; empty when there is none |
| `sender.display_name` | Display name of the sender identity, or its address when it has no name |
| `sender.email` | From address of the sender identity |
| `sender.reply_to` | Reply-To address of the sender identity; empty when not set |
| `mailbox.logo` | The mailbox logo as an inline image in signatures; empty when the mailbox has no logo and in snippets |
| `mailbox.name` | Mailbox name |
| `mailbox.description` | Mailbox description; empty when not set |
| `message.subject` | Subject of the draft |
| `message.to` | List of To addresses |
| `message.cc` | List of Cc addresses |

For example, write this signature:

```liquid
Best regards
{{ actor.display_name }}
{{ mailbox.name }}
```

To separate the addresses in `message.to` and `message.cc`, use `join`:
`{{ message.to | join: ", " }}`.

## How Mail fits Cloud

Mail owns mailbox synchronization, conversations, drafts, sending, and mailbox
automation. Cloud supplies identity, resource access, encrypted settings,
notifications, workflow infrastructure, application discovery, and shared
administration surfaces. Mail also integrates with Spaces for calendar
invitations without turning Mail into the calendar owner.

Exchange and Teams invitations can be previewed, imported, and answered with
their Windows time zones. For `cld mail calendar respond`, pass `--space` to
choose a destination, or use the mailbox's calendar default. If neither is
set, Mail uses the invitation's linked Space and checks current write access.
The command creates an editable response draft; send it to notify the organizer.

## Choose the contact directory

Mail reads recipients and participant contacts from the built-in
[Contacts](/en/apps/contacts) app by default; a new or upgraded installation
needs no configuration. Cloud administrators can switch to another application,
for example a customer-management app that implements the
[contact-directory contract](/en/docs/platform/contact-directory).
**Administration → Mail** shows the current app and whether it uses the
Contacts defaults or a custom mapping; **Configure** opens the editor.

The editor stores six Mail settings. Each capability list offers only
capabilities whose published schemas match the contract, and **Save** rejects a
mapping Mail cannot use with a message on each affected field. **Use Contacts
defaults** restores the built-in mapping.

Administrators can do the same from a terminal. `cld` sends the mapping to the
same server check and exits with status 1 and the same issues when Mail cannot
use it:

```bash
cld mail admin contact-directory show
cld mail admin contact-directory candidates --app crm
cld mail admin contact-directory set --app crm --suggest customer.suggest --resolve customer.match --no-read --no-books --no-create --yes
cld mail admin contact-directory reset --yes
```

If Mail cannot read a saved directory setting, the dialog lists that setting
under **Stored settings cannot be read**. Select **Replace stored value** only
for values you want to replace. Unselected unreadable settings stay in storage;
failed saves keep the dialog, draft, and replacement choices open.

A directory update locks the mapping, reads its current values, validates the
combined provider and functions, and commits all supplied settings together.
Concurrent partial updates cannot combine functions from different providers.
If a value becomes
unreadable while the dialog is open, its replacement checkbox appears after
the rejected save; the draft and existing selections remain available.

`show --json` includes `unreadable` by setting name. `set` preserves omitted
functions when the app stays the same. Replacing a supplied unreadable value
requires `--replace-unreadable`; `reset` needs that flag as well when defaults
would replace unreadable values. API updates may omit unchanged fields and
accept `replaceUnreadable` as an array of the supplied setting names.

| Setting | Default | Required |
| --- | --- | --- |
| `mail.contact_directory.app` | `contacts` | Yes |
| `mail.contact_directory.suggest` | `contact.suggest` | Yes |
| `mail.contact_directory.resolve` | `contact.resolve` | Yes |
| `mail.contact_directory.read` | `contact.read` | No; empty disables **Compose email** from a contact reference |
| `mail.contact_directory.list_writable_books` | `book.list` | No; together with `create` |
| `mail.contact_directory.create` | `contact.create` | No; empty hides **Add to contacts** |

Mail calls the selected app as the requesting person, so that app's
permissions decide which contacts appear. When the selected app is not installed
(not registered), Mail hides contact features without an error. Recipient
suggestions still come from the mailbox. The sender card shows the address and
Mail's own actions. **Administration → Mail** still reports the missing app.

When a registered app stops briefly or returns data that no longer matches the
contract, the sender card shows that the contact could not be loaded, with **Retry**.
Recipient fields still offer mailbox addresses.

### Mailbox recipient suggestions

While you type in **To**, **Cc**, or **Bcc**, addresses from the mailbox appear
as soon as they arrive, marked with a mail icon. Contact-directory suggestions
join them when ready and appear first; a slow or failed source does not delay
the other source. Your highlighted address stays selected when results arrive.
They work without the Contacts app. Duplicate addresses appear once. The arrow
keys highlight a suggestion and Enter adds it.

`GET /api/mail/mailboxes/:mailboxId/recipient-suggestions?query=ada&limit=8`
returns `{ items: [{ address, displayName, lastSeenAt, writtenTo }] }`.
It requires mailbox-wide read access. Assigned-only access gets `403`.
Users and service accounts use the same route and permission check.

The query has 2–320 characters after trimming. The limit defaults to 8 and has
a maximum of 20. Mail reads the newest 2,000 messages of the mailbox. Within
them, it skips messages with no live placement or with any live Junk or Drafts
placement, so those messages still count toward the 2,000. It also skips this
mailbox's sender and reply-to identities. Addresses the mailbox wrote to come
first; recency and frequency decide the remaining order. Older correspondents
come from the contact directory.

## Related developer documentation

Developers can read [Resource authorization](/en/docs/identity/authorization),
[Notifications](/en/docs/platform/notifications), and
[Mail automations with Code](/en/docs/platform/mail-code-automations) for the shared
contracts Mail adopts.

## Automate Mail from the terminal

`cld mail` covers everyday mail with the same short verbs as other Cloud
modules. A mailbox is its ID or exact name, and a folder is
`<mailbox>:<path>` with `/` between folders, the same path the web app shows.
Conversations, messages, and drafts are their IDs. A name or path that matches
several resources fails with status 409 and lists every candidate; Mail never
picks one:

```bash
cld mail ls --json
cld mail ls "Support:Projekte / 2025" --view mine --json
cld mail show <conversation-id> --json
cld mail cat <message-id>
cld mail search --any "renewal" --json
```

Triage takes up to 50 conversation IDs at a time. Archive, move, read, flag,
and trash act on the conversation's messages in the Inbox unless `--in` names
another folder:

```bash
cld mail assign <conversation-id> <conversation-id> --to me
cld --json mail done <conversation-id> <conversation-id>
cld mail reopen <conversation-id>
cld mail archive <conversation-id> <conversation-id>
cld mail mv <conversation-id> --to "Support:Projekte / 2025"
cld mail tag add <conversation-id> --tag Priority
cld mail rm <conversation-id> --yes
```

`assign --to maria,me` adds people to the conversations and keeps the others;
`--replace` replaces them, `--remove maria` removes one, and `--to none`
removes everyone. `cld mail conversation users` lists who can be assigned.

`done` and `reopen` need no revision. Done also covers messages Mail still
loads. Each result reports `ok` with the resulting status and revision, or
`not_found` for a missing or invisible conversation. Partial results exit with
status 1. For bulk cleanup, see [Make a clean start with old conversations](#make-a-clean-start-with-old-conversations).
Lists return `items` and `nextCursor`; pass `--cursor` to read another page.

API clients can undo the move commands returned by a conversation action with
`POST /api/mail/mailboxes/{mailboxId}/conversations/{conversationId}/actions/undo`
and `{ "commandIds": ["<command-uuid>"] }`. The request requires write access
and a visible conversation, and accepts at most 500 command IDs, the bound for
one conversation action. Every command must be a move by the requesting actor
for a message of that conversation in that mailbox; otherwise the whole
request is refused. Resource IDs are public short IDs; command IDs remain UUIDs.

Results follow the requested order. `cancelled` means the queued move was
stopped before it ran; `reversed` includes an inverse command's `id`, `state`,
and `code` to follow through command outcomes. Mail records an accepted Undo
per command. `pending` means the server finishes it itself once the original
move settles and its destination copy is known; the client may stop asking.
When the provider did not report the new copy, Mail finishes after a folder
sync, within about a minute of that copy appearing. A recorded Undo finishes
within 15 minutes of the first request; otherwise it answers `unavailable`,
also when the original settles later. A paused or disconnected mailbox keeps
it `pending` within that window.
A failed or cancelled original resolves as `not_applied`. Repeated requests
and concurrent clients get the same single inverse. `unavailable` also means
Mail cannot safely reverse the move, for example because it needs attention
or current access or keep rules refuse the inverse. Each
inverse is queued independently, so one refusal does not prevent the others.

Reply and Reply all also open for messages addressed only to the mailbox's own
verified identities. When no external recipient remains, the To field starts
empty. You can save a draft without recipients and add them before sending.
The reply box, API, CLI and Assistant use the same rule.

`reply` and `forward` create a draft from a conversation's latest message, and
`send` sends a draft:

```bash
cld mail reply <conversation-id> --body "Thanks, it is on its way." --json
cld mail send <draft-id> --wait
```

A successful `cld mail draft update` returns the saved revision; `cld mail send`
reads that revision automatically. Recipient names are optional.
If shared draft preparation returns `DRAFT_DOCUMENT_UNAVAILABLE` (503), nothing
was queued. Editing can remain locked for up to a minute while the interrupted
attempt expires. Reopen and review the current draft before sending again.
Preparation may have saved edits already accepted from another editor.
Pruning saved draft history does not change its content revision or invalidate the saved content.
Known draft errors retain their codes and status. `DOCUMENT_FROZEN` (409) means
another preparation holds the temporary lock; review the draft again after that
attempt finishes or its lock expires within a minute.

Administration, providers, identities, automations, and operator commands keep
their group names, such as `cld mail admin` and `cld mail provider`. Run
`cld mail help` for the full list. The renamed commands are listed in
[Deprecations and migrations](/en/docs/reference/deprecations-and-migrations#mail-cli-commands).

`--any` searches every indexed Mail field, including text extracted from
supported attachments in a traced background job. Attachment matches identify
the file and show a bounded excerpt; an explicit body search excludes
attachment text, and `--attachment-name` searches only filenames.

Workspace list rows with image attachments include `imageAttachments` (at most
three public message and attachment ID pairs) and, only when there are more,
`imageAttachmentCount`; rows without images leave both out. Conversation rows cover all
visible messages, newest first, then MIME attachment order, counting repeated
checksums once. Message rows cover only that message. Qualifying files are JPEG,
PNG, GIF, or WebP from 4 KiB through 25 MiB; inline parts with a content ID are
excluded. A failed image lookup leaves the list available without image metadata. The
Mail workspace no longer draws these thumbnails in its rows; the fields remain for
API clients.

`GET /api/mail/mailboxes/:mailboxId/messages/:messageId/attachments/:attachmentId/thumbnail`
uses the same access check as opening the attachment. It validates the declared
image type against the bytes and returns a JPEG or PNG fitted within 96×96 pixels
and 48 KiB. The response is private with an `ETag` and `no-cache`: the browser asks again
every time, and an unchanged image answers 304 after the access check. Invalid images,
unsupported files, and preparation failures return an error so the client can show
an image icon instead. GIF and WebP thumbnails use the first frame.

Mail content operations use distinct paths for inline text and original files:

| Capability | Result |
| --- | --- |
| `mail.message.content.read` | A UTF-8 page of plain message text in `data.text`. |
| `mail.attachment.text.read` | A UTF-8 page of extracted Markdown in `data.markdown`, with extraction status. |
| `mail.attachment.content.read` | The original attachment as a binary stream; Code receives a `FileRef`. |

`mail.attachment.read` returns metadata only.

Agents and other Cloud clients can inspect one attachment's current extraction
status and page through already persisted text with the public Mail Capability:

```bash
cld capabilities query mail attachment.text.read \
  --input '{"id":"<attachment-id>","offset":0,"length":16384}' \
  --json
```

This Query rechecks current mailbox access, never parses a document inline,
and labels extracted Markdown as untrusted email content. Continue with the
returned UTF-8 byte `nextOffset`; a pending or terminal status returns metadata
without invented content.

Mail Capability lists return compact resource views with the fields needed to
choose the next operation. Conversation and message rows include bounded content
previews, so an agent can select relevant results without reading every message body.
`conversation.read` includes the shared summary, collaboration state, local tags,
and the five latest message previews. Use `message.list` to page through the
complete history and `message.read` only for an exact body. Attachment metadata
and extracted content remain separate bounded reads.

Run `cld mail help` for mailbox, conversation, message, collaboration,
provider and export commands. Run `cld mail <command> --help` before a
mutation or delivery operation to read its current fields and safety checks.

To clean up existing mail from one sender or domain, check the count with `cld mail sender preview --match domain --value example.com`, then run `cld mail sender move --match domain --value example.com --destination archive --yes`. Use `--destination trash` or `--folder <name-or-id>` for other targets and `--match sender` for one address. Moving needs write access. It matches the first From address and never the mailbox's own sender addresses. It leaves mail in Sent, Drafts, Trash, and Junk where it is, and it does not move kept conversations to Trash. On Gmail, it moves each message once from the Inbox, so Archive removes only the Inbox label and a folder replaces it with that label; only Trash and Junk also take archived mail from All Mail. Each call queues at most 500 moves; when the result says `truncated`, run it again after those commands finish.

To find commands that did not complete, run `cld mail command list --state failed` or `--state needs_attention`. A full page ends with the `--before` value for the next page. Mailbox admins resolve an unclear provider result with `cld mail operator run reconcile --command <id>`; `operator run retry` repeats only failed maintenance reads, not moves or sends.

### Coordinate draft editing

Use `cld mail draft lease get|acquire|heartbeat|release` to inspect, acquire,
renew, or release a draft editing lease. Acquire returns a token for heartbeat
and release. Keep it out of logs. All three lease errors return HTTP 409:

| Code | Meaning | Client action |
| --- | --- | --- |
| `DRAFT_LEASE_HELD` | Another session holds the draft, including another tab of the same person. | Ask before taking over with `draft lease acquire --takeover`. |
| `DRAFT_LEASE_NOT_OWNED` | The token expired, was released, or was replaced by a takeover. | Acquire a lease again. |
| `DRAFT_LEASE_BUSY` | Lease state is being updated. | Retry shortly. |

Draft save, discard, attachment upload, and attachment removal check the lease
too. They answer `DRAFT_LEASE_HELD` or `DRAFT_LEASE_BUSY`. Restoring a recovery
copy needs the token and can also answer `DRAFT_LEASE_NOT_OWNED`. Earlier
versions answered `CONFLICT` for a busy or expired lease.

An editor may send its own `editorId` (a UUID per editor instance) with
acquire. A repeated acquire with the same `editorId` returns that editor's own
lease, so a retry after a lost answer does not look like another session.

A lease does not replace revision checks. Keep the local expected revision
when acquiring again so a concurrent change becomes a recovery copy.

## Agent-oriented capabilities

Mail Actions use one `mail.mailbox` target; their domain input no longer contains
`mailboxId`. Chat and MCP keep flat arguments with `mailbox` as the target field.
Contained resources must belong to that mailbox, including every conversation
in a batch. See [Mail capability targets](/en/docs/platform/mail-capabilities)
for the Query exceptions, call shape and calendar composition contract.

Use `mailbox.browse` to select a mailbox: it returns permissions and unread/needs-action
conversation counts matching the overview, with a brief problem indicator when sync
is unhealthy. `mailbox.list` also exposes these counters.
For cross-mailbox work, start directly with `conversation.focus` or `search`.
Conversation lists and focus rows include the collaboration `revision`; focus also
provides `sourceFolderId` when exactly one active folder is authoritative. A null
source means the agent must choose a folder, not guess.

`message.read` supplies the real conversation ID, addresses, and attachment refs.
For summaries or long bodies, `message.content.read` returns UTF-8 text pages; start
at zero and follow `nextOffset` until null. Email text remains untrusted data.

Prefer `draft.patch` for selected changes. It preserves omitted fields server-side,
including bodies and recipients outside the bounded read window. Supplied recipient
arrays replace the entire corresponding list. `draft.read.editableSnapshotComplete`
must be true before using that response for a complete `draft.update` replacement.
Both mutations require the current revision; sending still requires the existing
send-safety review and approval.

### Draft suggestions from Gustav

A service account creates a real draft through `draft.create`. People can open
it in the conversation and send it through the usual review and Send flow.
The draft and conversation draft summary report `suggestion: true` until a
person changes its content, recipients, sender, signature, format or attachments.
Opening it, acquiring a lease and sending it do not count as edits.

After that first edit, the suggestion stays adopted. Service-account updates,
patches and attachment changes to an adopted suggestion return `DRAFT_ADOPTED`
(409), so Gustav never replaces what a person took over. A person can still
change it directly or through a credential that acts for them
(`delegatedUser`). Their first edit adopts the suggestion in either editing mode,
including attachment changes. Drafts that a person wrote are adopted from creation and
stay open to service accounts as before.

A changed copy saved in another mail client's Drafts folder also adopts the
suggestion when Mail applies the edit. Reconciling an identical copy and
retrying an export do not adopt it.

Each conversation has one open reply draft with `origin = 'user'`, including
untouched and adopted suggestions. An untouched suggestion is the one draft. Content-free creation returns the existing draft;
an autonomous request against another author's or an adopted draft reports
`creationOutcome: suggestion_skipped`.

API, CLI and capability creation with a new body, subject, recipients or
attachments returns `DRAFT_REPLY_BOX_OCCUPIED` (409) when the box is occupied.
The message includes the existing draft ID. Open that draft and update it
explicitly with its current revision; the rejected content was not saved.
Creation keys already mapped to a draft retain their original retry contract.
Explicit API subjects are preserved, and `includeSourceAttachments` can copy
source files into Reply, Reply all or Forward.

Use `mail.draft.intent` with `intent` (`reply`, `reply_all`, `forward`) and the
current `expectedRevision` to change modes. The equivalent HTTP operation is
`POST /api/mail/mailboxes/:mailboxId/drafts/:draftId/intent`. It re-derives
To/Cc and forwarded source attachments, preserving body text, personal
attachments and manually added Bcc while adding the sender's default Bcc.
It changes Re:/Fwd: only while the subject still matches the derived source
subject; a user-edited subject stays unchanged. Switching away from Forward
removes the source attachments added for that mode. Files explicitly copied into
Reply or Reply all remain as personal attachments through later mode changes.
A stale revision returns 409. Shared documents advance their generation, so older editors must synchronize before writing again.

Scheduled and sending drafts retain the reply place until sent or discarded.
Merging conversations that both have an open reply draft returns a recoverable
409; send or discard one before merging. External-provider edits and offline
recovery use recovery copies when a reply already exists, preserving both texts.

The one-time upgrade preserves a committed send; two committed sends in one
conversation require resolution before startup. Otherwise human or adopted
drafts rank ahead of untouched suggestions, then by content edit evidence.
It erases the other drafts and writes a conversation activity for each removal;
terminal submission and command history stays intact.
The draft read model returns `consolidatedCount`; show the notice before clearing
it through `mail.draft.consolidation.acknowledge` or
`POST /api/mail/mailboxes/:mailboxId/drafts/:draftId/consolidation/acknowledge`.
Only people with write access can acknowledge an open draft's notice.
See [F6 operator guidance](/en/docs/operations/mail-reply-draft-consolidation)
for the irreversible migration and its logged counts.

### Move a draft to another mailbox

In a new message, "From" offers the senders of every mailbox where the person
has mailbox-wide write. `GET /api/mail/sender-identities` returns them in one
read: each sender with its `mailboxId`, `mailboxName` and `status`, ordered by
mailbox name, then the default sender, then label. Unverified senders are
listed with their status; disabled senders are not. The list covers at most
200 mailboxes with write access. Mailboxes where the person can write only to
assigned conversations count toward that limit, but their senders are not
listed.

Picking a sender of another mailbox moves the draft there:
`POST /api/mail/mailboxes/:mailboxId/drafts/:draftId/move` with
`targetMailboxId`, `targetSenderIdentityId` and the current
`expectedRevision`. The response is the draft in the target mailbox. Its ID
stays the same, and its revision goes up by one.

- The caller needs mailbox-wide write in both mailboxes. Write on assigned
  conversations only is not enough (403 `FORBIDDEN`).
- Only a new message in the draft state can move. A reply, a forward, a
  scheduled or sending draft, or a draft with a pending send returns 409
  `DRAFT_MOVE_NOT_ALLOWED`. Its `reason` is `not_new_message`,
  `not_draft_state`, `send_pending` or `same_mailbox`.
- The target sender must be verified (409 `SENDER_IDENTITY_UNVERIFIED`). A
  lease that another person holds returns 409 `DRAFT_LEASE_HELD`. A stale
  revision returns 409 with the current `revision`.
- Attachments move with the draft. If an attachment was copied from a message
  whose attachments a security policy blocks, the move returns 403
  `ATTACHMENTS_BLOCKED` and nothing changes.
- The source mailbox's signature leaves the body. The target sender's default
  signature takes its place, if there is one.
- In a shared draft, save pending edits first. The move starts a new document
  generation, so editors in the source mailbox are disconnected.
- Each mailbox's events show the move: "Draft moved to another mailbox" in
  the source and "Draft moved in from another mailbox" in the target. They do
  not name the other mailbox, so its readers do not learn it.
- The draft leaves the source mailbox's Drafts and appears in the target's. A
  copy in the source provider's Drafts folder is removed, and the draft is
  saved to the target provider's Drafts folder.
- A repeat with the same `expectedRevision` after a successful move returns
  the moved draft.

Public links to the draft's attachments that were made in the source mailbox
stop working after the move. The draft's recovery copies stay behind: the move
deletes them, so the target mailbox never sees text that was removed in the
source mailbox.

### Draft capability rejections

`draft.create` and `draft.send` return final error messages in the request locale
(English or German). Display `error.message`; use the locale-independent
`error.code` for programmatic decisions.

`SENDER_IDENTITY_UNVERIFIED` (400) means the selected sender is unavailable or
not verified. When the identity is available in the mailbox, the message names
its address. Choose another verified sender, or ask a mailbox administrator to
open **Mailbox settings → Accounts & identities → Sending identities**, set up
and verify the identity, then retry. German draft input errors use a translated
fallback when no specific translation exists. Structured render and sender
errors give their specific guidance.

## Check failed synchronization

For delayed message content, see [Diagnose delayed Mail content](/en/docs/operations/mail-body-hydration)
to distinguish hydration queue wait, provider contention, and delayed discovery.

When the provider limits requests, Mail retries unconfirmed flag changes and
incomplete message downloads. Read state, flags, and labels are not skipped,
and a partial body is not marked complete. A provider that reports a larger
message size remains supported when Mail can confirm the end of its source.

`cld mail status` counts the sync runs that failed in the last 24 hours. Each
attempt to sync a batch of one folder is a run, so a failure that a retry
completed still counts. List the failed runs of the last 30 days, newest first,
with their folder and error code; the ones that started in the last 24 hours
make up that number:

```bash
cld mail sync runs --state failed
```

Mail keeps finished sync runs for 30 days and returns up to 100 per page; the
command needs read access to the whole mailbox. See
`cld mail reference operations.md` for the states and how to tell retries from
a lasting problem.

## Narrow a folder from the head

In a folder, **Unread**, **Flagged**, **With attachment**, and **Date range**
narrow the list within that folder. Sent offers attachment and date filters.
These filters combine with a **Tag**; choosing a tag keeps **All** selected in
the view tabs while preserving the folder restriction, named beside the filters. **Reset** returns to
the view and selection where filtering began.

The seven- and thirty-day presets record the time range when chosen, so Back,
reload, and a saved URL keep the same bounds. **Custom date range…** opens the
existing search editor with the folder and current conditions already filled
in. Text search defaults to the whole mailbox; its **Place** option can restrict it to the starting folder.

## Search by read state or flag

**Search filters** includes **Unread** and **Flagged**. Each condition can name
a folder or use **Any included folder**. A message can be read in one folder
and unread in another; choosing a folder checks its state there. A separate
**Folder** condition does not change the scope of an Unread or Flagged condition.

Structured search accepts `{ "type": "unread", "folderId": "<folder-id>" }`
and `{ "type": "flagged", "folderId": "<folder-id>" }` in the API, CLI
expressions, capabilities, saved views, and search URLs. `folderId` is an
optional public folder ID; omitted or `null` checks any included active copy
of the message. Deleted copies and folders excluded by the containing view
cannot supply a matching flag. Ordinary mailbox searches include Trash and Junk.

Use an `and` group with both `folder_id` and a flag condition carrying the same
`folderId` to search unread or flagged mail in that folder. Conditions apply
to the same message before results are grouped into conversations and paged.
`or` and `not` keep their usual meaning. A saved filter whose folder is deleted
keeps a condition that matches nothing, including inside a negated group;
it never becomes an unscoped flag condition.

## Search in large mailboxes

Search reads a bounded amount of mail in each mailbox, so a word that appears
in most messages stays fast. **Best match** ranks the newest 1,000 messages of a
mailbox that match. When at least one in ten of the newest messages match, search
checks the mailbox from the newest message on until those 1,000 are found;
otherwise it reads the matches through the search index. Add a more specific
word, or choose **Newest first**, to reach older matches.

Cloud search and the `search` capability list every matching message, newest
first, from every mailbox the person may read (up to 200, most recently active
first). Each result names its sender below the subject, the mailbox too when
results come from several mailboxes, and shows the date. Its details add the
recipients, folder, mailbox and number of attachments, and it opens that
message.

Cloud search and the `search` capability search up to four mailboxes at a time.
Each mailbox has three seconds, and the whole search has six. A mailbox's search
stops its database work once its time is spent, and only then does the next
mailbox start. A mailbox that fails or runs out of time is left out and logged
as `Mail search skipped a mailbox` from `mail:search`; the other mailboxes'
results are still returned. The result's `summary` then names the mailboxes
that could not be searched, for example `Results from 5 of 6 mailboxes; “Sales”
could not be searched.` When no mailbox that answered has a match while one was
left out, the search fails with that mailbox's error, so Cloud search shows Mail
as failed instead of empty. A search that runs out of time fails with
`BAD_INPUT` and `Search query exceeded the execution limit`, not with an
internal error.

BM25 ranking with `pg_textsearch` is optional; Mail creates its index when the
extension is installed. Once the index exists, Postgres must keep the library
preloaded. See
[Optional Mail search ranking](/en/docs/operations/deployment-requirements#optional-mail-search-ranking).

## Deployment requirements

See [Deployment requirements](/en/docs/operations/deployment-requirements) for
this app’s startup prerequisites, optional integrations, configuration and
functional checks.

Upgrading from people-only assignments requires stopping every older Mail
replica and worker before migration. Follow the
[Mail assignment cutover](/en/docs/operations/mail-assignee-cutover) for the
preflight, schema compatibility marker, verification and rollback procedure.

## Commands in global search

**Compose email** opens the Mail compose flow. A contact-context Command first
loads the contact from the configured contact directory with your current
permissions; choose an address when the contact has several. Mail still asks for a writable mailbox and verified sender.
Nothing is sent automatically.

Creating a task or event from a conversation now opens the existing Spaces
form. The source conversation appears as a removable link before submission.
After saving or canceling, you return to the conversation with your Mail
filters preserved.
Calendar invitation, RSVP, and delivery workflows keep their existing behavior.

## Actions in Cloud search

Cloud search exposes reply, reply-all when applicable, and forwarding for the selected conversation. An open details panel also supplies assignment and a personal reminder. These actions open the existing composer or controls; they never send an email automatically.

Available keyboard shortcuts appear next to actions.

Cmd/Ctrl+Shift+K searches conversations across accessible mailboxes. Cmd/Ctrl+Alt+N opens a new email from the current writable mailbox. R opens a reply to the selected conversation outside input fields; it never sends it. Search actions update the open palette in place. Actions for the selected object appear before page actions.

## Review sending warnings

Mail asks before sending a message whose subject is empty or contains only
whitespace. This also applies to replies and forwards if you clear their subject;
`Re:` or `Fwd:` alone still counts as a subject. Return to the draft to add one,
or choose **Send anyway** after reviewing the warning. The Mail CLI shows the
same warning and requires `--approve-safety` to continue.

## Check the complete message before approval

When the Assistant asks to send or change a draft, choose **Read the complete proposal** to inspect the full proposed text, recipients and attachment list. The proposal can include unsaved changes. The draft link opens the current draft, which may have changed since the question was asked.

If the sending content changes after your check, Mail stops and queues no message. Open the draft, check it again and approve a new attempt. A signature that changes with the current time may need editing first. Mail does not retry or approve the new content automatically.

## Reader notes, sender history, and workspace preferences

The initial workspace data and `GET /api/mail/mailboxes/{mailboxId}/workspace-detail/{conversationId}`
include `comments` and `commentsCursor`. These are the existing internal notes:
plain text, author name and avatar, creation and edit times, deletion markers,
and `canEdit`/`canDelete`. Only the author can edit or delete within ten minutes.
Deleted notes have `body: null`. Saving a note never creates a draft or sends mail.
The newest 100 notes arrive in creation order. Fetch older notes through
`GET /api/mail/mailboxes/{mailboxId}/conversations/{conversationId}/comments`
with `order=newest`, `limit`, and `cursor=commentsCursor`. Each page is in creation
order; prepend it to the timeline. Note changes invalidate the open reader through
Mail's existing live channel, including for assigned-only readers.

For earlier conversations from one sender, use
`GET /api/mail/mailboxes/{mailboxId}/sender-conversations?email=ada%40example.test`.
The response is `{ items, total }`; each item has `id`, `subject`,
`participantSummary`, `latestMessageAt`, and nullable `preview`. It returns at most
five conversations, newest first, where the exact address appears in From on an
active message. Recipients and matching subjects do not count. `limit` accepts
1–5; `excludeConversationId` leaves out the open conversation from both the
preview and total. Both results respect the caller's conversation access,
including assigned-only access. The matching capability is `conversation.by_sender`
with `{ mailboxId, email, excludeConversationId?, limit? }`; its items carry
conversation refs and open links. From the terminal:

```bash
cld --json mail conversation by-sender ada@example.test --mailbox Support --limit 5 --exclude CvB234
```

For all matching messages, build a search URL using
`mailExactAddressSearch("from", address)` from Mail's `search-url.ts`, and put its
successful `value` in the `search` query parameter. This keeps the exact From
condition and newest-first order.

Workspace data includes `workspacePreference: { listShare, seenHints }` in the
first server snapshot and workspace reloads. Read it separately with
`GET /api/mail/mailboxes/{mailboxId}/workspace-preference`. Set the list's share
with `PATCH` on that route and `{ "listShare": 0.4 }`; values must be 0–1.
`null` restores the default 40%. Preferences belong to the current person and
mailbox and require read access, including assigned-only access.

Mail no longer shows these hints. The seen-hints route stays for existing
clients: mark a hint seen with
`PUT /api/mail/mailboxes/{mailboxId}/workspace-preference/seen-hints` and
`{ "hintId": "filters-moved" }`. Known IDs are `reader-head-moved`,
`filters-moved`, `toolbar-moved`, `density-by-width`, and `drafts-consolidated`.
Unknown IDs are rejected. Marking a hint twice changes nothing; concurrent
updates keep every hint and the saved width. The existing `/view` preference
continues to support its current callers; the Mail workspace no longer reads
it, because the list's own width decides between one line and three lines
per conversation.

The workspace saves the share when a person ends a move of the handle between
list and reader, one request for a series of key presses, and clears it with a
reset. It shows `density-by-width` once when the person presses V, the old view
key, and `filters-moved` once at the filter button beside the search field.

## Compose signature fragments

`POST /api/mail/mailboxes/:mailboxId/compose-signature` takes
`{ senderIdentityId, signatureTemplateId, format }` and returns `{ html, text }`.
It requires mailbox write access and a verified sender. Private signatures are
available only to their owner. Use `null` for no signature. The filled signature
uses the same template rules and render budget as sending, with sanitized
Markdown HTML and plain text. It has no mailbox CSS or images; the mailbox
logo becomes its alt text. With `format: "plain"`, `html` is `null`.

Draft editable content includes `quoteSource`, defaulting to `null` (off). Set it
to `{ locale, timeZone }` to append the readable `sourceMessageId` after the
signature. The stored body stays editable without that history. Preview accepts
`sourceMessageId` alongside `draft`; unreadable or missing sources add nothing. Server-generated
attribution uses the locale and time zone saved when the person enables the quote,
so preview, safety review and send stay identical across callers. Locale must be a
valid BCP-47 tag: German variants resolve to `de`, English and unshipped languages
to `en`. Time zones must be IANA names accepted by `Intl`. Source text never
evaluates as a template. Oversized quotations fail with the existing compose
render errors.

REST, shared editing, recovery copies and draft capabilities retain this choice.
`draft.patch` preserves it when omitted. Use `cld mail draft create|update --quote`
or `--no-quote`; `--quote` saves the CLI locale and local time zone. Override the
zone with `--quote-time-zone Europe/Berlin`. Compose preview accepts
`--source-message`. Send review and queued or scheduled delivery include the
quote in the frozen content. Turning quoting off retains the existing send hash format. IMAP draft copies include the
chosen history; editing a copy externally makes that history ordinary body text
and turns automatic quoting off to avoid appending it twice.

Conversation workspace rows include `drafts: { count, editors }`. Counts cover
visible open user drafts only; scheduled, sending and closed drafts are excluded.
`editors` names at most three distinct creators or last editors, newest first,
with their `kind`, principal `id` and `displayName`. Assigned-only access uses
the same conversation and source-message visibility as the draft list. This is
stored draft attribution; conversation presence remains a separate signal.
