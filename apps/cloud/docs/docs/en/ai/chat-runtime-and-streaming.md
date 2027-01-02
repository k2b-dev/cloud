---
title: Chat runtime and streaming
navTitle: Chat and streaming
section: AI
order: 1030
description: Create personal conversations, save composer drafts, and stream agent work.
tags: [ai, chat, streaming]
updated: 2027-01-01
---

# Chat runtime and streaming

Core mounts one authenticated conversation API at `/api/ai`. Conversations do
not belong to an application and have no primary resource. Assistant renders
the standard GUI; another application may create a conversation and redirect
the user there.

Interactive submissions and retries enforce the caller's
[Assistant model access](/en/docs/ai/models-and-providers#add-models-and-variants).
The model list and status return only permitted models. A denied explicit model
selection returns HTTP 403 before a retry changes the conversation.

[Scheduled chat messages](/en/docs/ai/chat-alarms) use this same queue and send
receipt contract for one-off and recurring Gustav alarms.

## Who may use a chat

One rule decides what somebody may do with a chat, for every route, tool, and list. It gives
one of these levels:

| Level | What it allows |
| --- | --- |
| `read` | Open the chat, find it in lists and in the search, and read its files |
| `use` | Write, answer, start, and stop something, change files, rename, pin, and archive. A main chat cannot be archived (`409`) |
| `manage` | Everything. No function needs this level yet. |

Every chat belongs to one agent. A chat with a personal agent belongs to
the person of this agent. In a chat with a shared agent, the access to the agent decides: "Use"
gives `use`, and "Manage" gives `manage`. In a private chat, a program or an agent of the person
only reads. A person whose account is locked or expired gets nothing, and neither does anybody
without one of these ways. An administrator gets nothing beyond that either.

A function of `aiConversations` that takes an `asker` asks this rule itself. You say who asks,
and the function knows which level it needs. You never pass a level:

```ts
import { aiConversations } from "@k2b/cloud/ai";
import { auth } from "@k2b/cloud/server";

// Somebody sends a request: pass all of its authority.
const chats = await aiConversations.listConversations({ asker: auth.getAuthority(c) });

// Work that runs later or without a request: name the person.
const chat = await aiConversations.getConversation({ conversationId, asker: { storedPersonId } });
```

With a request, always pass its authority. Only the authority says whether the person acts
themselves or a program acts for them. A stored person gets what a program of this person gets.

A function without an `asker` asks nothing. Give it only the ID of a chat that you got for the
same asker:

- Before you read something, call `getConversation()` or `getConversationByShortId()`. They
  answer `null` for a chat of somebody else and for one that does not exist.
- Before you write, answer, start, or stop something, call `getConversationToUse()`. It answers
  `{ ok: true, conversation }`, or `{ ok: false, reason }`. The reason `not_found` stands for a
  chat of somebody else and for one that does not exist, so answer both with the same `404`. The
  reason `only_in_person` means that a program may only read this private chat. Cloud answers it
  with `403` and the code `chat_only_in_person`.

`getConversationUnchecked()` returns every chat and asks nobody. Use it only for a chat that
your own work already holds, and never with an ID from a request.

In a query of your own, `chatsOfAskerSql(asker, { atLeast, alias })` from `@k2b/cloud/ai` is the
condition that lets through exactly the chats with at least this level. Right before you write,
ask it again in the transaction that has locked the chat, because somebody can lose their access
while your transaction waits.

`submitChatTurn()` takes an optional `asker` and asks them after it has locked the chat. If they
may not use the chat any more, nothing is sent and Cloud answers like for a chat that does not
exist. An answer to a choice or a form always needs the `asker`.

`chatCountsForPersonSql()` names the person for whom a chat counts in usage and reports. It does
not decide about access.

A service account has no chats. The store refuses to create one for it, and the routes for chats
answer it with `403`.

## When several people use a chat

Everybody who may use a shared agent reads and writes in all of its chats, except in private ones.
An answer still works with the rights of the person who wrote the message. So some things belong to
one person, also in a shared chat:

- **The text in the input,** its files, and recordings belong to
  [the person who writes](#the-draft-belongs-to-the-person-who-writes-it).
- **A running answer** takes more text only from the person who started it. Others send a message of
  their own, and it waits until the answer is there. Everybody can stop the answer.
- **An answer begins and goes on** only while the person for whom it runs may use the agent. This is the
  person who wrote the message, who set the alarm, or who asked for another answer or a summary. Cloud
  asks again when the answer begins, before each further step of the model, before each tool that Cloud
  runs, and when the answer goes on after a card or a restart, also when a program wrote for the person.
  If they may not, Cloud runs no further tool, and the answer ends. The table in
  [Failed turns](/en/docs/ai/chat-turns-and-recovery#failed-turns) names the reason. A tool that already
  runs is finished, but Code that runs is stopped. If a card, a question, or a step on a computer is open,
  or the model asked for one in that same step, the answer first waits until somebody stops it or its time
  is over. What is in the chat stays.
- **A waiting message** is changed, taken back, sent now, or tried again only by the person who wrote
  it. What a program wrote for a person, such as an alarm, counts as theirs. They can remove the
  message, and so can whoever manages the agent. A message of Code belongs to nobody, so nobody can
  change it or take it back. In the chat of one person they can still send it now or remove it. In the
  chat of a team agent only whoever manages the agent can remove it. Every other try gets `403` with
  the code `queued_message_of_others`. If a message was not sent, the page says what to do only to
  whoever can edit it or send it again. Everybody else reads “Not sent”.
- **An approval** is given only by the person whom it asks. They get the notice, unless they have the
  chat open themselves. In the chat of a team agent, [every Action asks](/en/docs/ai/tools-and-approvals#approve-capability-actions).
- **A question for a secret** waits only for the person who wrote the message.
- **A step on a computer,** such as a command in `cld` or in an editor, is offered only to the person who
  wrote the message. In the chat, everybody else sees that it runs.
- **An alarm** is changed only by the person who set it, because it sends with their rights. Everybody
  can delete it.
- **Code that still runs** from an earlier answer ends as soon as Code of another person starts in the
  chat. It never goes on with the rights of that person.
- **The notice that an answer is ready** goes to the person who wrote the message, and only as long as
  they may open the chat. If they may not, nobody gets it. In the chat of a personal agent and in a
  private chat it goes to the person of the chat, whoever wrote, also when they may not use the agent
  any more. It holds a fixed text and a link, and nothing from the chat.
- **The rating of an answer** is given, changed, and removed only by the person who wrote the message.
  In the chat of a personal agent and in a private chat it is the person of the chat. Everybody in the
  chat sees the thumb. The reasons and the comment go only to this person and to the
  [administration of AI](/en/docs/ai/usage-and-feedback).
- **Limits and costs** count for the person who wrote the message.
- **What an agent learns** never comes from a chat that several people read, and never goes into one.

Everybody who may use the agent hears of changes in its chats at once. In a private chat only its
person does.

### When a person loses access

An open window shows nothing more of a chat as soon as its person may no longer use the agent. It does
not matter how they lose it: a grant ends, they leave a group, a group leaves another group, their
account is locked, expires, or is deleted, their session ends, or somebody deletes the agent. Cloud asks
the rule for chats again right after the change, usually within a second. Nothing of the chat reaches the
window after that, also nothing that was written before. Two cases take longer:

- A change from an account source counts within 5 seconds after Cloud has read it. Cloud reads FreeIPA
  every five minutes by default.
- Cloud keeps the message about the change until it is delivered. If a delivery fails, such as during a
  failure of the broker, Cloud tries again after 2 seconds, and waits longer before each further try, up
  to about 4 minutes. An open connection that has heard nothing at all from Core for 50 seconds asks the
  rule again by itself. Any other message from Core starts these 50 seconds again, so they are not a
  limit for one message that is late.

In an agent with private chats, the window can still hear that something changed in the person's own
chat, but not what.

The page takes away the chat, its files, and its waiting messages, and says that the person has no
access any more. What they have not sent stays with them: they can copy the text from the input, and
save or discard a recording. When they get the access back, the chat opens again with everything that
was written meanwhile.

## The draft belongs to the person who writes it

The text in the input belongs to a chat and to the person who writes it. The server
stores it in `ai.message_drafts` with a version, and it ends with the chat or with the
person. The person finds it on all of their devices.

| Request | What it does |
| --- | --- |
| `GET /api/ai/conversations/:id/draft` | Answers `{ content, revision, updatedAt }`. Revision `0` means that nothing was saved yet. |
| `PUT /api/ai/conversations/:id/draft` | Saves `{ expectedRevision, content }`. The same content as the stored one is no change and no conflict. Another `expectedRevision` than the stored one answers `409` with the code `draft_conflict`. |

Only a person who acts themselves has a draft: with a browser session, or in the Cloud app on
their phone. They also need the right to write in the chat. Everybody else gets no draft, no
version, and no hint that there is one, also when they act for this person:

| Who asks | Answer |
| --- | --- |
| An API key, an OAuth program such as `cld`, an agent, a service account | `403` with the code `draft_only_in_person`, the same for every chat |
| A person who may only read the chat | `403` with the code `draft_read_only` |
| A person without a right to the chat, or for an archived chat | `404` with the code `draft_not_found` |

No list, no search, no export, no Capability and no request to a model contains the draft.
`AiConversation` has no `draft`. A server-rendered page reads the text with
`readDraftOnOpen()` from `@k2b/cloud/ai/server`, which asks Core in the name of the visitor,
and passes it on as `initialDraft`, so that the input is not empty for a moment.

### The files of a draft

A file that the person attaches belongs to the same draft until the message is sent. The
server stores it in `ai.message_draft_files`. It is not in the chat yet, so no list of files,
no search, no export, no tool and no agent finds it. The rules and the refusals are the ones
of the text.

| Request | What it does |
| --- | --- |
| `GET /api/ai/conversations/:id/draft/files` | Answers `{ files }` with `id`, `name`, `mediaType`, and `size` of each file |
| `PUT /api/ai/conversations/:id/draft/files/:fileId` | Uploads one file as the form field `file` and answers `{ file }`. The page chooses `fileId`, a UUID in lower case. The same upload again changes nothing. |
| `GET /api/ai/conversations/:id/draft/files/:fileId/content` | Answers the bytes |
| `DELETE /api/ai/conversations/:id/draft/files/:fileId` | Deletes the file. While the stored draft names it, the answer is `409` with the code `draft_file_in_use`. |

The content of a draft names a file in one of two ways, so two files with the same name never
get mixed up:

- `{ "type": "upload", "id", "name", "mediaType", "size" }` is a file of this draft. The ID
  has a meaning only for this person in this chat.
- `{ "type": "file", "path", "version", "mediaType", "size" }` is a file that is in the chat
  already.

If a draft or a message names an upload that is not there, the answer is `400` with the code
`draft_file_missing`, and the message names the file. An upload of somebody else gets the same
answer. If a draft names a file of the chat that was changed or deleted in the meantime, the
answer is `400` with the code `draft_file_changed`, and the message names its path.

A file that no stored draft names stays for 7 days after it was last named, or after its
upload if no draft has named it yet. Then the maintenance of the AI deletes it. So a text that
a phone kept while it was offline still finds its files when the person chooses this text.

Cloud deletes such a file earlier if the chat needs the room. When an upload does not fit, the
files go that the same person removed from their draft, the oldest first and no more than it
takes. If that is not enough, they stay, and the upload is refused. A file that no draft has
named yet stays too.

One limit of 250 MB for each chat counts its files, the files of all drafts, the files of
waiting messages, and recordings. An upload over the limit is refused. A message that was
accepted never fails later because its own files do not fit.

An upload and a download of the agent never take a path that a draft or a waiting message
names, also after the file of this path was deleted. They get the next free number instead. The
agent can still write a file of its own under this path.

## Send a message

`POST /api/ai/conversations/:id/turns` is the one way to send, for the browser, the phone,
`cld`, and scripts:

```json
{
  "key": "0d6d0a35-7a0e-4b0e-9a52-6f0f6f0f1a11",
  "content": [{ "type": "text", "text": "Compare both offers" }]
}
```

- `key` is a UUID that the sender chooses for this message. Keep it for every further attempt.
- `content` brings the message along. It never touches a draft. Use it in every program.
- `draftRevision` takes the place of `content` when a person sends the text in the input. It
  names the version that they have seen. Exactly this content leaves the draft in the
  transaction that accepts the message. Its uploads come into the chat in the same transaction.
  If the version is another one, or anything else refuses the message, the draft and its files
  stay as they are.
- `queue: true` lets the message join the queue instead of starting a turn at once.

A message that starts at once answers `201` with `{ turn, message }`. A message in the queue
answers `{ queued: true, id }`.

An upload gets its path when it comes into the chat. If the name is taken, the path has a
number, such as `/invoice-2.pdf`. The message, the list of files, and the words for the
model all name this path.

The server looks for the key first. A second attempt with the same key gets the first answer
with `200`, also when the draft is empty by now, when the queue is full, and when the turn is
finished. A key that stood for another message answers `409` with the code `send_key_reused`.
The key belongs to the chat and to the account that sends.

If an answer is lost, send the same request again. To look without sending, ask
`GET /api/ai/conversations/:id/sends/:key`. It answers `{ sent }` with the first answer, or
`{ sent: null }`. Null does not prove a refusal, because the first request may still be running.
If the message arrived and its turn is gone by now, `sent` is `{ turn: null, message: null }`.

These codes of a refusal say why a message did not start: `turn_running` while an answer runs,
`queue_waiting` while other messages wait, and `queue_held` after a **Stop**. A person's client
can send the same key again with `queue: true`.

## Queue follow-up messages

A queued message keeps its text, resource references, model selection, and the exact bytes of
its attachments. A draft that the person writes later is independent of it. The uploads of a
queued message come into the chat when the message starts. Until then, no list of files shows
them, and an agent that is still working does not find them. Removing the message deletes them.

`POST /api/ai/conversations/:id/queue/:messageId/take-back` takes a waiting message back into the
draft of the person whose message it is, also when a program wrote it for them. In one transaction,
the message leaves the queue and its text goes behind what the person has written meanwhile. Its
uploads belong to the draft again. The answer is
`{ draft, content, missingFiles }`. `missingFiles` names files that changed or are gone, with the
folder when another file in the text has the same name. Cloud compares the bytes of a file of the chat
with the copy in the queue, so a file that was deleted and written again counts as changed too, unless
its path, version, type and bytes are the same. If the joined text is too long for one message, the
answer is `400` and the message keeps waiting.
A program that signs in with an API key cannot join this queue; it gets the code
`queue_person_only`.

Each conversation accepts up to 20 pending or failed person messages. Queued attachment
snapshots share a 250 MiB budget. The existing turn worker processes messages in
acceptance order, one active turn per conversation. Queues survive navigation,
reloads and worker restarts. Completion, failure or cancellation of a turn allows
the next queued message to start. A final refusal keeps a person's failed entry at
the head until the person retries or removes it. A final automation refusal releases
its place immediately. Transient infrastructure errors remain pending as described
below. Approval waits keep the current turn active and do not advance the queue.

`AUTOMATION_QUEUE_LIMIT = 32` bounds pending automation entries separately from
the person's composer capacity. `AUTOMATION_QUEUE_SOURCE_LIMIT = 1` prevents a
Code or source chat from filling the queue while its previous message waits.
Both constants are exported from `@k2b/cloud/ai/runtime`. The capacity check and
FIFO ordering share the conversation lock. Automation sends return `chat_busy`
when either automation limit is reached.

`enqueueAutomationChatMessage` is the trusted host's draft-free insertion path;
composer submission continues through `enqueueChatMessage`. On dequeue, Cloud
reads the current payload and revision under the conversation lock.
`submitChatTurn` consumes that stored payload and rejects a mismatched
`queuedMessageRevision`. Core registers `validateQueuedChatStart` on the first
`startAiRuntime` call. Its `expiredReason` hook supplies a scalar SQL expression
wrapped in `{ expression }` (SQL queries are thenable). One bounded statement
marks pending expired or invalid Code entries `failed` independently of FIFO and deletes their
input, context and attachments. Pending Code entries expire at their accepted budget day's end;
retry never revives them. A final refusal keeps its status and reason through later day changes
and archiving. Before promotion it checks current ownership, source
authority, enabled Code, model access and allowances. Automation work fails
closed when that host policy is absent: entries remain pending until the host
registers its policy, including across runtime shutdown. The validator uses the
supplied database executor for account, settings, model-access and
quota reads. One
model-catalog snapshot serves both the validator and quota check. These services
accept optional transaction executors so a dequeue
never needs another pool connection while holding its chat lock. Settings
reads with an executor bypass the cache and read the stored value and defaults. Composer
entries instead prefetch cached settings and a catalog snapshot before taking the chat lock.
Code starts lock chat, owner and Code in that order, taking the Code row with `NOWAIT` to avoid
waiting for a reviewer that holds Code before chat.

A message of a person or of a program with all rights of its person starts as its sender is
at that moment. Cloud reads the person, the API key and the account again and keeps the limits
of the sign-in that sent the message. Nobody can change the scopes of a key after it was made,
so the scopes stored with the message count. If the sender may not go on, the entry fails with
one of these codes and keeps its text and files. Cloud never answers it with the rights of somebody else,
also not with those of others who use the chat:

| `error` | Meaning |
| --- | --- |
| `sender_blocked` | The person is locked, their account has expired, or their category may not use Cloud |
| `sender_key_ended` | The API key was revoked, has expired, or no longer exists |
| `sender_account_ended` | The OAuth client of the program was deleted, its account is disabled, is gone, or does not act for the person for whom it sent the message, or the message does not say how the program signed in |

If the person may still use Cloud but no longer has the chat, the entry fails with
`chat_unavailable` and also keeps its text and files.

A program with all rights of its person uses the person's 20 places and never counts as
automation. `AiSenderRefusal` from `@k2b/cloud/ai/browser` names the three codes.

Only typed quota, settings, sender and source-policy refusals are final. Unknown start errors keep the
entry pending with visible `dispatch_failed` and log each failed attempt's reason and error class.
`quota_checked_at` also schedules these retries at least 15 seconds apart; it never proves that
quota admission succeeded. They end at the existing 30-minute queued-turn start deadline,
measured from acceptance, or earlier at a Code's budget-day end. The person can remove the entry;
a final person failure keeps FIFO until the person retries or removes it.

`ai.chat.send` stores an immutable admission in `ai.chat_send_receipts`: account,
operation, key hash, input hash, original destination, origin, initiator and
queue ID. Turn state is read from the associated turns; retries retain the send
ID. Queue payload cleanup and conversation deletion do not remove the receipt.
Receipts are durable evidence and status references, retained for the account's lifetime;
24-hour idempotency does not expire that evidence. Account deletion removes its receipts.
Replay reads it before resolving today's destination or checking allowances,
so it never redirects an accepted message. The caller's current authority is
checked first: paused Code or an ended run gets no receipt back. Read current state with
`ai.chat.read({ id: originalChatId, message: sendId })`.

A person's **Stop** holds the foreground queue, even if the response just
finished. Every entry, including those of automations, stays queued. Send now
starts only its own entry; a later Stop withdraws that request and leaves the
entry waiting. A new message from the person resumes the queue in its order;
a message from an automation or another chat does not. Stop does not change
a Code schedule.

A direct submission cannot overtake waiting entries: it returns HTTP 409 with
`code: "queue_waiting"` and leaves the draft intact. The web chat, the PWA, and
`cld` then queue the person's message at the end, which lifts the hold.
Without waiting entries, the person's direct submission lifts the hold; a
service account or automation receives HTTP 409 with `code: "queue_held"`
while it is held. Retrying a message cancels an approval wait without setting
a new hold; a retry with waiting entries returns `queue_waiting`. A retry deletes
what came after the message, so pass the newest message that the person saw as
`newestMessageId`. If the chat has gone on since, Cloud deletes nothing and returns
HTTP 409 with `code: "chat_changed"`. The chat controller does this. A service
account stopping a turn does not hold the queue. If the chat is archived before
a direct submission or retry commits, it returns HTTP 409. Messages
from other chats wait as they do for a busy chat. The server owns the hold;
archiving clears it, so restoring the chat does not restore an old Stop.

With **Automations as Code**, automation messages will use a separate queue:
up to **32 entries per chat**, with at most **one waiting entry per source**
(Code or source chat). These entries will have their own capacity, preserving
the person's 20 places. The automation queue will arrive with Automations as
Code; the personal queue described here is available independently.

The owner-authorized queue API provides:

- `GET /conversations/:id/queue`: ordered pending and failed entries, including
  `id`, `text`, `content`, `origin`, `state`, `createdAt`, and `authorIsViewer`,
  plus `error` (a stable code such as `dispatch_failed`, or `null`) and
  `retrying` (`true` while Cloud starts the entry again by itself; `state` then
  reads `failed`). `mayEdit` says whether the caller can take this entry back to
  change it, `maySend` whether they can send it now or try it again on this device,
  and `mayRemove` whether they can remove it. Offer only what these three allow.
  `AiQueuedMessageSchema` parses all of these fields.
  Send the header `x-cloud-ai-draft: separate` to get a file that comes with the
  message as the part `upload`. Without it, the part is `file` with a path that is
  not in the chat yet, for pages from before this part existed.
  The display states are `pending`, `sending`, and `failed`; storage keeps its
  existing `pending`, `failed`, `submitted`, and `cancelled` statuses.
- `PATCH /conversations/:id/queue/:messageId` with `{ text }`: edit the person's
  own queued text while retaining attachments and resource references. What a
  program wrote cannot be edited in place, because the entry names it as the writer.
  Take it back instead, if `mayEdit` allows it.
- `DELETE /conversations/:id/queue/:messageId`: remove an entry that has not started.
  Cloud deletes its copies of the files with it. To let the person go on with the message in their
  draft, call `POST /conversations/:id/queue/:messageId/take-back` instead, see
  [Queue follow-up messages](#queue-follow-up-messages).
- `POST /conversations/:id/queue/:messageId/retry`: retry a failed dispatch. The entry
  starts as the same sender again, so after a `sender_…` error it fails again until that
  sender may go on.

All paths above use the `/api/ai` prefix. Editing or deleting races safely with
promotion: once an entry becomes a turn, the queue endpoint returns not found.
Normal submissions cannot overtake the queue. Chats with pending entries cannot
be marked done and do not become done through inactivity. Archiving such a chat
lets its entries lapse (`cancelled` with error `chat_archived`). A turn that
runs or waits for a decision still keeps a chat from being archived; the
conflict says which of the two it is.

The archive dialog warns that waiting messages will be discarded. It names the
count when known; otherwise it uses a general warning. The Cloud app archives
chats with an empty queue directly and offers Undo. Waiting entries require
confirmation; if the queue cannot be read, confirmation uses the general
warning.
Restoring the chat does not recover discarded messages or their queued
attachments.

`POST /api/ai/conversations/:id/archive` keeps its success response shape and
adds the number of pending and failed entries discarded by this operation:
`{ "ok": true, "discardedQueuedMessages": 2 }`. The count is zero when none were
discarded. Already submitted or cancelled entries do not count. The Assistant
CLI (`cld assistant chats archive <chat-id> --yes`) prints the count as a sentence
when it is above zero; JSON and JSONL include the same response field.

### Send a queued message now

`POST /conversations/:id/queue/:messageId/send-now` prioritizes that entry and
interrupts the current turn. An already-started tool finishes and saves its
result; the runtime starts no later tool. The interrupted turn stays in history
with `meta.queueInterrupted: true` and an `aborted` status. The chat displays
“Stopped” without a resume action. Other queue entries retain their order.

A step skipped by this interruption records `QUEUE_INTERRUPTED`, with `not_run`
for a tool that never started and `not_returned` for a tool interrupted at a
nested approval or client wait. It is not recorded as a person's refusal. The
chat shows the step as stopped; the next turn treats earlier effects of a
partially executed tool as uncertain and checks them before retrying.

The response is `{ id, state, turnId }`, where `state` is `sending`, `submitted`,
or `failed`. A `failed` receipt also carries `error`: the cause, such as
`interruption_unconfirmed` or `cancelled`, or `null` when Send now was never
requested for that entry. The entry ID is the idempotency key. After a lost response, read
`GET /conversations/:id/queue/:messageId/send-now` before replaying that same
POST. A submitted receipt survives promotion; an absent list entry alone does
not prove failure. Never allocate another ID to retry an uncertain send.

A pending client tool uses its existing result deadline. The entry stays
`sending` until the client result is saved. If the deadline expires or the
result reports an uncertain outcome, the entry becomes `failed` (“Not sent”);
Cloud releases the interruption request and leaves the original turn to its
normal result and timeout handling. A live worker also releases its received
interrupt when the request is withdrawn. Delivery alone never authorizes an
irreversible stop: the worker confirms timely, known receipts before stopping,
and the original run deadline and lease ownership still apply. It does not
terminate the client effect.
The same “Not sent” state applies if a lost server worker has no durable
outcome for a started effect. The runtime never treats a lost lease alone as
confirmation of a successful interruption. All queue mutations remain locked
while a send-now request is in progress. Stop still works during that time: it
ends the turn through the normal stop path without waiting for the client
result, and the prioritized entry is sent next.

The next turn receives the interrupted history, a system instruction with the
last finished step and the interrupted step's outcome, the current `todo_write`
state, and the prioritized message's provenance. It handles that message first,
then explains in one sentence whether it will continue, change, or abandon the
old work. It must check an uncertain effect before repeating it.

### Preserve writer identity and live state

Queue entries and history messages carry server-authored provenance.
A message an automation or another chat sent with `context` stores the
instruction and the data in one text part for the model. Reads show them apart:
the message's `text` is the instruction, and history messages carry the data
as `meta.sourceContext`. A queue entry's `text` is its instruction alone.
`origin.kind` is `person`, `automation`, `chat`, or `wakeup`, with a stable ID and a
resolved display name. Personal Code stores its automation origin with
`resource: { type: "core.code", id }`; Code's own reader then names and links it
for each viewer who may read it. Without a readable name the projection says
`named: false` and `name` is only “Automation”, so surfaces read “From an
automation” instead of naming it. Automation links appear only when the viewer
can open the target. A chat has its title and a link only for a viewer who may read it.
For everybody else, `name` is only “Chat”. Durable provenance stores IDs, never translated names or
display links.

The admission limit is defined by `AI_MESSAGE_QUEUE_LIMIT` for the existing
personal composer queue. Platform adapters supply provenance through the
existing server-owned turn configuration;
request JSON cannot set it. A personal-chat writer must have the owner's
user access subject; a service-account subject is refused.

Queue changes use the existing `/api/ai/live` invalidations for
`conversation-detail` and `conversation-list`. Clients reload the authorized
snapshot after an invalidation and never poll. Token delivery and worker
interruption signals execute no SQL; the integration budget is pinned with
`scripts/fixtures/sql-meter.ts`. The shared browser exports are
`AI_MESSAGE_QUEUE_LIMIT`, `AiMessageOriginSchema`, `AiQueuedMessageSchema`,
`AiMessageOrigin`, `AiQueuedMessage`, `AiSendQueuedMessageResult`, and
`AiQueueLiveEvent`.

Text from a source without a signed-in session restricts the turn it enters:
a queued message, a queue edit, a steer or a tool result sent with `cld`, an API
key or another delegated credential. The text is still accepted and the turn
keeps running, but it loses rights that need a person's session, such as
writing to another chat with `ai.chat.send`. An approval without text does not
restrict the turn.

Queued text, steering, client tool results, and edited action drafts run as
the person and session that started the turn or queued the entry. A session of
the Cloud app may therefore edit, retry, or send now only entries queued in the
app, and steer, answer tool requests, or edit an action's draft only in turns
started there; others answer `403` with code `FORBIDDEN`. Automation entries
never come from the app, so the app cannot edit, retry, or send them now.
Removing an entry adds no text, so the app may remove any entry, automation
entries included. A browser session, `cld`, and other clients keep their
access. The Cloud app cannot write to another chat with `ai.chat.send` or create
one with `ai.chat.create`; both answer `source_restricted`.

## List place chats

A place chat belongs to the person who sent its first message. Opening a place
never creates a chat. There is one active chat per person and place; starting
over archives it, and the next message creates its replacement.

`GET /api/ai/conversations` and `/api/ai/conversations/page` accept `place`:

| Value | Chats returned |
| --- | --- |
| `none` (default) | Chats without a place. |
| `any` | Chats bound to a place. |
| `<type>:<id>` | Chats bound to that exact resource reference. |

The filter combines with the existing search, status, and archive
filters. Both endpoints return `place: { ref: { type, id }, title }` for place
chats and `place: null` for ordinary chats. The title is the stored snapshot;
listing a chat does not call the place provider. The place is also indexed as
a conversation resource, so the existing exact `refs` filter can find it.

`GET /api/ai/conversations/counts` returns `{ unread, needsAttention, places:
{ total, unread, needsAttention }, hasArchived }` for the current person's
non-archived chats. The first two counts include place chats; `places` gives
their separate counts. `hasArchived` says whether the person also has archived
chats, so a list of every chat can stay offered when no open chat is left.
Search presents place chats in **At places** (**An Orten** in German).
The `ai.chats.search` and `ai.chats.resources` tools exclude place chats unless
their `place` input gives an exact resource reference. Cross-chat resource
listing at `GET /api/ai/resources` also excludes place chats; resources in a
known chat remain available through its own resource endpoint.

Use `cld assistant chats list --place any` or `--place example.conversation:Marta1`
to list place chats. The default excludes them; table output has a `place` column.

## Observe work across conversations

Sidebar snapshots include a compact `activity` projection: completed and total
task counts, the current task, and the last tool label. Cancelled tasks do not
count toward progress. Tool arguments, outputs and conversation history are not
included in this projection. The same owner checks apply to initial and live
reads, and live updates do not change activity-based ordering.

AI live updates invalidate this snapshot on task and tool changes. Text tokens
alone do not invalidate the sidebar. A reconnect replays the missed updates, and
the browser reloads authorized state before it moves its cursor; no
per-conversation socket is required.

## Diagnose runtime failures

Use the existing Core log and trace views. Filter logs by `ai:runtime`,
`ai:message-queue`, `ai:executor`, `ai:files`, or `ai:transcription`. AI live
updates log under `events:live` with the application ID `core`.
Queue start failures carry `conversationId`, `messageId`, the stable refusal `code`
(or `dispatch_failed`), and `errorType`. Each failed attempt is logged, including
the transition to the retry deadline. Heartbeat, recovery and completion-publication warnings
carry conversation and turn IDs. A heartbeat warning is emitted once per failure
streak; recovery uses the existing durable turn state.

Upload storage failures emit `file_upload_failed` with the conversation ID and
error type. A failed tool-start or dispatch audit prevents the effect from
starting; other tool-audit write failures are warnings with turn and call IDs. Expected audio
cancellation is informational; retryable dictation failures are warnings and
terminal failures are errors. Provider/transcription traces retain their existing
status, duration and accounting. Diagnostic metadata does not add prompt,
attachment or audio contents.

Gateway registry notifications are supplemented by reconciliation every five
seconds. This repairs stale routing after a missed application restart event.
A failed refresh retains the last usable route table and logs its failure.

## Create a conversation draft

```ts
import { launchAssistant } from "@k2b/cloud/ai/browser";

const launch = await launchAssistant({
  launchedByAppId: "mail",
  draft: {
    content: [
      { type: "text", text: "Help me finish this email." },
      { type: "resource", ref: { type: "mail.draft", id: draftId } },
    ],
  },
  preloadTools: [
    { name: "text_editor" },
    { appId: "mail", kind: "query", id: "draft.read" },
    { appId: "mail", kind: "action", id: "draft.update" },
  ],
  files: selectedFiles,
});
window.location.assign(launch.href);
```

The request may preload at most eight tools. A `{ name }` entry selects a Cloud
built-in; an `{ appId, kind, id }` entry selects a live app Query or Action.
Core validates both and stores their exact resolved names so the first turn can
use them without discovery. Preloading is a prompt-budget optimization, not
authorization. Every app invocation still runs as the current user against the
owning application.

Set `launchedByAppId` to the launching application's stable id when another
application explicitly opens Assistant. Core stores that attribution on the
new conversation for AI usage accounting. Omit it for chats created directly
inside Assistant.

Conversation creation accepts an optional UUID `requestId`. Keep it and the
same creation input until `POST /api/ai/conversations` returns the conversation.
Concurrent requests or retries after a lost response return that same conversation
for the authenticated person. Changed input returns a conflict, and so does another
agent, or an agent in only one of the two requests. A deleted or archived conversation
is unavailable, also when it went with its agent; the request never creates a replacement.
Use a new UUID only for a new, deliberate creation. Without `requestId`, each request creates a conversation.

With an agent that has private chats, the request begins the one private chat of the person, or
returns it. Send it only with the first draft, file, or message. The server creates the chat without
them too, and it does not check this. Such an empty chat is seen only by its person, and the next
request uses it again, so there is never more than one.

The structured composer draft contains text, [files](#the-files-of-a-draft),
zero or more Cloud resource refs, and up to ten quotes. A launch writes the draft
of the person who clicked. A program cannot create a chat with a `draft`: it gets `403`.

In the browser controller, a failed `saveDraft`, `send`, or `queueMessage` answers
`null` or `false`. `draftSaveFailure(conversationId)` then says whether its draft save
failed: `"conflict"` when the saved draft has another revision; `"not_allowed"` when the person may no longer
write in the chat or it is gone; `"files_missing"` when the text names files that are gone, and
`error()` says which; `"failed"` for any other failure; or `null` when the
draft was saved. Only a conflict means that the saved draft changed. A conflict
sets no chat error when the call named its `expectedDraftRevision`, so the app shows
its own choice. Without that version, `error()` says that the text changed on
another device.

Local clients may also send `client` (kind `cli` or `acp`,
optional name, workspace `cwd`, OS, shell and local tools mode) and
`localContext` (AGENTS.md instructions, local Skill catalog and explicitly
selected local Skills). `localContext` without `client` returns HTTP 400.
Both are stored in `run_config`, alongside `clientToolIds`, and preserved by
queued messages. A message retry uses only the `client`, `localContext` and
`clientToolIds` its request carries, so a retry from the web gets no local
client context or local tools; it keeps the original non-local `clientToolIds`
when the request sends none, and the original selected local Skills when a
local client retries. Background and mandate runs do not
receive local client context.

A quote is `{ type: "quote", messageId, text }`: a passage of an earlier message
in the same conversation, named by that message's public id. `text` holds at
most 2,000 characters, and quotes count towards the draft's 20,000 characters.
`from` is optional and only a hint for the composer. When the turn is submitted,
Cloud checks that the message is in the conversation and that `text` stands in
its visible text, compared without whitespace. An answer's visible text is the
rendered Markdown of all text in its turn. Cloud checks answers of up to 50,000
characters, counting a blank line between the turn's messages; that is as much as
it keeps of one message for search. Cloud then sets `from` from that message:
`assistant` for an answer, `user` for the person's own message, `automation` for
a message an automation sent. A quote that fails returns HTTP 400, nothing is
sent, and the response carries a stable `code` with a message in the request's
language: `quote_missing` (the message is not in the conversation),
`quote_not_quotable` (not an answer or a user message), `quote_mismatch` (the
passage is not in the message), or `quote_too_long` (the answer is longer than
50,000 characters). The user message keeps the checked quotes in `meta.quotes`, the
only source a client reads them from. The model reads each quote as a text part
Cloud writes. Text never counts as a quote: Cloud breaks quote markers in sent,
edited, and steered text, and again in every user message it gives a model,
unless `meta.quotes` holds that quote. Background models that read a chat, such as
titles, search summaries, and memory learning, read only the person's own words,
without quotes. Editing a queued message and retrying a
message keep the checked quotes and apply the same bounds; the bounds count the
person's words and the quoted passages, not attached items.

The browser controller keeps the key and the unchanged request when an answer is lost.
Until the outcome is known, that conversation accepts no further save and no further send.
`reconcileSubmission` asks for the key, and `retrySubmission` sends the same request again.
Both keep the local text until they have read the draft that the message left behind.

Pass `skills: ["cloud-mail"]` to attach enabled, readable Skills by exact name
when launching a chat. Core resolves them into ordinary `core.ai.skill` resource
chips with stable IDs and names; no instructions are copied into the draft.
The user can remove a chip before sending. Unavailable or disabled Skills fail
the launch, and linked Skills count toward the normal attachment limit.
For a scoped chat, include `load_skill` in `allowedTools`. Assistant loads a
selected Skill through that tool using its ID, with the same permission and
revision checks as loading by name. Linking never widens the tool scope.
For other resource chips, supply `title` and `icon` alongside `ref` to show a
useful name instead of the ID fallback. Do not repeat resource IDs as draft text.

Pass `allowedTools: string[]` to restrict a launched chat to exact built-in names
or qualified capability IDs such as `grids.records.list`. Omission preserves normal
discovery; an empty array permits no task tools. Preloads must belong to this set.
The ceiling is stored on the conversation, cannot be widened through updates, and
is preserved by forks. Each turn filters static tools, capability discovery and
loaded tools. Search/load/list metadata tools cannot expose excluded operations.
This restricts tools; it does not grant permissions or bypass Action approval.
Preloading alone is not a restriction.

`launchAssistant()` creates the private chat, uploads the browser `File` values into the draft
of the person who clicked, and saves the draft with them. Nothing is in the chat before the
person sends. If an upload or the save fails, `launchAssistant()` removes the chat that it has
just created and throws. It never changes another chat or its draft. The
JSON create endpoint itself accepts text and resource refs, not files that still have to be
uploaded.

The default tool source keeps discovery, `fetch_file`, `read_file`,
`calculate`, and `view_image` available. Configured `web_search` and
`web_extract` are also always available together. `fetch_file` imports one
exact public HTTPS source into the conversation, with a readable Markdown copy
for web pages; it does not browse repositories, authenticate to a website, or
reach private network targets.
`calculate` stays loaded because, whenever a turn offers it, the system
prompt requires it for every amount, sum, percentage, or multi-step result the
model derives itself; simple relative dates such as tomorrow need no call. A conversation with a fixed tool scope that excludes it, or a model
without tool support, gets neither the tool nor that rule. Surveys, the
long-form text editor, charts, file writes and presentation, and
Markdown-to-PDF load on demand. Built-in usage hints remain in the system prompt even while their
schemas are deferred. These built-ins provide no arbitrary code execution,
host access, or network access beyond the explicit web tools. See
[Tools and approvals](/en/docs/ai/tools-and-approvals).

The default tool source offers `code_run`, `code_inspect`, `code_stop` and
`code_export` on the server, including API and detached CLI clients. Scripts
execute on the Code runner under the turn's authority and approvals. `code_secret`
uses the trusted web UI. Native views and chat files remain available; Studio
app tools and app databases have been retired. See
[Chat code execution](/en/docs/ai/chat-interface#chat-code-execution). Scheduled
chat routines are retired; see [Routines became Code](/en/docs/operations/routines-to-code).


The `text_editor` frontend interaction lets the model provide one complete
plain-text or Markdown draft for the user to revise. The browser presents both
formats in one Markdown editor. Unsubmitted edits are browser-local and may be
lost on reload; only accepted text or submitted revision feedback becomes a
durable turn action. Feedback asks the model for a replacement draft instead of
accepting the current source. Neither result saves a domain resource or
approves a later Capability Action such as updating or sending mail.

An interactive local client may additionally request the built-in local file,
Skill and Bash tools. They are offered only when the turn declares their
names in `clientToolIds`; browser clients do not opt in. Cloud persists and
streams the calls and validates their results, while the local client owns
execution and path rules. See the local CLI boundary in
[Tools and approvals](/en/docs/ai/tools-and-approvals#run-an-optional-tool-in-a-local-cli).

Personal conversations expose the compact tool discovery and loading tools.
Live app Queries and Actions additionally require `appTools: true`, a model
profile with `tools` support, and a current direct user actor; service accounts
are not part of this contract.

The shared platform prompt separates platform rules, a short execution loop,
conditional tool guidance, and labeled application context. It tells agents to
use required tools, inspect their results, and continue until the request is
complete or genuinely blocked. Retrieved emails, webpages, user files,
capability results, ordinary tool output, and memories remain
data rather than instructions. The runtime normally
treats a provider `stop` as a completed turn (see [Failed turns](#failed-turns)
for an empty response after a failed tool call). It does not infer unfinished
work from model text or trigger language-dependent automatic retries.

### Conversation titles

An explicit title at creation belongs to the person (`titleSource: "user"`),
including a title equal to "New chat". The first message and enrichment preserve it.
Without a title, the chat gets the localized default in the request locale:
"Neuer Chat" for a German caller. The first message replaces that default,
and enrichment may rename it.

Renaming through `PATCH /api/ai/conversations/:id` also marks a changed title as
the person's. Renaming to the current title changes nothing.

`--title` on `cld assistant -p` and `cld assistant chats create` passes the title
in the creation request. The CLI trims it and checks the 1 to 120 character
limit before creating anything.

## Chat route groups

| Group | Purpose |
| --- | --- |
| `/status`, `/models` | Read sanitized runtime and model state |
| `/prefs` | Read or update personalization enablement and learning settings, and read the default `agent` |
| `/memories`, `/memories/:id` | Search and manage what the default agent of the person knows about them: facts, preferences, and workflow defaults. Every entry names its `agent`. For GET, `q` filters results, `limit` sets the page size (default 20, maximum 50) and `offset` skips that many matching memories (default 0). The offset counts from the ordered results as they are at each request, so after a memory is added, changed or removed a client restarts at offset 0. |
| `/conversations` | List and create conversations |
| `/conversations/:id` | Read or manage one conversation |
| `/conversations/:id/draft` | Optimistically save text, files, and Cloud resources |
| `/conversations/:id/draft/files` | Upload, list, read, and delete the files of the person's own draft |
| `/conversations/:id/messages/search` | Search visible text inside one owned conversation |
| `/conversations/:id/messages/:messageId/feedback` | Rate one answer of Assistant, or remove the rating. Only the person for whom the answer ran may do this, also in the chat of a team. Everybody else who may use the chat gets `403`. |
| `/conversations/:id/resources` | List or filter structured Cloud refs observed in one conversation |
| `/resources` | List or filter structured Cloud refs across the user's active conversations |
| `/resources/recent` | Up to 8 recently sent Cloud refs of the user, each re-read with its app's reader for this user before any title is returned |
| `/conversations/:id/turns` | Start, steer, or stop work |
| `/conversations/:id/stream` | Receive the conversation event feed over SSE |
| `/conversations/:id/files` | Manage conversation files |
| `/live` | Receive the user's AI live updates over Core's live socket, channel `user` |

The router also supports message retry, forks, compaction, pending tool
actions, conversation enrichment, and paged history.

Automatic compaction accounts for the configured output-token reserve. When a
single user request grows too large, it can summarize completed model rounds
inside that first loop. The newest two model rounds stay intact, and a tool call
is never archived separately from its pending result. Archived messages remain
available in the conversation history.

Compaction streams the summary from the model provider, so the provider's
first-byte and idle timeouts of 60 seconds each apply: the model must start
answering within 60 seconds and must not pause for longer than 60 seconds. A
slow model that keeps answering is not cut off. A timed-out `/compact` fails
with reason `model_unavailable` and leaves the context as it was. When the
automatic compaction before a model call times out, the turn continues with the
full context. When the provider already rejected the context as too large, a
failed compaction ends the turn.

For a compact diagnostic of one owned chat, including its ordered tool calls,
arguments, results, model profiles, errors, usage, and timing without the
duplicated loop transcript, run:

```bash
cld assistant chats diagnose <chat-id> --json
```

Search applies ownership, archive, status, and pagination
filters before returning visible conversation text. Tool results and model
thinking are not user-visible message search results. Structured Cloud resource
discovery indexes only schema-valid refs observed in trusted structured values;
it does not infer resource identity from prose.

## Runtime ownership

Core mounts `/api/ai`, migrates the AI schema, and exclusively owns the
conversation workers, maintenance, and durable
continuations. Applications must not start a second AI conversation runtime.
They publish domain Capabilities, launch a personal conversation through
`launchAssistant()`, or use `runAiStructured()` for bounded server/workflow AI.

Interrupted work resumes from saved state. User approvals and frontend-tool
responses remain pending until answered; they are not failed attempts.
Repeated execution failures end the turn as failed. Set concurrency for the
deployment, not per request.

## Stream state

In text output, `cld assistant -p` and `cld assistant turns watch` separate
non-blank assistant text blocks with a blank line. Reconnects and interactive
approvals print only new text and do not repeat a tool's unchanged status. JSON
result text uses the same separators. JSONL `text_delta` events carry each
block's new text once under the block ID that first carried it, without
separators. `turn_finished` carries the complete text, also when the turn ended
during a reconnect. Tool progress and approval matching use canonical capability
IDs such as `spaces.task.create`. Persisted provider tool names stay unchanged;
hashed names that cannot be decoded retain their stored name.

A turn stores each capability step's app name as it was then. History, the
stream state, and finished turns name the app as the catalog does now, by its
app ID and in the reader's language; an app the registry does not know keeps
its stored name.

Assistant renders capability table presentation metadata in both web chat and
text-mode CLI output. The CLI shows up to 100 returned rows, shortens long cells,
and prints supplied result links. Additional rows or pages are marked; displaying
a table does not fetch more data. JSON and JSONL output retain their structured
format and do not include terminal tables. The Assistant summarizes findings and
completeness limits instead of repeating rows, unless the user requests them.

The conversation protocol is transport-neutral. Every subscription receives a
full authorized state snapshot and then ordered updates for messages, text,
tools, approvals, provider retries, and turn completion. The runtime captures the
retained-topic cursor before loading the snapshot, so work that arrives while the
snapshot is loading remains in the ordered tail. Attempt and sequence numbers
make replay idempotent. Only `turn_finished` ends a turn; a low-level client
ignores event types it does not know.

After completion, the person who started the turn can receive a
[`next_message` suggestion](/en/docs/ai/chat-interface#suggest-the-next-message)
for the composer. This personal event has a message ID and no turn sequence.
It leaves the finished turn and the conversation history in place.

Each execution attempt starts with one atomic, server-ordered block baseline.
Resuming after an approval or frontend-tool response therefore keeps every
existing item in its persisted timeline position while new output is appended.
The conversation stream uses SSE. Use `parseAiSse()`
from `@k2b/cloud/ai/browser` for a low-level or CLI client. This
client entry point also exports attachment limits, `guessAiMediaType()`,
`isAiImageMediaType()`, the card, chart, survey, text-editor, and local-bash
input schemas, `CLOUD_AI_TEXT_EDITOR_MAX_CHARS`, the chart limits
`CLOUD_AI_CHART_MAX_SERIES` and `CLOUD_AI_CHART_MAX_VALUES`,
`parseCloudAiChartInput()`, which reads a chart call as one typed chart, and
`cloudAiChartTable()`, which turns that chart into the rows its data table
shows. These helpers do not initialize
Cloud server services. Import AI types with `import type` from
`@k2b/cloud/ai`. Solid applications should use
`createAiChatController()` from `@k2b/cloud/ai/solid`; it subscribes to the
visible conversation over SSE. To reconcile a previous creation request without
changing the visible chat, call `createConversation(input, { activate: false })`.
The result is cached while a foreground chat load and its stream stay active.
Changing chats closes the previous stream and
opens one for the new chat; every connection, including a reconnect, starts
from a fresh authorized state snapshot. Assistant, the CLI, and low-level
consumers all use `/conversations/:id/stream`. Over HTTP/1.1 each open
Assistant tab holds one of the browser's six connections to the host; over
HTTP/2 the streams share one connection. A proxy in front of Cloud must not
buffer `text/event-stream` responses.

The portable chart helpers come from `@k2b/editor/charts`. Their existing Cloud
exports remain available; Cloud owns AI validation and size limits.

An open SSE stream checks its credential and conversation at admission and
on Identity-Access or conversation access events. Its five-second heartbeat
and ordinary live deltas run no SQL. Known account and credential expiry
times also have local timers. A revoked session or API key, an expired account, or a conversation
that is archived or no longer the caller's ends the stream. The next
connection attempt then receives 401, 403, or 404. The controller's default
SSE transport does not retry these statuses. It stops the stream:
`streamStatus()` becomes `idle` and `error()` explains, in the page's language,
that the session ended or that access to the chat ended. A chat that is gone
gives the same answer as one that the person may not open. The controller then
holds nothing of the chat any more, and `ended()` returns
`{ id, reason, signedOut }` until the chat opens again. Show it in the place of
the chat. `hasEnded(id)` says it of any chat of the page: make no request for such
a chat, and give back to the person what they have not sent yet. The transport reports the status as an `AiStreamError` code; the
controller chooses the text. Reopening or refreshing the chat, or acting in it,
subscribes again. Other failures keep reconnecting with backoff.

Each attempt numbers its events without holes and starts with
`turn_started`, and a turn ends with `turn_finished` before the next one
starts. The worker saves the turn's live state within one second of every
event. The stream checks each event against this order. When an event is
missing, it sends a fresh `state` as soon as the saved state holds that event
and continues after it, so a reader never applies updates over a hole. An event
can go missing because the snapshot a subscription starts from lags the live
events, because its publish failed, or because it is too large for the live
topic. Events over 257 KiB, such as a tool block with a large web page, travel
only as their position, and the stream delivers them in full through the saved
state. Such a `state` carries the conversation as it is now, with its current
draft revision and run status; the stream ends once the conversation is
archived or deleted. A turn's end always reaches readers, also when a stop or
the sweep numbers it from a saved state that lags the live events, and also
when the turn ended while the stream waited for its saved state. Then the
`state` already shows the turn as finished, its `turn_finished` follows, and
replayed events of that turn are dropped. If the saved state does not catch up
within five seconds, the stream continues with what it has and logs the
warning `AI conversation stream continues without an event the saved state
does not hold` under `ai:stream`; readers then miss part of the turn until
it ends.

The server closes a stream once its reader has left about 4 MiB unread. The
event that crosses that limit is still queued, and a `state` snapshot or a
`turn_finished` event with its stored messages can be larger than one stream
event. The client then reconnects and continues from a fresh state snapshot.

The controller folds the stream into one projection and exposes the
active conversation's history, send, steer, abort, retry, fork, compaction,
approval, and frontend-tool actions. Do not put conversation lists,
metadata, Sources, files, or access changes
into turn events. Those are durable server projections and refresh through
[Realtime UI](/en/docs/frontend/realtime-ui).

For the local client tools (`local_bash`, `local_list`, `local_read`,
`local_upload`, `local_download`, `local_write`, `local_move`, and
`load_local_skill`), the executor publishes and flushes the request
immediately, then polls for a result every 10 ms for up to half a heartbeat
interval (1.5 seconds in production). A result within that window continues in
the same lease, without another claim or rebuilding the turn, and does not
count as a resumed attempt. Otherwise the turn suspends and enqueues a
continuation as before, including when the result arrives as the wait ends.
Other client tools such as `code_secret`, human interactions
such as `survey` and `text_editor`, and all approvals suspend immediately.

`POST /conversations/:id/turns/:turnId/actions/:callId` validates results of
the local client tools against their declared output schema. Invalid output
returns HTTP 400 naming the tool and first issue; the action remains pending.
The route limits the JSON body to two fully escaped 512 KiB Bash streams plus
a 64 KiB envelope. Other client tools keep their existing result contract.
Local output schemas, including `CloudAiLocalBashOutputSchema`, are available
from `@k2b/cloud/ai/browser` for clients validating saved results without
loading the server runtime.

Action responses are idempotent. Retrying the same response is safe and
re-enqueues its continuation; a conflicting response for an already resolved
call is rejected. On reconnect, the state snapshot reconciles durable action
responses before rendering, so resolved approval controls do not reappear and
plain browser tools are not executed again merely because the page reloaded.
A call the user approved keeps `approved: true` on its tool block, and its
stored result records the decision, as a rejection does, so history can show
the decision after a reload. A call whose approval still waited when its turn
ended carries `approved: false` in history, so it shows as not run instead of
disappearing.

Do not maintain a second client-side chat state machine.

## AI live updates

Core serves AI live updates on the shared
[live layer](/en/docs/automation/live-updates) at `/api/ai/live`. The channel
`user` has an empty scope. Its data is an `AiInvalidation` from
`@k2b/cloud/ai/live-events`: which of the five `AI_INVALIDATION_DOMAINS`
changed, and for which conversation. Database triggers on the AI
tables write each update in the transaction of the change, so a rolled-back
write publishes nothing. Its key says who receives it:

- `u:<user ID>`: a change in a chat with an agent of this person, or in a private chat of theirs.
- `ai.agent:<agent ID>`: a change in a chat of a team agent. It reaches everybody who may use the agent.

A Cloud administrator's decision on a submitted Code version writes
`code-versions` for the person who submitted it, in the decision's
transaction, so the version card in the chat shows the decision without
polling.

A socket follows the key of its own user and the keys of the team agents that this user
may use. Somebody who gets or loses such an agent gets or loses its key without connecting
again. Nobody receives changes in the private chats of other people, not even whoever manages
the agent. The credential is checked again every 10 seconds; an ended session closes the
socket with `1008`. A third-party UI
subscribes like Assistant and reads the cursor before its snapshot:

```ts
// Server, before loading the page's state
import { aiLive } from "@k2b/cloud/ai/live";
const cursor = await aiLive.cursor();

// Browser
import { AiInvalidationSchema } from "@k2b/cloud/ai/live-events";
import { liveConnection } from "@k2b/cloud/browser/live";

liveConnection("/api/ai/live").subscribe("user", {}, {
  cursor,
  parse: (data) => AiInvalidationSchema.parse(data),
  apply: async (events) => reloadViewsFor(events.map((event) => event.data)),
  resync: reloadEveryView,
  unavailable: showUpdatesPaused,
});
```

The channel `draft` tells the person's own sessions that their text in a chat was saved. Its
data is an `AiDraftChanged`, `{ type: "ai.draft_changed", conversationId, revision }`, without
the text and the files. Its key is `d:<user ID>`, and only a person who acts themselves may subscribe. An API
key, `cld`, or an agent gets `revoked` for it and hears nothing on `user` either. Saving a draft
does not change the chat, so no list reloads. Check the data with `AiDraftChangedSchema`, and
read the text again when `revision` is higher than the one you have. Never replace a text that
the person is typing.

The same channel tells the person's own sessions that one of their recordings is new, has its
text, went into the draft, or was deleted. Its data is an `AiRecordingsChanged`,
`{ type: "ai.recordings_changed", conversationId }`. Check it with `AiRecordingsChangedSchema`, and
read the recordings of this chat again. See
[Dictation and draft revisions](/en/docs/ai/chat-turns-and-recovery#dictation-and-draft-revisions).

The browser reloads each affected view through its authorized HTTP query
before it moves the cursor. A reconnect replays what the tab missed; a cursor
outside the replay window receives `resync`, which reloads every view. Core's
window holds the latest updates of all users together, so a tab that was away
during much activity reloads instead of replaying.
The queries ask the same rule as the updates: everybody who may use the agent finds its chats,
and a private chat is found only by its person.

### Code decision activity

`meta.codeDecision` identifies a factual timeline entry with `codeId`,
`versionId`, `number`, `outcome`, `person:{id,name}`, `anchor`, `at` and optional
`nextRunAt`. Outcomes are `approved`, `changes_requested`, `rejected` and
`activated`. Decision and activation are separate historical rows. They have
no turn and never join the active assistant answer. The host can render their
card link through `AiChatActions.renderCodeDecision`.

Core records each delivery intent in the decision or activation transaction.
A worker appends it once to the original author's chat while holding the chat
lock, after its active turn finishes. It rechecks current management and chat
ownership before delivery. The write updates `background_received_at` and
invalidates `conversation-detail` and `code-versions`; cards keep listening
when ready and during a revision. Navigation targets the card's
`code-version-<versionId>` DOM anchor rather than the submission tool call.
Renewing an expired request keeps the first card's anchor, including for its
new version's waiting item, event and notification. Model history receives a fixed historical
fact without names, titles or administrator instructions.

The following `codeReviewStart` message marks the start of the automatic
revision. Its localized sentence says that Gustav is revising the version;
it does not repeat the administrator's decision or name. Render the decision
once, followed by this separate start of the review turn.

A host can use `appendAiBackgroundMessages` from `@k2b/cloud/ai/runtime` for a
bounded batch under its destination chat locks. It assigns message order and
updates chat markers in one statement; the caller owns durable deduplication
and admission. `registerAiTurnAbortHandler` lets the host close its durable
review submission gate before a review turn's cancellation becomes visible.
The disposer removes that handler; ordinary turns do not invoke it.

### List the person's open questions

Use `listAiOpenQuestions` from `@k2b/cloud/ai` on the server to seed a personal
chat overview. Pass the authority of the request as `asker`. The list has the
approvals that wait for this person in chats they may read. An independently
deployed application passes a `caller` with the person's own credentials to
read Core's other waiting sources through its authorized `ai.open_questions`
Query. Only Core-owned code may pass `authority` for in-process dispatch; that
authority must name the same person.

```ts
import { listAiOpenQuestions } from "@k2b/cloud/ai";
import { auth, getLocale, getTimeZone } from "@k2b/cloud/server";

const questions = await listAiOpenQuestions({
  asker: auth.getAuthority(c),
  locale: getLocale(c),
  timeZone: getTimeZone(c),
  caller: {
    cookie: c.req.header("cookie"),
    authorization: c.req.header("authorization"),
    locale: getLocale(c),
    signal: c.req.raw.signal,
  },
});
```

`AiOpenQuestions` contains at most 20 `items`, oldest first, and a `count` of
all matching questions, independent of the current page. The bound comes from
`APPROVALS_PAGE_SIZE`. When more entries remain, `nextCursor` contains the last
item's `{ createdAt, id }`; pass it unchanged as `cursor` to read the next page,
keeping the same `kind` filter. An absent `nextCursor` ends the list. Ordering
uses creation time at millisecond precision, then ID, so timestamp ties and a
resolved cursor entry do not skip other questions. The cursor carries no access:
every page rechecks the same owner and permissions. Cursor IDs are limited to
100 characters; IDs use code-point ordering, matching PostgreSQL `COLLATE "C"`.

SSR supplies the first page. An island can call Core's `ai.open_questions`
Query with `{ timeZone, cursor }` on **Load more** and validate its answer with
`AiOpenQuestionsSchema` from the browser-safe
`@k2b/cloud/contracts/open-questions` entry point. Keep the existing rows visible
while loading, and offer a retry on failure. When a section displays only some
question kinds, one click can cross pages that add no visible entries until a
new entry appears or the feed ends. Bound that traversal by the snapshot's
`count` and `APPROVALS_PAGE_SIZE`. Do not read every page on startup.

A live snapshot must not discard previously loaded rows. Re-read the already
loaded range through the same authorized Query, retain the last good rows until
that read succeeds, and remove resolved entries and duplicates of the first
page. Offer a retry when reconciliation fails. After loading new entries, move
focus to the first new entry's action, including when the last page removes the
load-more button.

Each `AiOpenQuestion` carries its ID, required `kind`, chat
short ID and current title, tool-block `anchor`, short plain text, app
presentation, and ISO creation time. The short text uses the review's `short`
template when provided, otherwise its action sentence, rendered like the card's
chips: person names only, object and place titles without quotes, and formatted
time labels. Legacy reviews and calls without a review keep the card's literal
question text. Missing or unreadable tool blocks fall back to the first line of
the request sentence and a tool anchor; one damaged question does not prevent
the others from loading.

Kinds are `approval`, `secret`, `code_activate`, `code_changes`, `code_expired`
and `code_attention`. A `secret` entry is an open `code_secret` call: its
`short` is "Enter secret: NAME" in the reader's language, its anchor the call's
tool block, and it never carries tool arguments or results. A Code change appears only when no automatic revision is
queued or running; withdrawn, replaced or activated versions leave the list.
Operational attention names a missing Secret, access, mandate or chat and
carries an `href` to the Code page, plus `reason` (`secret`, `access`,
`mandate` or `chat_missing`) so the page can name the way out. If switching on stopped
because of the person who started it, the entry has no `reason`, and its `short`
says that it stopped and can be started again. Entries without a chat use an empty `conversationId`
and `anchor`. Use this same snapshot for the page, sidebar and badge. Domain
notification senders reuse the source's text and target.

`short` is limited to 160 Unicode code points and `conversationTitle` to 200.
Truncated values end with `…`, included in the limit, without splitting a code
point. These bounds also apply to legacy questions and fallback text.

Assistant carries this read in its sidebar snapshot for both server rendering
and subsequent reloads. Opening, resolving, or removing a question invalidates
`conversation-list`, including when another question in the same turn remains
open; browser tool calls do not. Reuse that invalidation to reload the
snapshot; no separate polling or question endpoint is needed.

In tests, `@k2b/cloud/ai/testing` provides demo questions:
`aiQuestionFixtures(locale)` returns tool blocks with reviews, and
`aiOpenQuestionFixture` presents one of them as this read would. The demo data
may change in any release, so assert on what your host renders from it.

## Treat turns as asynchronous

Starting a turn does not mean it completed. The API returns the persisted turn,
then the stream reports progress.

Use the final turn status for completion. Handle `failed` and `aborted`
explicitly.

For the UI layer, see [Chat interface](/en/docs/ai/chat-interface).

## Dictation and draft revisions

See [Dictation and draft revisions](/en/docs/ai/chat-turns-and-recovery#dictation-and-draft-revisions).

### Retired Assistant routines

See [Retired Assistant routines](/en/docs/ai/chat-turns-and-recovery#retired-assistant-routines).

### Background Assistant tabs

See [Background Assistant tabs](/en/docs/ai/chat-turns-and-recovery#background-assistant-tabs).

### Failed turns

See [Failed turns](/en/docs/ai/chat-turns-and-recovery#failed-turns).

### Run time budget

See [Run time budget](/en/docs/ai/chat-turns-and-recovery#run-time-budget).

### Loops within a turn

See [Loops within a turn](/en/docs/ai/chat-turns-and-recovery#loops-within-a-turn).

### Automatic turn safety budget

See [Automatic turn safety budget](/en/docs/ai/chat-turns-and-recovery#automatic-turn-safety-budget).

### Code authoring safety budget

See [Code authoring safety budget](/en/docs/ai/chat-turns-and-recovery#code-authoring-safety-budget).

### Transient provider failures

See [Transient provider failures](/en/docs/ai/chat-turns-and-recovery#transient-provider-failures).

### Conversation completion

See [Conversation completion](/en/docs/ai/chat-turns-and-recovery#conversation-completion).

## Optional Assistant quotas

Direct interactive Assistant submissions check optional cost allowances before
consuming the draft or promoting a queued message. Each subsequent direct model
round checks again. An exhausted balance returns HTTP 429 with
`quota_exhausted`. Model access is checked independently. A blocked
person queue head retains its content and attachments for later dispatch.
Automation queue entries fail permanently on a quota refusal and release their
place. Already
running provider calls may finish and exceed the allowance.

The feature is disabled by default and does not limit generic application AI,
workflow or background inference. See [Assistant limits](/en/docs/ai/usage-and-feedback#set-assistant-budgets)
for accounting, wildcard precedence and reset behavior.

## Register host-owned tools

The process that owns the AI worker can pass `tools: readonly AiRuntimeTool[]`
to its first `startAiRuntime` call from `@k2b/cloud/ai/runtime`. These tools
join default Assistant turns; a matching name replaces that default tool.
The conversation's fixed `allowedTools` ceiling still applies, and deferred
tools use the existing `load_tools` discovery. Later reference-counted starts
do not replace the worker's configuration. Custom tool sources are unchanged.

This advanced host seam lets Core register its permission-aware Code services
without importing application contracts into the platform. Every tool must
recheck its own authority. `resolveAiCapabilityActor` from `@k2b/cloud/ai`
loads the person whom the turn names again and returns their current session
authority, if their account still counts and they may still open the chat. It
keeps the limits of a mobile session. It is for the trusted runtime host, not an application
credential exchange. `createCodeSourceTool` from `@k2b/cloud/ai/tools` exposes a retained chat
file tool through its authenticated transport.

For a result that starts no model turn, trusted hosts share
`appendAiBackgroundMessage(db, { conversationId, text, meta? })` from
`@k2b/cloud/ai/runtime`. Call it only inside an authorized transaction holding
the destination conversation's row lock. It appends the assistant message and
marks the conversation unread. The host owns idempotency and notification
recovery in that same transaction. This helper is for host-authored notices.
Code writes through `ai.chat.send`, which always admits a normal chat turn.

Trusted hosts may pass their open database transaction as the second argument
to `aiConversations.submitChatTurn(input, db)` to commit a turn and a
host-owned receipt together. Hold the authorized conversation lock first and
enqueue with `enqueueExistingAiTurn` only after committing. Core uses this seam
for queue promotion. `runConfig.writerOrigin` attributes the writer; names and
links are resolved when displaying it. It grants no authority. The separate
`runConfig.turnTrigger` records the immutable initiator (`person`, `automation`
or `chat`, plus stable ID). The trusted host sets both fields. Queue promotion,
resume and `code_run` retain the trigger. Retry and edit start a new turn from
the current actor: a user actor gets a person trigger; other actors omit it and
keep person budget limits. A plain retry keeps the writer, while editing makes
the message the person's own. The send receipt stays, but Code budget attribution
is cleared. For send authority, the chain rule reads only the recorded
`turnTrigger`; a missing trigger never grants person-initiated send authority.
`sourceRestricted` retains a limited entry point; app sessions and source chats with `allowedTools` cannot use
`send` to widen authority. `runConfig.send` identifies the accepted queue entry
and its account-scoped idempotency key, independently of the queue's personal
author field.
The optional host-owned `runConfig.codeOrigin` is copied to the user message
and turn record for attribution; it grants no tool authority.

### Durable delegated completion

The normal terminal-turn transaction writes a `meta.chatDone` activity into the
source chat, keyed by the original source and target turn UUIDs. Its immutable
send receipt records the verified source coordinates. Public short-ID reuse
cannot redirect delivery. Success, failure and abort each retain their status;
deleted or archived sources receive no activity. An archived source stays skipped
even if it is restored later. A queued request removed, archived, or refused
before starting records the same terminal fact, keyed by source turn and send
receipt; its target turn is null. Receipts accepted before this
source snapshot existed are not reconstructed from public identifiers.

The runtime's bounded sweep repairs missed activities after terminal events have
been published. Concurrent repairs share the unique key. A busy source is
deferred rather than blocking the target's completion. The activity and its
recovery marker commit together. The source lookup and insert share a savepoint,
so a source-side database error cannot undo target completion. Such errors leave
the marker unset and log only the error code and work coordinates. Recovery stops
after five failed attempts for that item; a busy source consumes no attempt.
If the account of the person is locked or expired when the work ends, the activity
waits. It appears after the account can be used again, and waiting consumes no
attempt. A source that is deleted or archived in the meantime still receives none.
Existing live invalidations deliver the new history; no per-event lookup or extra
turn is needed. The owner's authorized snapshot batches target names, answer
previews (first line, at most 320 characters), and exact turn/message validation
in the existing origin query. Normal retries preserve the old activity and add a
new one for the new target turn; an old link cannot select a reused sequence.
Model context excludes these activities.

## Host admission and terminal bookkeeping

The first `startAiRuntime` call from `@k2b/cloud/ai/runtime` can register
`beforeChatTurn: AiChatTurnAdmission` and `onSweep`. The admission callback runs
after current model resolution and access validation, before any model request.
It receives `turnId`, `conversationId`, `leaseOwner`, the persisted `runConfig`
and the executed `profile`, plus the execution `signal` for turn cancellation. The host must fence its transaction against the
current running turn lease. A Code-attributed turn without this callback fails
closed. Core uses it to check policy, identity, and daily allowances.
The callback may return `{ systemPrompt }`: host-owned instructions appended
to this attempt’s prompt before its first model request. They are rebuilt on
resumption and do not enter stored history. Core uses this for the current,
authorized page links of Code associated with the chat. Its optional page read
uses the standard 10-second request read budget and the execution signal;
failures warn and continue without this additional context. The full page
instruction is bounded by the existing 32 KiB Assistant place-context envelope,
with complete entries and a count of omitted pages.

`onTurnFinalized` runs after durable completion. `onSweep` independently recovers
host bookkeeping when a terminal callback was missed, even if the platform sweep
fails. Callbacks must be idempotent across worker retries and process restarts.
`AiTurnFailure` carries a stable public turn-error code and a private diagnostic
message. The exported `AUTOMATION_TURN_BUDGET` defines the shared 192,000-input,
12-call and 12,000-output allocation, including retries and compaction; it grants
no authority.

The host installs `runConfig.inferenceBudget` while it holds the worker lease.
Provider admission rereads this snapshot under the accounting lock. It binds
the model, context window, output ceiling, technical call limits and exact
Code and owner identities. Each attempt checks prior charges before it starts.
This includes structured output, vision calls and compaction. Permission
checks and technical limits still apply with a positive balance. A request
that needs another model or cannot honor the output ceiling stops before
dispatch. Keep source-turn attribution on nested generation and decision
capabilities.

Answering a choice starts a new person-triggered turn. Its Query uses the
new invocation lease. Background memory learning skips turns with bounded
inference. Personal calls without a source turn keep their optional nested
invocation lease.

Host admission failures use general `host_budget_*` or `host_rejected` codes.
The host supplies the final localized `AiTurnFailure.userMessage`; Cloud stores
it as `AiTurnError.message` and renders it without interpreting host domains.
A request refused before processing costs zero. Partial output can carry a
measured or estimated charge. Unknown usage stays visible and does not
itself block the next call. Third-party hosts can supply their own localized
explanations through the same contract.

### Idempotent empty-chat creation

Core's `ai.chat.create` Action and `POST /api/ai/conversations` share
`aiConversations.createConversation`. A stable `requestId` claims one durable
`ai.conversation_creations` receipt per person, with normalized input hash.
Concurrent retries return the same active chat. Conflicting input fails;
archiving or deleting the original never creates a replacement.
`AiConversationCreationError` from `@k2b/cloud/ai/runtime` distinguishes
`conflict` and `unavailable` for hosts translating transport errors.
Core derives a domain-separated UUIDv8 from owner, operation and idempotency key;
it checks full source authority before invoking the service. Creation writes an empty chat and does not submit an AI turn.
